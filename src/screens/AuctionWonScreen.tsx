import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert, AppState, Linking, Platform, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View, Modal,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useFocusEffect } from "@react-navigation/native";
import { Ionicons } from "@expo/vector-icons";
import Constants from "expo-constants";
import * as ImagePicker from "expo-image-picker";
import * as DocumentPicker from "expo-document-picker";

import { Spinner } from "../components/Spinner";
import { CurrencyPills } from "../components/CurrencyPills";
import { CustomsDisclaimer } from "../components/CustomsDisclaimer";
import { supabase } from "../lib/supabase";
import { isMissingRow, useLeaveMissingListing } from "../lib/listingNotice";
import { theme } from "../lib/theme";
import { useCurrency } from "../lib/currency";
import { useAuth } from "../lib/auth";
import { useTranslation } from "../lib/i18n";
import {
  PORT_FLAT_EUR, TUV_EUR, PLATFORM_FEE_PCT,
  shippingCostEur, distanceFromHamburgCoords, distanceFromHamburgKm,
} from "../lib/distance";
import {
  AddressAutocomplete, EMPTY_DELIVERY_ADDRESS, countryName, countryLabel,
  type DeliveryAddress,
} from "../components/AddressAutocomplete";
import { type ShippingChoice, PORT_COUNTRY } from "../components/ShippingOptions";
import { FALLBACK_RATES, getShippingRates, portLabel, portRoutes, type ShippingRate } from "../lib/shipping";
import type { AuctionRow, VehicleRow, VehicleStatus } from "../lib/types";
import { VEHICLE_PUBLIC_COLUMNS } from "../lib/types";
import { KeyboardAvoider, KeyboardAwareScroll } from "../components/KeyboardAwareScroll";
import { readablePickedName } from "../lib/pickedName";
import { errorText, userError } from "../lib/errorText";
import { orderKey } from "../lib/orderKey";
import { loadOrderChoices, orderChoice, rememberOrderChoice } from "../lib/orderChoice";

interface AuctionFull extends AuctionRow {
  vehicle: VehicleRow;
}

// Returns a Date 5 working days (Mon-Fri) after `from`.
function addWorkingDays(from: Date, n: number): Date {
  const d = new Date(from.getTime());
  let added = 0;
  while (added < n) {
    d.setDate(d.getDate() + 1);
    const day = d.getDay();
    if (day !== 0 && day !== 6) added += 1;
  }
  return d;
}

function formatDeadline(date: Date, locale: string): string {
  return date.toLocaleDateString(locale, {
    weekday: "long", month: "long", day: "numeric", year: "numeric",
  });
}

// Live "X days, Y hours" countdown until the payment deadline.
type TFn = (key: string, values?: Record<string, string | number>) => string;

function formatCountdownToDeadline(deadline: Date, now: Date, t: TFn): string {
  const ms = deadline.getTime() - now.getTime();
  if (ms <= 0) return t("won.overdue");
  const totalHours = Math.floor(ms / 3600_000);
  const days  = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  const mins  = Math.floor((ms % 3600_000) / 60_000);
  if (days > 0)  return t("won.remainingDays", { days, hours });
  if (hours > 0) return t("won.remainingHours", { hours, mins });
  return t("won.remainingMins", { mins });
}

const CONFIRM_WINDOW_HOURS = 36;
const PAYMENT_WORKING_DAYS = 5;

// Web origin for the invoice API (finalize / pdf-url / pdf). MUST be the
// canonical www host: the apex xportacar.com 307-redirects to www, and fetch
// DROPS the Authorization header on that cross-host redirect → 401. Hitting www
// directly preserves the bearer token.
const WEB_URL =
  (Constants.expoConfig?.extra as { webUrl?: string } | undefined)?.webUrl ??
  "https://www.xportacar.com";

// The stored order: once the buyer confirms, the screen starts from these
// values (method, address, TÜV, amounts) instead of the defaults, so it shows
// what the invoice, PDF and email say — also after the app is reopened.
interface InvoiceRow {
  id: string;
  created_at: string;
  payment_confirmed_at: string | null;
  status: string;
  amount_eur: number | string | null;
  platform_fee_eur: number | string | null;
  total_eur: number | string | null;
  shipping_method: string | null;
  shipping_port?: string | null;
  extras: { name: string; price_eur: number }[] | null;
  shipping_line1: string | null;
  shipping_line2: string | null;
  shipping_city: string | null;
  shipping_postal_code: string | null;
  shipping_country: string | null;
  shipping_latitude: number | string | null;
  shipping_longitude: number | string | null;
}

const INVOICE_COLUMNS =
  "id, created_at, payment_confirmed_at, status, amount_eur, platform_fee_eur, total_eur, shipping_method, shipping_port, extras, " +
  "shipping_line1, shipping_line2, shipping_city, shipping_postal_code, shipping_country, shipping_latitude, shipping_longitude";

const isTuvExtra = (name: string) => /t[üu]v|german registration/i.test(name);

// Order-lifecycle timeline (sold → picked_up → in_transit → delivered).
const TIMELINE_STEPS = ["sold", "picked_up", "in_transit", "delivered"] as const;
type TimelineStatus = (typeof TIMELINE_STEPS)[number];
const TIMELINE_LABEL_KEY: Record<TimelineStatus, string> = {
  sold: "timeline.sold",
  picked_up: "timeline.pickedUp",
  in_transit: "timeline.inTransit",
  delivered: "timeline.delivered",
};
const TIMELINE_ICON: Record<TimelineStatus, keyof typeof Ionicons.glyphMap> = {
  sold: "trophy-outline",
  picked_up: "cube-outline",
  in_transit: "boat-outline",
  delivered: "checkmark-done-outline",
};

interface StatusEventRow {
  status: string;
  note: string | null;
  created_at: string;
}

function formatEventDate(iso: string, locale: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" });
}

interface ProofFile { uri: string; name: string; mimeType: string; size: number }

const PROOF_ALLOWED_EXT = /\.(pdf|png|jpe?g)$/i;
const PROOF_ALLOWED_MIME = ["application/pdf", "image/png", "image/jpeg"];

// The payment-proofs bucket only allows pdf/png/jpeg — normalise the type so
// uploads aren't rejected when the picker reports "" or image/jpg.
function proofContentType(f: ProofFile): string {
  const t = (f.mimeType || "").toLowerCase();
  if (t === "application/pdf" || t === "image/png" || t === "image/jpeg") return t;
  if (t === "image/jpg") return "image/jpeg";
  const ext = f.name.toLowerCase().split(".").pop();
  if (ext === "pdf") return "application/pdf";
  if (ext === "png") return "image/png";
  return "image/jpeg";
}

export function AuctionWonScreen({
  route, navigation,
}: {
  route: { params: { id: string; shipping?: ShippingChoice } };
  navigation: { navigate: (s: string, p?: object) => void; goBack: () => void };
}) {
  const { id, shipping: passed } = route.params;
  // The vehicle page's choice when arriving from it; else the one remembered
  // for this order (lib/orderChoice) when it is reopened from Purchases,
  // Profile or a notification. A confirmed order, once loaded, takes precedence.
  const [chosen] = useState<ShippingChoice | null>(() => passed ?? orderChoice(id));
  const choiceReady = useRef(false);
  const { user } = useAuth();
  const { format } = useCurrency();
  const { t, locale } = useTranslation();
  const [auction, setAuction] = useState<AuctionFull | null>(null);
  const [invoice, setInvoice] = useState<InvoiceRow | null>(null);
  const [statusEvents, setStatusEvents] = useState<StatusEventRow[]>([]);
  const [loading, setLoading] = useState(true);
  // Deleted car/listing: go back to the marketplace with "no longer available".
  const [missing, setMissing] = useState(false);
  useLeaveMissingListing(missing);
  const [now, setNow] = useState(new Date());

  // Shipping + delivery selection (drives the invoice total below). Starts from
  // the choice made on the vehicle page (it used to reset to Hamburg / no TÜV);
  // a confirmed order, once loaded, takes precedence.
  const [shippingMethod, setShippingMethod] = useState<"standard" | "door_to_door">(chosen?.method.kind === "door" ? "door_to_door" : "standard");
  const [port, setPort] = useState<string>(chosen?.method.kind === "port" ? chosen.method.port : "Hamburg");
  const [rates, setRates] = useState<ShippingRate[]>(FALLBACK_RATES);
  const [address, setAddress] = useState<DeliveryAddress>(EMPTY_DELIVERY_ADDRESS);
  const [tuv, setTuv] = useState(chosen?.tuv ?? false);
  const [savingOrder, setSavingOrder] = useState(false);
  const [orderSaved, setOrderSaved] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const restoredRef = useRef(false);
  // The order on screen is the stored one (no unsaved change): mirrored for the
  // refresh in loadInvoice, which then follows a change made on the website.
  const orderSavedRef = useRef(false);
  useEffect(() => { orderSavedRef.current = orderSaved; }, [orderSaved]);
  const lastKeyRef = useRef<string | null>(null);

  // Payment proof flow.
  const [proofOpen, setProofOpen] = useState(false);
  const [proofFiles, setProofFiles] = useState<ProofFile[]>([]);
  const [proofNote, setProofNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // The order on screen when the sheet was opened (see submitProof).
  const proofKeyRef = useRef<string | null>(null);

  // RoRo ports (the seed is shown while loading / offline), as on the vehicle page.
  useEffect(() => {
    let on = true;
    getShippingRates().then((r) => { if (on) setRates(r); });
    return () => { on = false; };
  }, []);
  const ports = portRoutes(rates);

  // Returns the invoice row (null: none yet), or undefined when it could not be read.
  const loadInvoice = async (): Promise<InvoiceRow | null | undefined> => {
    if (!user) return undefined;
    const { data: inv, error: invErr } = await supabase
      .from("invoices")
      .select(INVOICE_COLUMNS)
      .eq("auction_id", id)
      .eq("buyer_id", user.id)
      .maybeSingle();
    // A refresh that fails (offline) keeps the order on screen: a locked or paid
    // order used to lose its lock card and show the 36-hour countdown again.
    if (invErr) return undefined;
    const row = (inv as InvoiceRow | null) ?? null;
    setInvoice(row);
    // First load: start from the stored order, if the buyer already confirmed one.
    // A paid, cancelled or payment-declared order always shows what the database
    // holds: it can no longer be changed here (migration 045).
    const fixed = !!row && (row.status !== "pending" || !!row.payment_confirmed_at);
    // The buyer changed the order on the website while this screen showed the
    // stored order: show the new one (this screen kept calling the old one saved).
    const key = row ? orderKey(row) : null;
    const changedElsewhere = !!row && orderSavedRef.current && key !== lastKeyRef.current;
    lastKeyRef.current = key;
    if (row && (!restoredRef.current || fixed || changedElsewhere)) {
      restoredRef.current = true;
      if (row.shipping_method === "door_to_door" || row.shipping_method === "standard") {
        setShippingMethod(row.shipping_method);
        if (row.shipping_method === "standard") setPort(row.shipping_port ?? "Hamburg");
        setTuv((row.extras ?? []).some((e) => isTuvExtra(String(e?.name ?? ""))));
        if (row.shipping_method === "door_to_door") {
          setAddress({
            line1: row.shipping_line1 ?? "",
            line2: row.shipping_line2 ?? "",
            city: row.shipping_city ?? "",
            postalCode: row.shipping_postal_code ?? "",
            country: row.shipping_country ?? "",
            lat: row.shipping_latitude != null ? Number(row.shipping_latitude) : null,
            lon: row.shipping_longitude != null ? Number(row.shipping_longitude) : null,
          });
        }
        setOrderSaved(true);
      }
    }
    return row;
  };

  const lastLoad = useRef(0);
  const loadAll = useCallback(async () => {
    lastLoad.current = Date.now();
    {
      const { data, error } = await supabase
        .from("auctions")
        .select(`*, vehicle:vehicles!vehicle_id(${VEHICLE_PUBLIC_COLUMNS})`)
        .eq("id", id)
        .single();
      const full = (data as AuctionFull) ?? null;
      // A refresh that fails (offline) keeps what is on screen.
      if (full) setAuction(full);
      if ((!full && isMissingRow(error)) || (full && !full.vehicle)) { setMissing(true); return; }
      // Order-lifecycle events for this vehicle (sold → … → delivered).
      const vehicleId = full?.vehicle?.id;
      if (vehicleId) {
        const { data: ev } = await supabase
          .from("vehicle_status_events")
          .select("status, note, created_at")
          .eq("vehicle_id", vehicleId)
          .in("status", TIMELINE_STEPS as unknown as string[])
          .order("created_at", { ascending: true });
        setStatusEvents((ev as StatusEventRow[]) ?? []);
      }
      const row = await loadInvoice();
      // Opened before the remembered choices were read from storage (a cold
      // start straight onto this screen): apply the remembered one now, once,
      // unless a confirmed order was loaded (it always wins). Not while the
      // invoice can't be read (offline): the next load decides.
      if (!choiceReady.current && row !== undefined) {
        if (!chosen && !row?.shipping_method) {
          await loadOrderChoices();
          const r = orderChoice(id);
          if (r) {
            setShippingMethod(r.method.kind === "door" ? "door_to_door" : "standard");
            if (r.method.kind === "port") setPort(r.method.port);
            setTuv(r.tuv);
          }
        }
        choiceReady.current = true;
      }
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, user]);

  useEffect(() => { void loadAll(); }, [loadAll]);

  // Payment checks and the delivery steps are set by the admin: show them when
  // the buyer comes back to this screen or to the app (at most every 20 s).
  const REFRESH_MS = 20_000;
  useFocusEffect(useCallback(() => {
    if (Date.now() - lastLoad.current > REFRESH_MS) void loadAll();
  }, [loadAll]));
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active" && Date.now() - lastLoad.current > REFRESH_MS) void loadAll();
    });
    return () => sub.remove();
  }, [loadAll]);

  // Remember the choice while the order is not confirmed, so it reopens with it.
  useEffect(() => {
    if (!choiceReady.current || !invoice || invoice.shipping_method) return;
    rememberOrderChoice(id, { method: shippingMethod === "door_to_door" ? { kind: "door" } : { kind: "port", port }, tuv });
  }, [id, invoice, shippingMethod, port, tuv]);

  // Tick the countdown every minute (no need for second-level precision here).
  useEffect(() => {
    const i = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(i);
  }, []);

  const MAX_FILES = 5;
  const MAX_BYTES = 10 * 1024 * 1024;

  const addImage = async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) { Alert.alert(t("won.photosDisabledTitle"), t("won.photosDisabledBody")); return; }
    const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.8 });
    if (res.canceled || !res.assets?.[0]) return;
    const a = res.assets[0];
    addProof({ uri: a.uri, name: readablePickedName(a.fileName, a.mimeType ?? "image/jpeg", "photo"), mimeType: a.mimeType ?? "image/jpeg", size: a.fileSize ?? 0 });
  };

  const addDocument = async () => {
    const res = await DocumentPicker.getDocumentAsync({ type: ["application/pdf", "image/png", "image/jpeg"], multiple: false, copyToCacheDirectory: true });
    if (res.canceled || !res.assets?.[0]) return;
    const a = res.assets[0];
    addProof({ uri: a.uri, name: readablePickedName(a.name, a.mimeType ?? "application/pdf", "document"), mimeType: a.mimeType ?? "application/pdf", size: a.size ?? 0 });
  };

  const addProof = (f: ProofFile) => {
    if (!PROOF_ALLOWED_EXT.test(f.name) && !PROOF_ALLOWED_MIME.includes((f.mimeType || "").toLowerCase())) {
      Alert.alert(t("won.unsupportedFileTitle"), t("won.unsupportedFileBody", { name: f.name })); return;
    }
    if (f.size && f.size > MAX_BYTES) { Alert.alert(t("won.fileTooLargeTitle"), t("won.fileTooLargeBody", { name: f.name })); return; }
    // The same file twice is one proof (as on the web); a sixth file used to
    // be dropped without a word.
    if (proofFiles.some((e) => e.name === f.name && e.size === f.size)) return;
    if (proofFiles.length >= MAX_FILES) { Alert.alert(t("won.tooManyFilesTitle"), t("won.tooManyFilesBody", { max: MAX_FILES })); return; }
    setProofFiles((arr) => (arr.length >= MAX_FILES ? arr : [...arr, f]));
  };

  const submitProof = async () => {
    if (!invoice) return;
    if (proofFiles.length === 0) { Alert.alert(t("won.attachProofTitle"), t("won.attachProofBody")); return; }
    setSubmitting(true);
    try {
      // Declaring payment freezes the order (045), so it must be the order the
      // buyer saw when opening this sheet: it may have been changed meanwhile on
      // the website (a refresh behind the sheet, e.g. after the file picker, also
      // counts: the sheet covers the order).
      const { data: fresh, error: freshErr } = await supabase
        .from("invoices").select(INVOICE_COLUMNS).eq("id", invoice.id).maybeSingle();
      if (freshErr) throw freshErr;
      if (!fresh) throw userError(t("won.submitFailedBody"));
      if (orderKey(fresh as unknown as InvoiceRow) !== proofKeyRef.current) {
        setProofOpen(false);
        await loadInvoice();
        Alert.alert(t("won.orderChangedTitle"), t("won.orderChangedBody"));
        return;
      }
      // Private "payment-proofs" bucket. Path = {invoice_id}/{file} so the
      // bucket RLS lets the owning buyer upload to their invoice folder.
      // Store the storage KEY (path), not a public URL — admins read via
      // 7-day signed URLs (matches the web app).
      const uploaded: { path: string; filename: string; uploaded_at: string }[] = [];
      for (const f of proofFiles) {
        const safe = f.name.replace(/[^a-zA-Z0-9._-]+/g, "_");
        const key = `${invoice.id}/${Date.now()}-${safe}`;
        // React Native's fetch(uri).blob() hands Supabase a Blob whose bytes
        // don't cross the bridge, so Storage ends up with a 0-byte file. Read
        // the real bytes into an ArrayBuffer first (works for PDF + images; no
        // expo-file-system needed, so this stays OTA-safe).
        const bytes = new Uint8Array(await (await fetch(f.uri)).arrayBuffer());
        if (bytes.byteLength === 0) throw userError(t("won.fileEmptyReselect", { name: f.name }));
        const { error: upErr } = await supabase.storage.from("payment-proofs")
          .upload(key, bytes, { contentType: proofContentType(f), upsert: false });
        if (upErr) throw upErr;
        // Confirm the stored object is non-zero; if empty, remove it and fail
        // rather than recording a broken proof reference on the invoice.
        const fname = key.slice(key.lastIndexOf("/") + 1);
        const { data: listed } = await supabase.storage.from("payment-proofs").list(invoice.id, { search: fname, limit: 100 });
        const storedSize = (listed?.find((o) => o.name === fname)?.metadata as { size?: number } | undefined)?.size;
        if (storedSize === 0) {
          await supabase.storage.from("payment-proofs").remove([key]).catch(() => {});
          throw userError(t("won.fileUploadedEmpty", { name: f.name }));
        }
        uploaded.push({ path: key, filename: f.name, uploaded_at: new Date().toISOString() });
      }
      const { error } = await supabase.rpc("submit_payment_proof", {
        p_invoice_id: invoice.id, p_urls: uploaded, p_note: proofNote,
      });
      if (error) throw error;
      setProofOpen(false);
      setProofFiles([]);
      setProofNote("");
      await loadInvoice();
      Alert.alert(t("won.proofSubmittedTitle"), t("won.proofSubmittedBody", { days: PAYMENT_WORKING_DAYS }));
    } catch (e) {
      // Translated only: offline this showed fetch's English "Network request failed".
      Alert.alert(t("won.submitFailedTitle"), errorText(e, t, "won.submitFailedBody"));
    } finally {
      setSubmitting(false);
    }
  };

  // Mint a signed, login-free PDF URL from the web app. The bare /pdf route
  // needs a session cookie that mobile Safari doesn't have (the old "Unauthorized
  // black screen"); /pdf-url returns a 7-day HMAC-signed URL anyone can open.
  // OTA-safe: pure fetch + Linking + RN-core Share (no native PDF modules — the
  // 1.0.0 binary lacks expo-file-system/sharing/web-browser). The PDF is also
  // emailed to the buyer as a real attachment server-side.
  const signedPdfUrl = async (): Promise<string | null> => {
    if (!invoice) return null;
    const { data: { session } } = await supabase.auth.getSession();
    const tok = session?.access_token;
    if (!tok) { if (__DEV__) console.warn("[pdf] no session token"); return null; }
    try {
      const res = await fetch(`${WEB_URL}/api/invoice/${invoice.id}/pdf-url`, {
        headers: { Authorization: `Bearer ${tok}` },
      });
      if (!res.ok) { if (__DEV__) console.warn("[pdf] /pdf-url HTTP", res.status); return null; }
      const json = await res.json();
      if (typeof json?.url !== "string") { if (__DEV__) console.warn("[pdf] no url in response", json); return null; }
      if (__DEV__) console.log("[pdf] signed url", json.url);
      return json.url;
    } catch (e) {
      if (__DEV__) console.warn("[pdf] fetch failed", (e as Error)?.message);
      return null;
    }
  };

  const viewPdf = async () => {
    setPdfBusy(true);
    const url = await signedPdfUrl();
    setPdfBusy(false);
    if (!url) { Alert.alert(t("won.openInvoiceFailedTitle"), t("won.openInvoiceFailedBody")); return; }
    try { await Linking.openURL(url); }
    catch { Alert.alert(t("won.openInvoiceFailedTitle"), t("won.openInvoiceFailedBody")); }
  };

  const sharePdf = async () => {
    setPdfBusy(true);
    const url = await signedPdfUrl();
    setPdfBusy(false);
    if (!url) { Alert.alert(t("won.openInvoiceFailedTitle"), t("won.openInvoiceFailedBody")); return; }
    try { await Share.share({ url, message: t("won.sharePdfMessage", { url }) }); }
    catch { /* user dismissed the share sheet */ }
  };

  if (loading || missing) return <Spinner label={t("won.loadingInvoice")} />;
  if (!auction || !auction.vehicle) {
    return <View style={styles.center}><Text>{t("auction.notFound")}</Text></View>;
  }

  // The invoice's own amounts once it exists (what the server billed).
  const hammerEur = invoice?.amount_eur != null ? Number(invoice.amount_eur) : (auction.current_bid_eur ?? auction.starting_price_eur ?? 0);
  const feeEur = invoice?.platform_fee_eur != null ? Number(invoice.platform_fee_eur) : Math.round(hammerEur * PLATFORM_FEE_PCT * 100) / 100;
  // Paid or cancelled: the order can no longer be changed (the server refuses too).
  const locked = !!invoice && invoice.status !== "pending";
  const storedMethod = invoice?.shipping_method === "standard" || invoice?.shipping_method === "door_to_door"
    ? invoice.shipping_method : null;
  // Payment declared on a confirmed order: frozen for the buyer (migration 045;
  // the server refuses with ORDER_LOCKED). A never-confirmed order can be confirmed once.
  const frozen = !locked && !!invoice?.payment_confirmed_at && !!storedMethod;
  // Declaring payment freezes the order, so the order on screen is confirmed first.
  const canDeclarePayment = orderSaved && !!storedMethod;
  // Door-to-door is priced from the delivery address: €4500 flat + €3.50/km from
  // Hamburg. Use the geocoded lat/lon (Haversine) when the buyer picked an
  // autofill suggestion, else fall back to the country/city lookup table.
  const isDoor = shippingMethod === "door_to_door";
  const distanceKm = isDoor
    ? (address.lat != null && address.lon != null
        ? distanceFromHamburgCoords(address.lat, address.lon)
        : distanceFromHamburgKm(countryName(address.country), address.city))
    : null;
  const methodEur = isDoor ? shippingCostEur("door_to_door", distanceKm ?? 0) : PORT_FLAT_EUR;
  const tuvEur = tuv ? TUV_EUR : 0;
  const totalEur = Math.round((hammerEur + feeEur + methodEur + tuvEur) * 100) / 100;
  // The delivery address of a frozen door-to-door order, on one line.
  const addressLine = isDoor
    ? [address.line1, address.line2, [address.postalCode, address.city].filter(Boolean).join(" "),
       address.country ? countryLabel(address.country, t) : ""]
        .map((s) => s.trim()).filter(Boolean).join(", ")
    : "";

  const v = auction.vehicle;
  const isWinner = !!user && auction.winner_id === user.id;

  // Confirm the order: persist shipping + extras to the invoice and send the
  // invoice email, via the bearer-authed web endpoint (the buy_now RPC alone
  // sends no email — this is the unified completion point, matching web).
  const confirmOrder = async () => {
    if (!invoice) return;
    if (isDoor && (!address.line1.trim() || !address.city.trim() || !address.postalCode.trim() || !address.country.trim())) {
      Alert.alert(t("won.completeAddressTitle"), t("won.completeAddressBody"));
      return;
    }
    setSavingOrder(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const tok = session?.access_token;
      if (!tok) throw userError(t("won.orderFailedBody"));
      const body = {
        shippingMethod,
        shippingPort: isDoor ? null : port,
        shippingEur: methodEur,
        distanceKm,
        ...(isDoor ? {
          shippingLine1: address.line1,
          shippingLine2: address.line2,
          shippingCity: address.city,
          shippingPostalCode: address.postalCode,
          shippingCountry: address.country,
          shippingLatitude: address.lat,
          shippingLongitude: address.lon,
        } : {}),
        extras: tuv ? [{ name: "German Registration (TÜV)", price_eur: TUV_EUR }] : [],
      };
      const res = await fetch(`${WEB_URL}/api/invoice/${invoice.id}/finalize`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}` },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      // Payment was declared meanwhile (e.g. on the web): the order is frozen (045).
      if (json?.code === "ORDER_LOCKED") {
        await loadInvoice();
        Alert.alert(t("won.orderLockedTitle"), t("won.orderLockedError"));
        return;
      }
      // The endpoint's own error text is English: show translated text instead.
      if (json?.code === "INVOICE_NOT_PENDING") throw userError(t("won.orderClosed"));
      if (!res.ok || !json?.ok) throw new Error(String(json?.error ?? "finalize failed"));
      setOrderSaved(true);
      await loadInvoice();
      Alert.alert(t("won.orderSavedTitle"), t("won.orderSavedBody"));
    } catch (e) {
      Alert.alert(t("won.orderFailedTitle"), errorText(e, t, "won.orderFailedBody"));
    } finally {
      setSavingOrder(false);
    }
  };

  const confirmed = !!invoice?.payment_confirmed_at;
  const createdAt = invoice?.created_at ? new Date(invoice.created_at) : new Date();
  const confirmDeadline = new Date(createdAt.getTime() + CONFIRM_WINDOW_HOURS * 3600_000);
  const payDeadline = addWorkingDays(invoice?.payment_confirmed_at ? new Date(invoice.payment_confirmed_at) : new Date(), PAYMENT_WORKING_DAYS);
  const confirmExpired = !confirmed && confirmDeadline.getTime() <= now.getTime();

  // Order-status timeline: index the latest event per status, then resolve each
  // of the four steps to complete / current / future.
  const eventByStatus = new Map<string, StatusEventRow>();
  for (const e of statusEvents) {
    const prev = eventByStatus.get(e.status);
    if (!prev || new Date(e.created_at) > new Date(prev.created_at)) eventByStatus.set(e.status, e);
  }
  const vehicleStatus: VehicleStatus | null = v.status ?? null;
  const currentStepIndex = TIMELINE_STEPS.indexOf(vehicleStatus as TimelineStatus);

  // Keyboard-aware: on Android (edge-to-edge, no window resize) the delivery
  // address fields sat behind the keyboard while typing (B-37).
  return (
    <KeyboardAwareScroll style={{ flex: 1, backgroundColor: theme.colors.bg }} contentContainerStyle={{ paddingBottom: 40 }}>
      {/* Celebration banner */}
      <LinearGradient
        colors={["#039855", "#027A48"]}
        start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
        style={styles.heroCard}
      >
        <View style={styles.trophyWrap}>
          <Ionicons name="trophy" size={36} color={theme.colors.white} />
        </View>
        <Text style={styles.heroTitle}>{t("won.congrats")}</Text>
        <Text style={styles.heroSub}>
          {isWinner ? t("won.subtitle") : t("won.closed")}
        </Text>
        <Text style={styles.heroVehicle}>
          {`${v.year} ${v.make} ${v.model}${v.trim ? " " + v.trim : ""}`}
        </Text>
        <Text style={styles.heroPrice}>{format(hammerEur)}</Text>
      </LinearGradient>

      {/* Currency switcher */}
      <View style={styles.currencyRow}>
        <CurrencyPills />
      </View>

      {/* Order-status timeline (sold → picked_up → in_transit → delivered) */}
      {isWinner && (
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Ionicons name="navigate-outline" size={16} color={theme.colors.brand} />
            <Text style={styles.sectionTitle}>{t("timeline.orderStatus")}</Text>
          </View>

          <View style={styles.timelineCard}>
            {TIMELINE_STEPS.map((step, i) => {
              const event = eventByStatus.get(step);
              // Sold counts as complete once the vehicle is sold, even with no
              // explicit event row (orders predating the events table).
              const soldComplete = step === "sold" && (!!v.sold_at || vehicleStatus === "sold" || currentStepIndex > 0);
              const isComplete = !!event || soldComplete;
              const isCurrent = vehicleStatus === step;
              const dateIso = event?.created_at ?? (step === "sold" ? v.sold_at ?? null : null);
              const isLast = i === TIMELINE_STEPS.length - 1;

              const circleColor = isComplete
                ? theme.colors.success
                : isCurrent
                  ? theme.colors.brand
                  : theme.colors.border;
              const iconName: keyof typeof Ionicons.glyphMap = isComplete
                ? "checkmark"
                : isCurrent
                  ? "ellipse"
                  : TIMELINE_ICON[step];

              return (
                <View key={step} style={styles.tlRow}>
                  {/* Rail: circle + connector */}
                  <View style={styles.tlRail}>
                    <View style={[styles.tlCircle, { backgroundColor: circleColor, borderColor: circleColor }]}>
                      <Ionicons
                        name={iconName}
                        size={isCurrent && !isComplete ? 10 : 14}
                        color={isComplete || isCurrent ? theme.colors.white : theme.colors.textLight}
                      />
                    </View>
                    {!isLast && (
                      <View style={[styles.tlConnector, { backgroundColor: isComplete ? theme.colors.success : theme.colors.border }]} />
                    )}
                  </View>

                  {/* Step content */}
                  <View style={[styles.tlContent, !isLast && { paddingBottom: 18 }]}>
                    <Text
                      style={[
                        styles.tlLabel,
                        isComplete ? styles.tlLabelDone : isCurrent ? styles.tlLabelCurrent : styles.tlLabelFuture,
                      ]}
                    >
                      {t(TIMELINE_LABEL_KEY[step])}
                    </Text>
                    {dateIso && <Text style={styles.tlDate}>{formatEventDate(dateIso, locale)}</Text>}
                    {event?.note ? <Text style={styles.tlNote}>{event.note}</Text> : null}
                  </View>
                </View>
              );
            })}
          </View>
        </View>
      )}

      {/* Payment declared: the order can no longer be changed here (045). */}
      {isWinner && frozen && (
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Ionicons name="cube-outline" size={16} color={theme.colors.brand} />
            <Text style={styles.sectionTitle}>{t("won.shipMethod")}</Text>
          </View>
          <View style={styles.lockedCard}>
            <Ionicons name="lock-closed-outline" size={18} color={theme.colors.textMuted} />
            <View style={{ flex: 1 }}>
              <Text style={styles.lockedTitle}>{t("won.orderLockedTitle")}</Text>
              <Text style={styles.lockedBody}>{t("won.orderLockedBody")}</Text>
              {addressLine ? <Text style={styles.lockedAddr}>{addressLine}</Text> : null}
            </View>
          </View>
        </View>
      )}

      {/* Shipping & delivery — choose Standard port or Door-to-door (address) */}
      {isWinner && !locked && !frozen && (
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Ionicons name="cube-outline" size={16} color={theme.colors.brand} />
            <Text style={styles.sectionTitle}>{t("won.shipMethod")}</Text>
          </View>
          <View style={{ gap: 10 }}>
            {/* Standard port */}
            <Pressable
              onPress={() => { setShippingMethod("standard"); setOrderSaved(false); }}
              style={({ pressed }) => [styles.shipCard, !isDoor && styles.shipCardActive, pressed && { opacity: 0.95 }]}
            >
              <View style={[styles.radio, !isDoor && styles.radioActive]}>{!isDoor && <View style={styles.radioInner} />}</View>
              <View style={{ flex: 1 }}>
                <Text style={styles.shipTitle}>{t("won.standardShipping")}</Text>
                <Text style={styles.shipSub}>{t("won.standardSub", { port: portLabel(port, t) })}</Text>
              </View>
              <Text style={styles.shipPrice}>{format(PORT_FLAT_EUR)}</Text>
            </Pressable>

            {/* RoRo port (same price for every port) — the order records it */}
            {!isDoor && (
              <View style={styles.portList}>
                {ports.map((r, i) => {
                  const name = r.destination_port ?? "";
                  const on = name === port;
                  const code = PORT_COUNTRY[name];
                  return (
                    <Pressable
                      key={r.route_key}
                      onPress={() => { setPort(name); setOrderSaved(false); }}
                      style={({ pressed }) => [styles.portRow, i === ports.length - 1 && { borderBottomWidth: 0 }, pressed && { opacity: 0.9 }]}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: on }}
                    >
                      <View style={[styles.radio, on && styles.radioActive]}>{on && <View style={styles.radioInner} />}</View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.portName} numberOfLines={1}>{portLabel(name, t)}{code ? `, ${countryLabel(code, t)}` : ""}</Text>
                        <Text style={styles.portMeta}>{t("shipping.transitDays", { min: r.transit_days_min ?? "", max: r.transit_days_max ?? "" })}</Text>
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            )}

            {/* Door-to-door */}
            <Pressable
              onPress={() => { setShippingMethod("door_to_door"); setOrderSaved(false); }}
              style={({ pressed }) => [styles.shipCard, isDoor && styles.shipCardActive, pressed && { opacity: 0.95 }]}
            >
              <View style={[styles.radio, isDoor && styles.radioActive]}>{isDoor && <View style={styles.radioInner} />}</View>
              <View style={{ flex: 1 }}>
                <Text style={styles.shipTitle}>{t("shipping.doorToDoor")}</Text>
                <Text style={styles.shipSub}>{t("shipping.doorToDoorSubtitle")}</Text>
              </View>
              <Text style={styles.shipPrice}>{format(PORT_FLAT_EUR)}+</Text>
            </Pressable>

            {isDoor && (
              <View style={styles.addrCard}>
                <AddressAutocomplete value={address} onChange={(a) => { setAddress(a); setOrderSaved(false); }} />
                <Text style={styles.distanceLine}>
                  {t("addr.distance")}: <Text style={styles.distanceVal}>{distanceKm ?? 0} km</Text>
                  {" "}({address.lat != null && address.lon != null ? t("addr.located") : t("addr.estimated")}) · {format(methodEur)}
                </Text>
              </View>
            )}

            {/* German Registration (TÜV) — combinable with either method */}
            <Pressable
              onPress={() => { setTuv((x) => !x); setOrderSaved(false); }}
              style={({ pressed }) => [styles.shipCard, tuv && styles.shipCardActive, pressed && { opacity: 0.95 }]}
            >
              <View style={[styles.checkbox, tuv && styles.checkboxActive]}>{tuv && <Ionicons name="checkmark" size={13} color={theme.colors.white} />}</View>
              <View style={{ flex: 1 }}>
                <Text style={styles.shipTitle}>{t("won.germanReg")}</Text>
                <Text style={styles.shipSub}>{t("shipping.germanRegistrationSubtitle")}</Text>
              </View>
              <Text style={styles.shipPrice}>{format(TUV_EUR)}</Text>
            </Pressable>
          </View>
        </View>
      )}

      {/* Invoice */}
      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Ionicons name="receipt-outline" size={16} color={theme.colors.brand} />
          <Text style={styles.sectionTitle}>{t("won.invoice")}</Text>
        </View>

        <View style={styles.invoiceCard}>
          {/* Vehicle */}
          <View style={styles.invRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.invLabel}>{t("won.vehicleLabel")}</Text>
              <Text style={styles.invValue}>
                {`${v.year} ${v.make} ${v.model}${v.trim ? " " + v.trim : ""}`}
              </Text>
              <Text style={styles.invMeta}>{t("won.vinMeta", { vin: v.vin, city: v.location_city, country: v.location_country })}</Text>
            </View>
          </View>

          <View style={styles.divider} />

          <LineItem label={t("won.hammer")} value={format(hammerEur)} />
          <LineItem label={t("won.platformFee")} value={format(feeEur)} />
          <LineItem
            label={isDoor ? `${t("shipping.doorToDoor")} (${distanceKm ?? 0} km)` : `${t("won.standardShipping")} (${portLabel(port, t)})`}
            value={format(methodEur)}
            sub={t("won.selectedDelivery")}
          />
          {tuv && (
            <LineItem label={t("won.germanReg")} value={format(tuvEur)} sub={t("won.addOnService")} />
          )}

          <View style={styles.totalRow}>
            <Text style={styles.totalLabel}>{t("won.totalDue")}</Text>
            <Text style={styles.totalAmount}>{format(totalEur)}</Text>
          </View>
        </View>

        <CustomsDisclaimer style={{ marginTop: 12 }} />

        {/* Confirm the shipping + extras selection → persists to the invoice and
            sends the invoice email (the unified completion point for Buy Now). */}
        {isWinner && invoice && !locked && !frozen && (
          <Pressable
            onPress={confirmOrder}
            disabled={savingOrder}
            style={({ pressed }) => [styles.confirmOrderBtn, savingOrder && { opacity: 0.6 }, pressed && { opacity: 0.9 }]}
          >
            {orderSaved ? <Ionicons name="checkmark-circle" size={16} color={theme.colors.white} /> : null}
            <Text style={styles.confirmOrderText}>
              {savingOrder ? t("won.savingOrder") : orderSaved ? t("won.orderConfirmed") : t("won.confirmOrder")}
            </Text>
          </Pressable>
        )}

        {invoice && (
          <View style={styles.pdfRow}>
            <Pressable
              onPress={viewPdf}
              disabled={pdfBusy}
              style={({ pressed }) => [styles.pdfBtn, pdfBusy && { opacity: 0.6 }, pressed && { opacity: 0.9 }]}
            >
              <Ionicons name="eye-outline" size={16} color={theme.colors.brand} />
              <Text style={styles.pdfBtnText}>{t("won.viewPdf")}</Text>
            </Pressable>
            <Pressable
              onPress={sharePdf}
              disabled={pdfBusy}
              style={({ pressed }) => [styles.pdfBtn, pdfBusy && { opacity: 0.6 }, pressed && { opacity: 0.9 }]}
            >
              <Ionicons name="share-outline" size={16} color={theme.colors.brand} />
              <Text style={styles.pdfBtnText}>{t("won.sharePdf")}</Text>
            </Pressable>
          </View>
        )}
      </View>

      {/* Two-step payment timeline (or "payment received" once paid) */}
      {invoice?.status === "paid" ? (
        <View style={styles.section}>
          <View style={[styles.deadlineCard, { backgroundColor: "#ecfdf3", borderColor: "#a6f4c5" }]}>
            <View style={styles.deadlineIcon}>
              <Ionicons name="checkmark-circle-outline" size={20} color={theme.colors.success} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.deadlineEyebrow, { color: theme.colors.success }]}>{t("won.paidTitle")}</Text>
              <Text style={[styles.payBody, { marginTop: 6 }]}>{t(vehicleStatus === "delivered" ? "won.paidBodyDelivered" : "won.paidBody")}</Text>
            </View>
          </View>
        </View>
      ) : !confirmed ? (
        <View style={styles.section}>
          <View style={[styles.deadlineCard, confirmExpired && { backgroundColor: theme.colors.errorBg, borderColor: "#fda29b" }]}>
            <View style={styles.deadlineIcon}>
              <Ionicons name="time-outline" size={20} color={confirmExpired ? theme.colors.error : theme.colors.warning} />
            </View>
            <View style={{ flex: 1 }}>
              {confirmExpired ? (
                <>
                  <Text style={[styles.deadlineEyebrow, { color: theme.colors.error }]}>{t("won.confirmExpiredEyebrow")}</Text>
                  <Text style={styles.payBody}>{t("won.confirmExpiredBody")}</Text>
                </>
              ) : (
                <>
                  <Text style={styles.deadlineEyebrow}>{t("won.confirmWithinHours", { hours: CONFIRM_WINDOW_HOURS })}</Text>
                  <Text style={styles.deadlineDate}>{formatDeadline(confirmDeadline, locale)}</Text>
                  <Text style={styles.deadlineRemaining}>{formatCountdownToDeadline(confirmDeadline, now, t)}</Text>
                  <Text style={[styles.payBody, { marginTop: 6 }]}>
                    {t("won.confirmIntentBody", { days: PAYMENT_WORKING_DAYS })}
                  </Text>
                  {invoice && (
                    <>
                      {/* Declaring payment freezes the order (045): confirm it first. */}
                      <Pressable
                        onPress={() => { proofKeyRef.current = invoice ? orderKey(invoice) : null; setProofOpen(true); }}
                        disabled={!canDeclarePayment}
                        accessibilityState={{ disabled: !canDeclarePayment }}
                        style={({ pressed }) => [styles.confirmBtn, !canDeclarePayment && { opacity: 0.5 }, pressed && { opacity: 0.9 }]}
                      >
                        <Ionicons name="cloud-upload-outline" size={16} color={theme.colors.white} />
                        <Text style={styles.confirmText}>{t("won.confirmPayment")}</Text>
                      </Pressable>
                      {!canDeclarePayment && <Text style={styles.confirmFirst}>{t("won.confirmOrderFirst")}</Text>}
                    </>
                  )}
                </>
              )}
            </View>
          </View>
        </View>
      ) : (
        <View style={styles.section}>
          <View style={[styles.deadlineCard, { backgroundColor: "#ecfdf3", borderColor: "#a6f4c5" }]}>
            <View style={styles.deadlineIcon}>
              <Ionicons name="checkmark-circle-outline" size={20} color={theme.colors.success} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.deadlineEyebrow, { color: theme.colors.success }]}>
                {t("won.paymentConfirmedEyebrow", { days: PAYMENT_WORKING_DAYS })}
              </Text>
              <Text style={styles.deadlineDate}>{formatDeadline(payDeadline, locale)}</Text>
              <Text style={[styles.deadlineRemaining, { color: theme.colors.success }]}>{formatCountdownToDeadline(payDeadline, now, t)}</Text>
              <Text style={[styles.payBody, { marginTop: 6 }]}>{t("won.latePaymentNote")}</Text>
            </View>
          </View>
        </View>
      )}

      {/* Payment instructions — not once the invoice is paid or cancelled
          (they read as a request to pay again on a delivered order). */}
      {!locked && (
      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Ionicons name="card-outline" size={16} color={theme.colors.brand} />
          <Text style={styles.sectionTitle}>{t("won.paymentTitle")}</Text>
        </View>

        <View style={styles.payCard}>
          <Text style={styles.payBody}>{t("won.payIntro", { days: PAYMENT_WORKING_DAYS })}</Text>

          <View style={styles.bankBox}>
            <Ionicons name="business-outline" size={16} color={theme.colors.textMuted} />
            {/* The address on a line of its own, with no full stop after it: a
                long one used to push that "." onto a line by itself. */}
            <View style={{ flex: 1 }}>
              <Text style={styles.bankText}>{user?.email ? t("won.bankDetailsTo") : `${t("won.bankDetails")}.`}</Text>
              {user?.email ? <Text style={styles.bankEmail} selectable>{user.email}</Text> : null}
            </View>
          </View>

          <Pressable
            onPress={() => {
              void Share.share({
                message: t("won.shareSummaryMessage", {
                  vehicle: `${v.year} ${v.make} ${v.model}${v.trim ? " " + v.trim : ""}`,
                  total: format(totalEur),
                  hours: CONFIRM_WINDOW_HOURS,
                  days: PAYMENT_WORKING_DAYS,
                }),
              });
            }}
            style={({ pressed }) => [styles.shareBtn, pressed && { opacity: 0.9 }]}
          >
            <Ionicons name="share-outline" size={16} color={theme.colors.brand} />
            <Text style={styles.shareText}>{t("won.share")}</Text>
          </Pressable>
        </View>
      </View>
      )}

      {/* Footer actions */}
      <View style={styles.footer}>
        <Pressable
          onPress={() => navigation.navigate("Marketplace")}
          style={({ pressed }) => [styles.footerOutline, pressed && { opacity: 0.92 }]}
        >
          <Ionicons name="grid-outline" size={16} color={theme.colors.brand} />
          <Text style={styles.footerOutlineText}>{t("won.backMarket")}</Text>
        </Pressable>
        <Pressable
          onPress={() => navigation.navigate("VehicleDetail", { id: v.id })}
          style={({ pressed }) => [styles.footerOutline, pressed && { opacity: 0.92 }]}
        >
          <Ionicons name="document-text-outline" size={16} color={theme.colors.brand} />
          <Text style={styles.footerOutlineText}>{t("won.viewVehicle")}</Text>
        </Pressable>
      </View>

      {/* Payment proof upload modal */}
      <Modal visible={proofOpen} transparent animationType="slide" onRequestClose={() => setProofOpen(false)}>
        <KeyboardAvoider sheet style={styles.proofBackdrop}>
          <View style={styles.proofSheet}>
            <View style={styles.proofHeader}>
              <Text style={styles.proofTitle}>{t("won.proofModalTitle")}</Text>
              <Pressable onPress={() => setProofOpen(false)} hitSlop={10}>
                <Ionicons name="close" size={22} color={theme.colors.textMuted} />
              </Pressable>
            </View>
            <Text style={styles.proofSub}>
              {t("won.proofModalSub", { max: MAX_FILES, size: MAX_BYTES / (1024 * 1024) })}
            </Text>

            <View style={styles.proofPickRow}>
              <Pressable onPress={addImage} style={({ pressed }) => [styles.proofPickBtn, pressed && { opacity: 0.9 }]}>
                <Ionicons name="image-outline" size={18} color={theme.colors.brand} />
                <Text style={styles.proofPickText}>{t("won.addPhoto")}</Text>
              </Pressable>
              <Pressable onPress={addDocument} style={({ pressed }) => [styles.proofPickBtn, pressed && { opacity: 0.9 }]}>
                <Ionicons name="document-outline" size={18} color={theme.colors.brand} />
                <Text style={styles.proofPickText}>{t("won.addPdfFile")}</Text>
              </Pressable>
            </View>

            {proofFiles.map((f, i) => (
              <View key={`${f.name}-${i}`} style={styles.proofFileRow}>
                <Ionicons name="attach-outline" size={16} color={theme.colors.textLight} />
                <Text style={styles.proofFileName} numberOfLines={1}>{f.name}</Text>
                <Pressable onPress={() => setProofFiles((arr) => arr.filter((_, idx) => idx !== i))} hitSlop={8}>
                  <Ionicons name="close-circle" size={18} color={theme.colors.textLight} />
                </Pressable>
              </View>
            ))}

            <TextInput
              value={proofNote}
              onChangeText={setProofNote}
              placeholder={t("won.proofNotePlaceholder")}
              placeholderTextColor={theme.colors.textLight}
              multiline
              style={styles.proofNote}
            />

            <Pressable
              onPress={submitProof}
              disabled={submitting || proofFiles.length === 0}
              style={({ pressed }) => [styles.proofSubmit, (submitting || proofFiles.length === 0) && { opacity: 0.5 }, pressed && { opacity: 0.9 }]}
            >
              <Text style={styles.proofSubmitText}>{submitting ? t("won.submitting") : t("won.submitProof")}</Text>
            </Pressable>
          </View>
        </KeyboardAvoider>
      </Modal>
    </KeyboardAwareScroll>
  );
}

function LineItem({ label, sub, value }: { label: string; sub?: string; value: string }) {
  return (
    <View style={styles.lineRow}>
      <View style={{ flex: 1 }}>
        <Text style={styles.lineLabel}>{label}</Text>
        {sub && <Text style={styles.lineSub}>{sub}</Text>}
      </View>
      <Text style={styles.lineValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  portList: {
    marginTop: -2, marginLeft: 14, borderLeftWidth: 2, borderLeftColor: theme.colors.border,
    paddingLeft: 12,
  },
  portRow: {
    flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10,
    borderBottomWidth: 1, borderBottomColor: theme.colors.border,
  },
  portName: { fontSize: 14, fontWeight: "700", color: theme.colors.text },
  portMeta: { fontSize: 12, color: theme.colors.textMuted, marginTop: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },

  heroCard: {
    margin: 16, marginTop: 24,
    padding: 24, borderRadius: 20,
    alignItems: "center",
    shadowColor: theme.colors.success, shadowOpacity: 0.25, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 6,
  },
  trophyWrap: {
    width: 72, height: 72, borderRadius: 36,
    backgroundColor: "rgba(255,255,255,0.18)",
    alignItems: "center", justifyContent: "center",
    borderWidth: 2, borderColor: "rgba(255,255,255,0.32)",
    marginBottom: 14,
  },
  heroTitle:   { fontSize: 26, fontWeight: "800", color: theme.colors.white, letterSpacing: -0.3 },
  heroSub:     { fontSize: 13, color: "rgba(255,255,255,0.92)", marginTop: 4, fontWeight: "600" },
  heroVehicle: { fontSize: 16, color: theme.colors.white, marginTop: 16, fontWeight: "800" },
  heroPrice:   { fontSize: 36, fontWeight: "800", color: theme.colors.white, marginTop: 4 },

  currencyRow: { paddingHorizontal: 20, marginTop: 4, marginBottom: 4 },

  section: { paddingHorizontal: 16, marginTop: 18 },
  sectionHeader: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 10, paddingHorizontal: 4 },
  sectionTitle:  { fontSize: 14, fontWeight: "800", color: theme.colors.text },

  invoiceCard: {
    backgroundColor: theme.colors.white,
    borderRadius: 16, borderWidth: 1, borderColor: theme.colors.border,
    padding: 16,
  },
  invRow:    { flexDirection: "row", alignItems: "center", gap: 12 },
  invLabel:  { fontSize: 10, color: theme.colors.textLight, fontWeight: "800", textTransform: "uppercase", letterSpacing: 0.5 },
  invValue:  { fontSize: 15, fontWeight: "800", color: theme.colors.text, marginTop: 4 },
  invMeta:   { fontSize: 11, color: theme.colors.textLight, marginTop: 2, fontWeight: "600" },

  divider: { height: 1, backgroundColor: theme.colors.border, marginVertical: 14 },

  lineRow:   { flexDirection: "row", alignItems: "center", paddingVertical: 6 },
  lineLabel: { fontSize: 13, color: theme.colors.text, fontWeight: "600" },
  lineSub:   { fontSize: 11, color: theme.colors.textLight, marginTop: 2 },
  lineValue: { fontSize: 14, fontWeight: "800", color: theme.colors.text },

  totalRow: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    marginTop: 12, paddingTop: 12,
    borderTopWidth: 1, borderTopColor: theme.colors.border,
  },
  totalLabel: { fontSize: 12, color: theme.colors.textLight, fontWeight: "800", textTransform: "uppercase", letterSpacing: 0.5 },
  totalAmount:{ fontSize: 22, fontWeight: "800", color: theme.colors.brand },

  timelineCard: {
    backgroundColor: theme.colors.white,
    borderRadius: 16, borderWidth: 1, borderColor: theme.colors.border,
    padding: 16,
  },
  tlRow:       { flexDirection: "row", gap: 12 },
  tlRail:      { alignItems: "center", width: 28 },
  tlCircle:    { width: 28, height: 28, borderRadius: 14, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  tlConnector: { width: 2, flex: 1, minHeight: 22, marginTop: 2 },
  tlContent:   { flex: 1, paddingTop: 3 },
  tlLabel:        { fontSize: 14, fontWeight: "800" },
  tlLabelDone:    { color: theme.colors.text },
  tlLabelCurrent: { color: theme.colors.brandDark },
  tlLabelFuture:  { color: theme.colors.textLight },
  tlDate:      { fontSize: 11, color: theme.colors.textLight, fontWeight: "600", marginTop: 2 },
  tlNote:      { fontSize: 12, color: theme.colors.textMuted, marginTop: 3, lineHeight: 17 },

  deadlineCard: {
    flexDirection: "row", alignItems: "center", gap: 12,
    padding: 16, borderRadius: 14,
    backgroundColor: theme.colors.warningBg,
    borderWidth: 1, borderColor: "#fedf89",
  },
  deadlineIcon: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.white },
  deadlineEyebrow:  { fontSize: 10, color: theme.colors.warning, fontWeight: "800", textTransform: "uppercase", letterSpacing: 0.5 },
  deadlineDate:     { fontSize: 15, color: theme.colors.text, fontWeight: "800", marginTop: 4 },
  deadlineRemaining:{ fontSize: 12, color: theme.colors.warning, fontWeight: "700", marginTop: 2 },
  confirmBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, marginTop: 12, height: 44, borderRadius: 10, backgroundColor: theme.colors.brand },
  confirmText: { color: theme.colors.white, fontWeight: "800", fontSize: 14 },
  confirmFirst: { marginTop: 8, fontSize: 12, color: theme.colors.warning, fontWeight: "700", lineHeight: 17 },

  // Frozen order (payment declared, migration 045)
  lockedCard: {
    flexDirection: "row", alignItems: "flex-start", gap: 12, padding: 14, borderRadius: 14,
    backgroundColor: theme.colors.white, borderWidth: 1, borderColor: theme.colors.border,
  },
  lockedTitle: { fontSize: 13, fontWeight: "800", color: theme.colors.text },
  lockedBody: { fontSize: 12, color: theme.colors.textMuted, marginTop: 3, lineHeight: 17 },
  lockedAddr: { fontSize: 12, color: theme.colors.text, fontWeight: "700", marginTop: 8, lineHeight: 17 },

  proofBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.5)", justifyContent: "flex-end" },
  proofSheet: { backgroundColor: theme.colors.white, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 36, gap: 12 },
  proofHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  // flex + margin: long titles (DE "Zahlung bestätigen & Nachweis hochladen") wrap instead of running under the close icon.
  proofTitle: { flex: 1, marginRight: 12, fontSize: 16, fontWeight: "800", color: theme.colors.text },
  proofSub: { fontSize: 12, color: theme.colors.textMuted, lineHeight: 17 },
  proofPickRow: { flexDirection: "row", gap: 10 },
  proofPickBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, minHeight: 44, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 10, borderWidth: 1, borderColor: theme.colors.brand, backgroundColor: theme.colors.brandLight },
  proofPickText: { flexShrink: 1, textAlign: "center", color: theme.colors.brand, fontWeight: "800", fontSize: 13 },
  proofFileRow: { flexDirection: "row", alignItems: "center", gap: 8, padding: 10, borderRadius: 10, borderWidth: 1, borderColor: theme.colors.border },
  proofFileName: { flex: 1, fontSize: 13, color: theme.colors.text, fontWeight: "600" },
  proofNote: { minHeight: 64, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 10, padding: 12, fontSize: 13, color: theme.colors.text, textAlignVertical: "top" },
  proofSubmit: { height: 48, borderRadius: 12, backgroundColor: theme.colors.brand, alignItems: "center", justifyContent: "center" },
  proofSubmitText: { color: theme.colors.white, fontWeight: "800", fontSize: 15 },

  payCard: {
    backgroundColor: theme.colors.white, borderRadius: 16,
    borderWidth: 1, borderColor: theme.colors.border, padding: 16,
  },
  payBody:   { fontSize: 13, color: theme.colors.textMuted, lineHeight: 19 },
  payStrong: { color: theme.colors.text, fontWeight: "800" },
  bankBox: {
    flexDirection: "row", alignItems: "center", gap: 10,
    marginTop: 12, padding: 12, borderRadius: 12,
    backgroundColor: theme.colors.bgAlt,
  },
  bankText: { fontSize: 12, color: theme.colors.textMuted, fontWeight: "600" },
  bankEmail: { marginTop: 2, fontSize: 12, color: theme.colors.text, fontWeight: "700" },
  shareBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
    marginTop: 12, height: 42, borderRadius: 10,
    borderWidth: 1, borderColor: theme.colors.brand, backgroundColor: theme.colors.brandLight,
  },
  shareText: { color: theme.colors.brand, fontWeight: "800", fontSize: 12 },

  pdfRow: { flexDirection: "row", gap: 10, marginTop: 12 },
  pdfBtn: {
    flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
    height: 44, borderRadius: 10,
    borderWidth: 1, borderColor: theme.colors.brand, backgroundColor: theme.colors.brandLight,
  },
  pdfBtnText: { color: theme.colors.brand, fontWeight: "800", fontSize: 13 },

  // Shipping & delivery selection
  shipCard: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderRadius: 14, backgroundColor: theme.colors.white, borderWidth: 1, borderColor: theme.colors.border },
  shipCardActive: { borderColor: theme.colors.brand, backgroundColor: theme.colors.brandLight },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: theme.colors.border, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.white },
  radioActive: { borderColor: theme.colors.brand },
  radioInner: { width: 9, height: 9, borderRadius: 5, backgroundColor: theme.colors.brand },
  checkbox: { width: 20, height: 20, borderRadius: 5, borderWidth: 2, borderColor: theme.colors.border, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.white },
  checkboxActive: { borderColor: theme.colors.brand, backgroundColor: theme.colors.brand },
  shipTitle: { fontSize: 13, fontWeight: "800", color: theme.colors.text },
  shipSub: { fontSize: 11, color: theme.colors.textLight, marginTop: 2, fontWeight: "600", lineHeight: 15 },
  shipPrice: { fontSize: 13, fontWeight: "800", color: theme.colors.brand },
  addrCard: { padding: 14, borderRadius: 14, backgroundColor: theme.colors.bgAlt, borderWidth: 1, borderColor: theme.colors.border },
  distanceLine: { marginTop: 10, fontSize: 12, color: theme.colors.textMuted, fontWeight: "600", lineHeight: 17 },
  distanceVal: { fontWeight: "800", color: theme.colors.text },
  confirmOrderBtn: { marginTop: 14, height: 48, borderRadius: 12, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, backgroundColor: theme.colors.brand },
  confirmOrderText: { color: theme.colors.white, fontWeight: "800", fontSize: 15 },

  footer: { paddingHorizontal: 16, marginTop: 22, flexDirection: "row", gap: 10 },
  footerOutline: {
    flex: 1, height: 48, borderRadius: 12,
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
    borderWidth: 1, borderColor: theme.colors.brand,
  },
  footerOutlineText: { color: theme.colors.brand, fontWeight: "800", fontSize: 13 },
});
