// "Purchases" tab for the fixed-price marketplace (app_settings.bidding_enabled
// off; MyBidsScreen takes this tab back when bidding is on). Lists the vehicles
// the buyer bought through buy_now(), with the invoice state, and opens the
// order screen (AuctionWon) on tap.

import { useCallback, useEffect, useRef, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";

import { Spinner } from "../components/Spinner";
import { EmptyState } from "../components/EmptyState";
import { supabase } from "../lib/supabase";
import { useAuth } from "../lib/auth";
import { useTranslation } from "../lib/i18n";
import { useCurrency } from "../lib/currency";
import { theme, pickThumbnailPhoto, thumb } from "../lib/theme";
import { useScrollTapGuard } from "../lib/scrollTapGuard";

interface PurchaseRow {
  id: string;
  end_time: string;
  current_bid_eur: number | null;
  buy_now_price_eur: number | null;
  vehicle: {
    id: string; year: number; make: string; model: string;
    vehicle_photos?: { url: string; sort_order: number; caption?: string | null; category?: string | null }[];
  } | null;
}

export function PurchasesScreen({ navigation }: { navigation: { navigate: (s: string, p?: object) => void } }) {
  const { user } = useAuth();
  const { t } = useTranslation();
  const { format } = useCurrency();
  const [rows, setRows] = useState<PurchaseRow[]>([]);
  const [invoiceStatus, setInvoiceStatus] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  // The last refresh failed (offline): the list is the last one loaded.
  const [loadFailed, setLoadFailed] = useState(false);
  // Taps ignored after a scroll settles (O-1): see lib/scrollTapGuard.
  const listRef = useRef<FlatList<PurchaseRow>>(null);
  const tapGuard = useScrollTapGuard(listRef);

  const load = useCallback(async () => {
    if (!user) { setRows([]); return; }
    const [{ data, error }, { data: inv, error: invErr }] = await Promise.all([
      supabase
        .from("auctions")
        .select("id, end_time, current_bid_eur, buy_now_price_eur, vehicle:vehicles!vehicle_id ( id, year, make, model, vehicle_photos ( url, sort_order, caption, category ) )")
        .eq("winner_id", user.id)
        .eq("status", "sold")
        .order("end_time", { ascending: false }),
      supabase.from("invoices").select("auction_id, status").eq("buyer_id", user.id),
    ]);
    // A refresh that fails (offline) keeps the list on screen, with a note: it
    // used to empty it and say "No purchases yet".
    setLoadFailed(!!(error || invErr));
    if (!error) setRows((data as unknown as PurchaseRow[]) ?? []);
    if (!invErr) setInvoiceStatus(Object.fromEntries(((inv as { auction_id: string; status: string }[] | null) ?? []).map((r) => [r.auction_id, r.status])));
  }, [user]);

  useEffect(() => { load().finally(() => setLoading(false)); }, [load]);

  if (!user) {
    return <EmptyState icon="lock-closed-outline" title={t("purchases.signInTitle")} body={t("purchases.signInBody")} />;
  }
  if (loading) return <Spinner label={t("purchases.loading")} />;

  return (
    <FlatList
      ref={listRef}
      {...tapGuard}
      data={rows}
      keyExtractor={(r) => r.id}
      style={{ backgroundColor: theme.colors.bg }}
      contentContainerStyle={{ padding: 16, paddingBottom: 32 }}
      ListHeaderComponent={
        <View>
          <Text style={styles.heading}>{t("purchases.title")}</Text>
          {loadFailed && rows.length > 0 && (
            <View style={styles.errorBanner}>
              <Ionicons name="cloud-offline-outline" size={16} color={theme.colors.warning} />
              <Text style={styles.errorBannerText}>{t("marketplace.refreshError")}</Text>
            </View>
          )}
        </View>
      }
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }}
          tintColor={theme.colors.brand}
          colors={[theme.colors.brand]}
        />
      }
      ListEmptyComponent={loadFailed
        ? <EmptyState icon="cloud-offline-outline" title={t("marketplace.loadErrorTitle")} body={t("marketplace.loadErrorBody")} />
        : <EmptyState icon="receipt-outline" title={t("purchases.emptyTitle")} body={t("purchases.emptyBody")} />}
      renderItem={({ item }) => {
        const v = item.vehicle;
        const photo = pickThumbnailPhoto(v?.vehicle_photos)?.url ?? null;
        const paid = invoiceStatus[item.id] === "paid";
        return (
          <Pressable
            onPress={() => navigation.navigate("AuctionWon", { id: item.id })}
            style={({ pressed }) => [styles.row, pressed && { opacity: 0.95 }]}
            accessibilityRole="button"
            accessibilityLabel={`${v ? `${v.year} ${v.make} ${v.model}` : ""} · ${t("purchases.viewOrder")}`}
          >
            <Image
              source={photo ? { uri: thumb(photo, 300) } : require("../../assets/icon.png")}
              style={styles.thumb}
              contentFit="cover"
            />
            <View style={{ flex: 1 }}>
              <Text style={styles.title} numberOfLines={2}>{v ? `${v.year} ${v.make} ${v.model}` : "—"}</Text>
              <Text style={styles.sub}>{t("purchases.boughtFor", { price: format(item.current_bid_eur ?? item.buy_now_price_eur ?? 0) })}</Text>
              <View style={[styles.pill, { backgroundColor: paid ? theme.colors.successBg : theme.colors.warningBg }]}>
                <Text style={[styles.pillText, { color: paid ? theme.colors.success : theme.colors.warning }]} numberOfLines={1}>
                  {paid ? t("purchases.paid") : t("purchases.awaitingPayment")}
                </Text>
              </View>
            </View>
            {/* The whole card opens the order; a label here squeezed the title and
                broke the status badge mid-word in German ("ZAHLUN / G AUSST / EHEND"). */}
            <Ionicons name="chevron-forward" size={20} color={theme.colors.brand} />
          </Pressable>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  heading: { fontSize: 22, fontWeight: "800", color: theme.colors.text, marginBottom: 12 },
  errorBanner: {
    flexDirection: "row", alignItems: "center", gap: 8,
    borderRadius: 10, borderWidth: 1, borderColor: "#FEDF89", backgroundColor: "#FFFAEB",
    paddingHorizontal: 12, paddingVertical: 10, marginBottom: 10,
  },
  errorBannerText: { flex: 1, fontSize: 12, fontWeight: "600", color: "#93370D", lineHeight: 17 },
  row: {
    flexDirection: "row", alignItems: "center", gap: 12,
    backgroundColor: theme.colors.white, borderRadius: 14, padding: 12, marginBottom: 10,
    borderWidth: 1, borderColor: theme.colors.border,
  },
  thumb: { width: 72, height: 54, borderRadius: 8, backgroundColor: theme.colors.bgAlt },
  title: { fontSize: 14, fontWeight: "800", color: theme.colors.text },
  sub: { fontSize: 12, color: theme.colors.textLight, marginTop: 2, fontWeight: "600" },
  pill: { alignSelf: "flex-start", marginTop: 6, paddingHorizontal: 8, paddingVertical: 2, borderRadius: theme.radius.full },
  pillText: { fontSize: 10, fontWeight: "800", textTransform: "uppercase", letterSpacing: 0.3 },
});
