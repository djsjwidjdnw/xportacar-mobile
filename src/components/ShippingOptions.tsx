import { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { theme } from "../lib/theme";
import { useCurrency } from "../lib/currency";
import { useTranslation } from "../lib/i18n";
import { CustomsDisclaimer } from "./CustomsDisclaimer";
import { countryLabel } from "./AddressAutocomplete";
import {
  getShippingRates, portRoutes, getShippingPriceEur, describeShipping,
  describeMethod, getMethodPriceEur, tuvPriceEur, PORT_FLAT_EUR, DOOR_PER_KM_EUR, TUV_EUR,
  FALLBACK_RATES, type ShippingChoice, type ShippingRate, portLabel } from "../lib/shipping";

// Re-export so other screens keep importing from here.
export { getShippingPriceEur, describeShipping, describeMethod, getMethodPriceEur, tuvPriceEur };
export type { ShippingChoice, ShippingRate };

export const PORT_COUNTRY: Record<string, string> = {
  Hamburg: "DE", Rotterdam: "NL", Bremerhaven: "DE",
  Antwerp: "BE", Genoa: "IT", Barcelona: "ES",
};

export function ShippingOptions({
  value, onChange, rates: ratesProp,
}: {
  value: ShippingChoice;
  onChange: (next: ShippingChoice) => void;
  rates?: ShippingRate[];
}) {
  const { format, formatExact } = useCurrency();
  const { t } = useTranslation();
  const [fetched, setFetched] = useState<ShippingRate[]>(FALLBACK_RATES);
  const rates = ratesProp ?? fetched;

  useEffect(() => {
    if (ratesProp) return;
    let on = true;
    getShippingRates().then((r) => { if (on) setFetched(r); });
    return () => { on = false; };
  }, [ratesProp]);

  const roro = useMemo(() => portRoutes(rates), [rates]);

  const setMethod = (method: ShippingChoice["method"]) => onChange({ ...value, method });

  return (
    <View style={{ gap: 12 }}>
      <Text style={styles.sectionEyebrow}>{t("shipping.deliveryMethod")}</Text>
      <View style={styles.groupCard}>
        <View style={styles.groupHeader}>
          <Ionicons name="boat-outline" size={14} color={theme.colors.brand} />
          <Text style={styles.groupTitle}>{t("shipping.nearestPort")}</Text>
        </View>
        {roro.map((p, idx) => {
          const active = value.method.kind === "port" && value.method.port === p.destination_port;
          const code = PORT_COUNTRY[p.destination_port ?? ""];
          const country = code ? countryLabel(code, t) : "";
          return (
            <Pressable
              key={p.route_key}
              onPress={() => setMethod({ kind: "port", port: p.destination_port! })}
              style={({ pressed }) => [styles.subRow, idx === roro.length - 1 && { borderBottomWidth: 0 }, pressed && { opacity: 0.95 }]}
            >
              <View style={[styles.radio, active && styles.radioActive]}>{active && <View style={styles.radioInner} />}</View>
              <View style={styles.subText}>
                <Text style={styles.subTitle} numberOfLines={1}>{portLabel(p.destination_port ?? "", t)}{country ? `, ${country}` : ""}</Text>
                <Text style={styles.subMeta}>{t("shipping.transitDays", { min: p.transit_days_min ?? "", max: p.transit_days_max ?? "" })}</Text>
              </View>
              <Text style={styles.subPrice} numberOfLines={1}>{format(PORT_FLAT_EUR)}</Text>
            </Pressable>
          );
        })}
      </View>

      <Row
        active={value.method.kind === "door"}
        onPress={() => setMethod({ kind: "door" })}
        icon="home-outline"
        title={t("shipping.doorToDoor")}
        subtitle={t("shipping.doorToDoorSubtitle")}
        priceLabel={t("shipping.from")}
        priceValue={t("shipping.doorPriceValue", { base: format(PORT_FLAT_EUR), perKm: formatExact(DOOR_PER_KM_EUR) })}
        stackPrice
      />

      <Text style={styles.sectionEyebrow}>{t("shipping.addOnService")}</Text>
      {/* TÜV is an additive checkbox — combinable with ANY delivery method. */}
      <Pressable
        onPress={() => onChange({ ...value, tuv: !value.tuv })}
        style={({ pressed }) => [styles.row, value.tuv && styles.rowActive, pressed && { opacity: 0.95 }]}
      >
        <View style={styles.leftBlock}>
          <View style={[styles.checkbox, value.tuv && styles.checkboxActive]}>
            {value.tuv && <Ionicons name="checkmark" size={13} color={theme.colors.white} />}
          </View>
          <View style={[styles.iconWrap, value.tuv && styles.iconWrapActive]}>
            <Ionicons name="document-text-outline" size={16} color={value.tuv ? theme.colors.white : theme.colors.brand} />
          </View>
        </View>
        {/* Price under the text (full-width title and subtitle), as for door-to-door. */}
        <View style={styles.textBlock}>
          <Text style={styles.title} numberOfLines={2}>{t("shipping.germanRegistration")}</Text>
          <Text style={styles.subtitle} numberOfLines={3}>{t("shipping.germanRegistrationSubtitle")}</Text>
          <Text style={styles.stackedPrice} numberOfLines={1}>
            <Text style={styles.priceCaption}>{t("shipping.add")} </Text>{format(TUV_EUR)}
          </Text>
        </View>
      </Pressable>

      <CustomsDisclaimer />
    </View>
  );
}

// stackPrice: the price goes under the text instead of a right-hand column,
// for a price too wide to sit beside the title (door-to-door: "From €4,500 +
// €3.50/km" squeezed the German title into "Haus-zu-Haus-Lieferu/ng").
function Row({
  active, onPress, icon, title, subtitle, priceLabel, priceValue, stackPrice = false,
}: {
  active: boolean;
  onPress: () => void;
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  subtitle: string;
  priceLabel: string;
  priceValue?: string;
  stackPrice?: boolean;
}) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.row, active && styles.rowActive, pressed && { opacity: 0.95 }]}>
      <View style={styles.leftBlock}>
        <View style={[styles.radio, active && styles.radioActive]}>{active && <View style={styles.radioInner} />}</View>
        <View style={[styles.iconWrap, active && styles.iconWrapActive]}>
          <Ionicons name={icon} size={16} color={active ? theme.colors.white : theme.colors.brand} />
        </View>
      </View>
      <View style={styles.textBlock}>
        <Text style={styles.title} numberOfLines={2}>{title}</Text>
        <Text style={styles.subtitle} numberOfLines={stackPrice ? 3 : 2}>{subtitle}</Text>
        {stackPrice && priceValue ? (
          <Text style={styles.stackedPrice} numberOfLines={1}>
            <Text style={styles.priceCaption}>{priceLabel} </Text>{priceValue}
          </Text>
        ) : null}
      </View>
      {stackPrice && priceValue ? null : (
        <View style={styles.priceBlock}>
          {priceValue ? (
            <>
              <Text style={styles.priceCaption} numberOfLines={1}>{priceLabel}</Text>
              <Text style={styles.priceValue} numberOfLines={1}>{priceValue}</Text>
            </>
          ) : (
            <Text style={styles.priceValue} numberOfLines={1}>{priceLabel}</Text>
          )}
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 10, padding: 14, borderRadius: 14, backgroundColor: theme.colors.white, borderWidth: 1, borderColor: theme.colors.border },
  rowActive: { borderColor: theme.colors.brand, backgroundColor: theme.colors.brandLight },
  leftBlock: { flexDirection: "row", alignItems: "center", gap: 10 },
  textBlock: { flex: 1, minWidth: 0 },
  priceBlock: { alignItems: "flex-end", minWidth: 70, marginLeft: 4 },
  radio: { width: 18, height: 18, borderRadius: 9, borderWidth: 2, borderColor: theme.colors.border, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.white },
  radioActive: { borderColor: theme.colors.brand },
  checkbox: { width: 20, height: 20, borderRadius: 5, borderWidth: 2, borderColor: theme.colors.border, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.white },
  checkboxActive: { borderColor: theme.colors.brand, backgroundColor: theme.colors.brand },
  sectionEyebrow: { fontSize: 11, fontWeight: "800", color: theme.colors.textLight, textTransform: "uppercase", letterSpacing: 0.5, marginTop: 2 },
  radioInner: { width: 8, height: 8, borderRadius: 4, backgroundColor: theme.colors.brand },
  iconWrap: { width: 32, height: 32, borderRadius: 16, backgroundColor: theme.colors.brandLight, alignItems: "center", justifyContent: "center" },
  iconWrapActive: { backgroundColor: theme.colors.brand },
  title: { fontSize: 13, fontWeight: "800", color: theme.colors.text },
  subtitle: { fontSize: 11, color: theme.colors.textLight, marginTop: 2, fontWeight: "600", lineHeight: 15 },
  priceCaption: { fontSize: 9, color: theme.colors.textLight, fontWeight: "800", textTransform: "uppercase", letterSpacing: 0.5 },
  priceValue: { fontSize: 13, fontWeight: "800", color: theme.colors.brand, marginTop: 2 },
  stackedPrice: { fontSize: 13, fontWeight: "800", color: theme.colors.brand, marginTop: 6 },
  groupCard: { borderRadius: 14, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.white, paddingHorizontal: 14, paddingTop: 8 },
  groupHeader: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 8 },
  groupTitle: { fontSize: 12, fontWeight: "800", color: theme.colors.text, textTransform: "uppercase", letterSpacing: 0.5 },
  subRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: theme.colors.border },
  subText: { flex: 1, minWidth: 0 },
  subTitle: { fontSize: 13, fontWeight: "700", color: theme.colors.text },
  subMeta: { fontSize: 11, color: theme.colors.textLight, marginTop: 1, fontWeight: "600" },
  subPrice: { fontSize: 13, fontWeight: "800", color: theme.colors.text, minWidth: 60, textAlign: "right" },
});
