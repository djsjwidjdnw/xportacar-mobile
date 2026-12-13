import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert, Animated, Easing, Modal, Pressable, ScrollView,
  StyleSheet, Switch, Text, TextInput, View,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";

import { Button } from "../components/Button";
import { Spinner } from "../components/Spinner";
import { CurrencyPills } from "../components/CurrencyPills";
import { supabase } from "../lib/supabase";
import { isMissingRow, useLeaveMissingListing } from "../lib/listingNotice";
import { theme, formatRemaining, formatEur } from "../lib/theme";
import { useAuth } from "../lib/auth";
import { useTranslation } from "../lib/i18n";
import { useBiddingFlag } from "../lib/settings";
import { useCurrency } from "../lib/currency";
import type { AuctionRow, BidRow, VehicleRow } from "../lib/types";
import { VEHICLE_PUBLIC_COLUMNS } from "../lib/types";

interface AuctionFull extends AuctionRow {
  vehicle: VehicleRow;
}

function bidIncrement(curr: number): number {
  if (curr < 5_000)   return 100;
  if (curr < 25_000)  return 250;
  if (curr < 75_000)  return 500;
  if (curr < 250_000) return 1_000;
  return 2_500;
}

function initials(id: string): string {
  return id.replace(/[^a-z0-9]/gi, "").slice(0, 2).toUpperCase();
}

export function AuctionScreen({
  route, navigation,
}: {
  route: { params: { id: string; buyNow?: boolean } };
  navigation: { navigate: (s: string, p?: object) => void };
}) {
  const { id, buyNow: autoBuyNow } = route.params;
  const { user } = useAuth();
  const { t } = useTranslation();
  const { format } = useCurrency();
  const [auction, setAuction] = useState<AuctionFull | null>(null);
  const [bids, setBids] = useState<BidRow[]>([]);
  const [loading, setLoading] = useState(true);
  // Deleted car/listing: go back to the marketplace with "no longer available".
  const [missing, setMissing] = useState(false);
  useLeaveMissingListing(missing);
  // Bid amounts are held as STRINGS so the field can be cleared while typing
  // (a numeric value snaps an empty field back to "0" — the "can't delete the
  // zero" bug). Coerce to a number on use/submit.
  const [amountStr, setAmountStr] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [buyOpen, setBuyOpen] = useState(false);
  const [_tick, setTick] = useState(0);
  const didInitBid = useRef(false);
  const didAutoBuy = useRef(false);

  // Proxy / "up to" bidding state. proxyMax stays in EUR (the schema column
  // is proxy_max_eur), but the UI shows it through the currency formatter.
  const [proxyOn, setProxyOn] = useState(false);
  const [proxyMaxStr, setProxyMaxStr] = useState("");

  // Buyer KYC status — bidding / buy-now is gated server-side (RLS + RPC) on
  // kyc_status === "verified". Pre-check here for clear messaging; the server
  // still enforces it (see the KYC error handling in placeBid/buyNow).
  const [kycStatus, setKycStatus] = useState<"pending" | "verified" | "rejected" | null>(null);

  const amount = Number(amountStr);
  const proxyMax = Number(proxyMaxStr);

  // Auto-open the Buy Now modal ONCE, only on a genuine deep-link entry
  // (buyNow:true from VehicleDetail.goBuyNow). Guarded by a one-shot ref so it
  // never re-opens when navigating BACK to this still-mounted screen after a
  // purchase, and depends only on the primitive auction fields (not the whole
  // `auction` object, which is replaced on every realtime refresh) so a refresh
  // can't re-pop it. The Buy Now button's onPress remains the explicit trigger.
  useEffect(() => {
    if (autoBuyNow && !didAutoBuy.current && auction?.buy_now_price_eur && auction?.status === "active") {
      didAutoBuy.current = true;
      setBuyOpen(true);
    }
  }, [autoBuyNow, auction?.buy_now_price_eur, auction?.status]);

  useEffect(() => {
    const i = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(i);
  }, []);

  const refresh = useCallback(async () => {
    const [{ data: aRow, error: aErr }, { data: bidRows }] = await Promise.all([
      supabase.from("auctions").select(`*, vehicle:vehicles!vehicle_id(${VEHICLE_PUBLIC_COLUMNS})`).eq("id", id).single(),
      supabase.from("bids").select("*").eq("auction_id", id).order("created_at", { ascending: false }),
    ]);
    setAuction((aRow as AuctionFull) ?? null);
    if (!aRow && isMissingRow(aErr)) setMissing(true);
    setBids((bidRows as BidRow[]) ?? []);
  }, [id]);

  useEffect(() => {
    refresh().finally(() => setLoading(false));
    const ch = supabase
      .channel(`auction-${id}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "bids", filter: `auction_id=eq.${id}` },
        (payload) => {
          const newBid = payload.new as BidRow;
          if (user && newBid.bidder_id !== user.id && bids[0]?.bidder_id === user.id) {
            Alert.alert(t("auction.outbid"), t("auction.outbidBody", { price: formatEur(newBid.amount_eur) }));
          }
          refresh();
        },
      )
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "auctions", filter: `id=eq.${id}` }, () => refresh())
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [id, refresh, bids, user, t]);

  // Load the signed-in buyer's KYC status (drives the verify-to-bid gate).
  useEffect(() => {
    if (!user) { setKycStatus(null); return; }
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from("profiles").select("kyc_status").eq("id", user.id).maybeSingle();
      if (!cancelled) {
        setKycStatus((data?.kyc_status as "pending" | "verified" | "rejected" | undefined) ?? null);
      }
    })();
    return () => { cancelled = true; };
  }, [user]);

  // Fixed-price marketplace: the vehicle screen is the listing (price, days
  // left, Buy). Old links and notifications that land here are sent there,
  // but only once the flag has actually been read.
  const bidding = useBiddingFlag();
  useEffect(() => {
    if (bidding.ready && !bidding.enabled && auction?.vehicle_id) {
      navigation.navigate("VehicleDetail", { id: auction.vehicle_id });
    }
  }, [bidding.ready, bidding.enabled, auction?.vehicle_id, navigation]);

  // Show the verify-to-bid message. Wording differs for pending vs rejected.
  const alertVerifyToBid = useCallback(() => {
    Alert.alert(
      t("auction.verifyToBidTitle"),
      kycStatus === "rejected" ? t("auction.verifyToBidRejected") : t("auction.verifyToBidPending"),
    );
  }, [kycStatus, t]);

  const currentBid = auction?.current_bid_eur ?? auction?.starting_price_eur ?? 0;
  const minNext = currentBid + bidIncrement(currentBid);

  // The server rejects unverified buyers with a KYC_REQUIRED code or a policy
  // (RLS) violation. Detect either so we can show the same friendly message.
  const isKycError = (msg?: string): boolean => {
    const m = (msg ?? "").toLowerCase();
    return m.includes("kyc") || m.includes("verif") || m.includes("row-level security") || m.includes("policy");
  };

  // Pre-fill the minimum bid ONCE when the auction first loads…
  useEffect(() => {
    if (!didInitBid.current && auction && minNext > 0) {
      didInitBid.current = true;
      setAmountStr(String(minNext));
      setProxyMaxStr(String(minNext + 5_000));
    }
  }, [auction, minNext]);

  // …and keep a NON-empty value legal if a live bid raises the minimum, but
  // never clobber an empty field the user is mid-edit on.
  useEffect(() => {
    setAmountStr((s) => (s !== "" && Number(s) < minNext ? String(minNext) : s));
    setProxyMaxStr((s) => (s !== "" && Number(s) < minNext + 1_000 ? String(minNext + 5_000) : s));
  }, [minNext]);

  const ended = useMemo(() =>
    !auction || auction.status !== "active" || new Date(auction.end_time).getTime() <= Date.now(),
    [auction],
  );
  const msRemaining = auction ? new Date(auction.end_time).getTime() - Date.now() : 0;
  const urgentCountdown = msRemaining > 0 && msRemaining < 3600_000;
  const isWinning = useMemo(() => !!user && bids[0]?.bidder_id === user.id, [bids, user]);
  const userHasBid = useMemo(() => !!user && bids.some((b) => b.bidder_id === user.id), [bids, user]);

  // If the auction has ended and the current user is the winner, send them
  // to the Won screen so they see the invoice + payment instructions.
  const userIsWinner = !!user && auction && auction.winner_id === user.id;
  useEffect(() => {
    if (ended && userIsWinner && auction?.id) {
      navigation.navigate("AuctionWon", { id: auction.id });
    }
  }, [ended, userIsWinner, auction?.id, navigation]);

  const pulse = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (!urgentCountdown) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1.04, duration: 600, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 1.0,  duration: 600, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [urgentCountdown, pulse]);

  const placeBid = async () => {
    if (!user) { Alert.alert(t("auction.signInRequired"), t("auction.signInToBid")); return; }
    // KYC gate: bidding is allowed only when verified. The server enforces this
    // too — this is the friendly pre-check.
    if (kycStatus !== "verified") { alertVerifyToBid(); return; }
    if (amount < minNext) { Alert.alert(t("auction.bidTooLow"), t("auction.bidTooLowBody", { price: format(minNext) })); return; }
    if (proxyOn && proxyMax < amount) {
      Alert.alert(t("auction.proxyTooLow"), t("auction.proxyTooLowBody"));
      return;
    }
    setSubmitting(true);
    const { error } = await supabase.from("bids").insert({
      auction_id: id,
      bidder_id: user.id,
      amount_eur: amount,
      is_proxy: proxyOn,
      proxy_max_eur: proxyOn ? proxyMax : null,
    });
    setSubmitting(false);
    if (error) {
      if (__DEV__) console.warn("[bid] failed:", error.message);
      // The RLS/RPC may reject an unverified buyer even if our pre-check passed
      // (e.g. status changed). Surface the verify message for KYC errors.
      if (isKycError(error.message)) { alertVerifyToBid(); return; }
      Alert.alert(t("auction.bidFailed"), t("auction.tryAgain")); return;
    }
    if (proxyOn) {
      Alert.alert(
        t("auction.proxyPlacedTitle"),
        t("auction.proxyPlacedBody", { max: format(proxyMax) }),
      );
    }
    await refresh();
  };

  const buyNow = async () => {
    if (!user || !auction?.buy_now_price_eur) return;
    // KYC gate: Buy Now is allowed only when verified (server-enforced too).
    if (kycStatus !== "verified") { setBuyOpen(false); alertVerifyToBid(); return; }
    setSubmitting(true);
    // Atomically finalize via the buy_now() RPC: it records the bid, closes the
    // auction (which auto-creates the invoice), sets the winner and marks the
    // vehicle sold. The buyer's RLS role can't UPDATE auctions/vehicles, so a
    // plain bid insert would leave the sale unfinalized — the RPC runs as
    // SECURITY DEFINER with its own checks (winner is always the caller).
    const { error } = await supabase.rpc("buy_now", { p_auction_id: id });
    setSubmitting(false);
    setBuyOpen(false);
    if (error) {
      if (__DEV__) console.warn("[buyNow] failed:", error.message);
      if (isKycError(error.message)) { alertVerifyToBid(); return; }
      Alert.alert(t("auction.purchaseFailed"), t("auction.tryAgain")); return;
    }
    navigation.navigate("AuctionWon", { id });
  };

  if (loading) return <Spinner label={t("auction.loading")} />;
  if (!auction) return missing ? null : <View style={styles.center}><Text>{t("auction.notFound")}</Text></View>;

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg }}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 32 }} keyboardShouldPersistTaps="handled">
        {/* Status banner */}
        {userHasBid && (
          <View style={[styles.statusBanner, isWinning ? styles.statusWinning : styles.statusOutbid]}>
            <Ionicons
              name={isWinning ? "trophy" : "alert-circle"}
              size={18}
              color={isWinning ? theme.colors.success : theme.colors.error}
            />
            <Text style={[styles.statusText, { color: isWinning ? theme.colors.success : theme.colors.error }]}>
              {isWinning ? t("auction.winning") : t("auction.outbid")}
            </Text>
          </View>
        )}

        <Pressable onPress={() => navigation.navigate("VehicleDetail", { id: auction.vehicle_id })}>
          <Text style={styles.vehicleLink}>{auction.vehicle.year} {auction.vehicle.make} {auction.vehicle.model} ›</Text>
        </Pressable>

        {/* Currency switcher */}
        <View style={{ marginBottom: 12, marginTop: 4 }}>
          <CurrencyPills />
        </View>

        {/* Current bid */}
        <View style={styles.bigPriceCard}>
          <Text style={styles.priceLabel}>{t("auction.currentBid")}</Text>
          <Text style={styles.bigPrice}>{format(currentBid)}</Text>
          <Text style={styles.priceSub}>
            {t("auction.bidsBidders", { bids: auction.bid_count, bidders: auction.bidder_count })}
          </Text>
        </View>

        {/* Countdown */}
        <Animated.View style={[
          styles.countdownCard,
          urgentCountdown && { transform: [{ scale: pulse }], borderColor: theme.colors.error, backgroundColor: theme.colors.errorBg },
          { borderWidth: 2 },
        ]}>
          <Ionicons name="time-outline" size={18} color={urgentCountdown ? theme.colors.error : theme.colors.textMuted} />
          <Text style={[styles.countdownText, urgentCountdown && { color: theme.colors.error }]}>
            {ended ? t("auction.ended") : formatRemaining(auction.end_time)}
          </Text>
        </Animated.View>

        {/* Bid input + actions */}
        <View style={styles.bidPanel}>
          <Text style={styles.label}>{t("auction.yourBid")}</Text>
          <Text style={styles.minHint}>{t("auction.minBid", { price: format(minNext) })}</Text>

          {/* Verify-to-bid banner: signed in but not yet verified. */}
          {!ended && user && kycStatus !== null && kycStatus !== "verified" && (
            <View style={styles.verifyBanner}>
              <Ionicons name="shield-outline" size={16} color={theme.colors.warning} />
              <Text style={styles.verifyBannerText}>
                {kycStatus === "rejected" ? t("auction.verifyToBidRejected") : t("auction.verifyToBidPending")}
              </Text>
            </View>
          )}
          <View style={styles.stepRow}>
            <Pressable
              onPress={() => setAmountStr((s) => { const b = Number(s) || minNext; return String(Math.max(minNext, b - bidIncrement(b))); })}
              style={styles.stepBtn} disabled={ended || submitting}
            >
              <Ionicons name="remove" size={22} color={theme.colors.text} />
            </Pressable>
            <TextInput
              value={amountStr}
              onChangeText={(v) => setAmountStr(v.replace(/[^0-9]/g, ""))}
              keyboardType="numeric"
              style={styles.bidInput}
              editable={!ended && !submitting}
            />
            <Pressable
              onPress={() => setAmountStr((s) => { const b = Number(s) || minNext; return String(b + bidIncrement(b)); })}
              style={styles.stepBtn} disabled={ended || submitting}
            >
              <Ionicons name="add" size={22} color={theme.colors.text} />
            </Pressable>
          </View>

          {/* Proxy / maximum bidding ---------- */}
          {!ended && (
            <View style={styles.proxyCard}>
              <View style={styles.proxyHeader}>
                <View style={styles.proxyHeaderLeft}>
                  <Ionicons name="trending-up" size={16} color={theme.colors.brand} />
                  <Text style={styles.proxyTitle}>{t("auction.setMaxBid")}</Text>
                </View>
                <Switch
                  value={proxyOn}
                  onValueChange={setProxyOn}
                  trackColor={{ false: theme.colors.border, true: theme.colors.brand }}
                  thumbColor={theme.colors.white}
                  disabled={ended || submitting}
                />
              </View>
              {proxyOn && (
                <>
                  <View style={styles.proxyInputRow}>
                    <Pressable
                      onPress={() => setProxyMaxStr((s) => String(Math.max(amount, (Number(s) || amount) - 500)))}
                      style={styles.proxyStep}
                      disabled={submitting}
                    >
                      <Ionicons name="remove" size={18} color={theme.colors.text} />
                    </Pressable>
                    <TextInput
                      value={proxyMaxStr}
                      onChangeText={(v) => setProxyMaxStr(v.replace(/[^0-9]/g, ""))}
                      keyboardType="numeric"
                      style={styles.proxyInput}
                      editable={!submitting}
                    />
                    <Pressable
                      onPress={() => setProxyMaxStr((s) => String((Number(s) || amount) + 500))}
                      style={styles.proxyStep}
                      disabled={submitting}
                    >
                      <Ionicons name="add" size={18} color={theme.colors.text} />
                    </Pressable>
                  </View>
                  <Text style={styles.proxyHint}>
                    {t("auction.proxyHint", { max: format(proxyMax) })}
                  </Text>
                </>
              )}
            </View>
          )}

          {ended ? (
            <Button label={t("auction.ended")} disabled fullWidth style={{ marginTop: 14 }} />
          ) : (
            <Pressable onPress={placeBid} disabled={submitting}>
              <LinearGradient
                colors={[theme.colors.brand, theme.colors.brandDark]}
                start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
                style={[styles.placeBidBtn, submitting && { opacity: 0.7 }]}
              >
                <Ionicons name="hammer-outline" size={16} color={theme.colors.white} />
                <Text style={styles.placeBidText}>{submitting ? t("auction.placing") : t("auction.placeBid")}</Text>
              </LinearGradient>
            </Pressable>
          )}

          {!ended && auction.buy_now_price_eur != null && (
            <Button
              label={t("auction.buyNow", { price: format(auction.buy_now_price_eur) })}
              variant="outline" onPress={() => setBuyOpen(true)} fullWidth style={{ marginTop: 8 }}
            />
          )}
        </View>

        {/* Bid history */}
        <View style={styles.historyCard}>
          <View style={styles.historyHeader}>
            <Ionicons name="time-outline" size={16} color={theme.colors.brand} />
            <Text style={styles.historyTitle}>{t("auction.history")}</Text>
          </View>
          {bids.length === 0 ? (
            <Text style={styles.muted}>{t("auction.noBids")}</Text>
          ) : (
            bids.slice(0, 30).map((b, i) => (
              <View key={b.id} style={[styles.bidRow, i === 0 && styles.bidRowTop]}>
                <View style={styles.bidLeft}>
                  <View style={[styles.avatar, b.bidder_id === user?.id && { backgroundColor: theme.colors.brand }]}>
                    <Text style={[styles.avatarText, b.bidder_id === user?.id && { color: theme.colors.white }]}>
                      {initials(b.bidder_id)}
                    </Text>
                  </View>
                  <View>
                    <Text style={styles.bidName}>
                      {b.bidder_id === user?.id ? t("auction.youLabel") : t("auction.bidderLabel", { id: b.bidder_id.slice(0, 6) })}
                      {b.is_proxy && <Text style={styles.proxyTag}>{t("auction.proxyTag")}</Text>}
                    </Text>
                    {i === 0 && <Text style={styles.topTag}>{t("auction.topBid")}</Text>}
                  </View>
                </View>
                <Text style={styles.bidAmount}>{format(b.amount_eur)}</Text>
              </View>
            ))
          )}
        </View>
      </ScrollView>

      {/* Buy Now modal */}
      <Modal visible={buyOpen} transparent animationType="fade" onRequestClose={() => setBuyOpen(false)}>
        <View style={styles.modalScrim}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>{t("auction.buyNowQ")}</Text>
            <Text style={styles.modalBody}>
              {t("auction.buyNowBody", {
                vehicle: `${auction.vehicle.year} ${auction.vehicle.make} ${auction.vehicle.model}`,
                price: format(auction.buy_now_price_eur),
              })}
            </Text>
            <View style={{ flexDirection: "row", gap: 10, marginTop: 18 }}>
              <Button label={t("auction.cancel")} variant="outline" onPress={() => setBuyOpen(false)} style={{ flex: 1 }} />
              <Button label={t("auction.buyNowConfirm")} onPress={buyNow} loading={submitting} style={{ flex: 1 }} />
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center" },

  statusBanner: { flexDirection: "row", alignItems: "center", gap: 8, padding: 12, borderRadius: 12, marginBottom: 12 },
  statusWinning: { backgroundColor: "#ecfdf3", borderWidth: 1, borderColor: "#a6f4c5" },
  statusOutbid:  { backgroundColor: theme.colors.errorBg,   borderWidth: 1, borderColor: "#fda29b" },
  statusText:    { fontSize: 13, fontWeight: "800" },

  vehicleLink: { color: theme.colors.textMuted, fontSize: 13, marginBottom: 4, fontWeight: "600" },

  bigPriceCard: {
    backgroundColor: theme.colors.white, borderRadius: 16, padding: 20,
    borderWidth: 1, borderColor: theme.colors.border,
    shadowColor: "#000", shadowOpacity: 0.05, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 2,
  },
  priceLabel: { fontSize: 11, color: theme.colors.textLight, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.5 },
  bigPrice:   { fontSize: 44, fontWeight: "800", color: theme.colors.brand, marginTop: 4 },
  priceSub:   { color: theme.colors.textLight, fontSize: 12, marginTop: 4, fontWeight: "600" },

  countdownCard: {
    backgroundColor: theme.colors.white, marginTop: 12, padding: 14, borderRadius: 12,
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
    borderColor: theme.colors.border,
  },
  countdownText: { fontSize: 16, fontWeight: "800", color: theme.colors.text },

  bidPanel: {
    backgroundColor: theme.colors.white, marginTop: 12, padding: 18, borderRadius: 16,
    borderWidth: 1, borderColor: theme.colors.border,
  },
  label:    { fontSize: 11, color: theme.colors.textLight, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.5 },
  minHint:  { fontSize: 11, color: theme.colors.textLight, marginTop: 4 },
  verifyBanner: {
    flexDirection: "row", alignItems: "center", gap: 8,
    marginTop: 12, padding: 12, borderRadius: 10,
    backgroundColor: theme.colors.warningBg, borderWidth: 1, borderColor: "#fedf89",
  },
  verifyBannerText: { flex: 1, fontSize: 12, color: theme.colors.warning, fontWeight: "700", lineHeight: 16 },
  stepRow:  { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 12 },
  stepBtn:  { width: 48, height: 48, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.bgAlt },
  bidInput: { flex: 1, height: 48, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 12, paddingHorizontal: 14, fontSize: 18, fontWeight: "800", color: theme.colors.text, backgroundColor: theme.colors.white, textAlign: "center" },

  // Proxy block
  proxyCard: {
    marginTop: 14, borderRadius: 12,
    borderWidth: 1, borderColor: theme.colors.border,
    backgroundColor: theme.colors.bgAlt, padding: 12,
  },
  proxyHeader:      { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  proxyHeaderLeft:  { flexDirection: "row", alignItems: "center", gap: 8 },
  proxyTitle:       { fontSize: 13, fontWeight: "800", color: theme.colors.text },
  proxyInputRow:    { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 10 },
  proxyStep:        { width: 36, height: 36, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.white, borderWidth: 1, borderColor: theme.colors.border },
  proxyInput:       { flex: 1, height: 36, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, paddingHorizontal: 12, fontSize: 14, fontWeight: "800", color: theme.colors.text, backgroundColor: theme.colors.white, textAlign: "center" },
  proxyHint:        { fontSize: 11, color: theme.colors.textLight, marginTop: 8, lineHeight: 16 },
  proxyHintStrong:  { color: theme.colors.text, fontWeight: "800" },

  placeBidBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
    height: 52, borderRadius: 12, marginTop: 14,
    shadowColor: theme.colors.brand, shadowOpacity: 0.3, shadowRadius: 8, shadowOffset: { width: 0, height: 4 }, elevation: 4,
  },
  placeBidText: { color: theme.colors.white, fontSize: 16, fontWeight: "800" },

  historyCard: {
    backgroundColor: theme.colors.white, marginTop: 12, borderRadius: 16,
    borderWidth: 1, borderColor: theme.colors.border, padding: 16,
  },
  historyHeader: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 12 },
  historyTitle:  { fontSize: 14, fontWeight: "800", color: theme.colors.text },

  bidRow: {
    flexDirection: "row", justifyContent: "space-between", alignItems: "center",
    paddingVertical: 10, borderTopWidth: 1, borderTopColor: theme.colors.border,
  },
  bidRowTop: { borderTopWidth: 0 },
  bidLeft:   { flexDirection: "row", alignItems: "center", gap: 10, flex: 1 },
  avatar:    { width: 34, height: 34, borderRadius: 17, backgroundColor: theme.colors.bgAlt, alignItems: "center", justifyContent: "center" },
  avatarText:{ fontSize: 11, fontWeight: "800", color: theme.colors.textMuted },
  bidName:   { fontSize: 13, fontWeight: "700", color: theme.colors.text },
  proxyTag:  { fontSize: 10, fontWeight: "700", color: theme.colors.brand },
  topTag:    { fontSize: 10, fontWeight: "800", color: theme.colors.success, textTransform: "uppercase", letterSpacing: 0.3, marginTop: 2 },
  bidAmount: { fontSize: 14, fontWeight: "800", color: theme.colors.text },
  muted:     { color: theme.colors.textLight, fontSize: 13 },

  modalScrim: { flex: 1, backgroundColor: "rgba(0,0,0,0.5)", alignItems: "center", justifyContent: "center", padding: 20 },
  modalCard:  { backgroundColor: theme.colors.white, borderRadius: 18, padding: 22, width: "100%" },
  modalTitle: { fontSize: 18, fontWeight: "800", color: theme.colors.text },
  modalBody:  { color: theme.colors.textMuted, fontSize: 14, marginTop: 8, lineHeight: 20 },
});
