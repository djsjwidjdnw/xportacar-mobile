// Shipping options shown to buyers.
//
// What a buyer PAYS is fixed by the server: finalize_my_invoice() (web migration
// 032) prices standard port shipping at €4,500 to any listed port, door-to-door
// at €4,500 + €3.50/km from Hamburg, and German registration (TÜV) at +€3,570 —
// the constants in ./distance.ts. Every price here comes from those constants;
// the admin-editable shipping_rates table only supplies the port list and
// transit days (1-hour cache, seeded fallback). There is no warehouse-pickup
// option: the server has none, so a "free pickup" choice was invoiced as
// €4,500 standard shipping.

import { supabase } from "./supabase";
import { DOOR_PER_KM_EUR, PORT_FLAT_EUR, TUV_EUR } from "./distance";

export { DOOR_PER_KM_EUR, PORT_FLAT_EUR, TUV_EUR };

export interface ShippingRate {
  id: string;
  route_key: string;
  origin_port: string | null;
  destination_port: string | null;
  method: string;
  base_price_eur: number;
  rate_pct: number | null;
  transit_days_min: number | null;
  transit_days_max: number | null;
  active: boolean;
  notes: string | null;
  sort_order: number;
}

function r(route_key: string, dest: string, dmin: number, dmax: number, sort: number): ShippingRate {
  return { id: route_key, route_key, origin_port: "Dubai (Jebel Ali)", destination_port: dest, method: "roro", base_price_eur: PORT_FLAT_EUR, rate_pct: null, transit_days_min: dmin, transit_days_max: dmax, active: true, notes: "Roll-on/Roll-off", sort_order: sort };
}

// Port list + transit days (mirrors the web migration 004 seed).
export const FALLBACK_RATES: ShippingRate[] = [
  r("roro_hamburg", "Hamburg", 28, 35, 10),
  r("roro_rotterdam", "Rotterdam", 25, 30, 11),
  r("roro_bremerhaven", "Bremerhaven", 28, 35, 12),
  r("roro_antwerp", "Antwerp", 25, 32, 13),
  r("roro_genoa", "Genoa", 20, 25, 14),
  r("roro_barcelona", "Barcelona", 22, 28, 15),
];

let cache: { at: number; rates: ShippingRate[] } | null = null;
const TTL_MS = 60 * 60 * 1000; // 1 hour

export async function getShippingRates(): Promise<ShippingRate[]> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.rates;
  try {
    const { data, error } = await supabase
      .from("shipping_rates").select("*").eq("active", true).order("sort_order", { ascending: true });
    if (error || !data || data.length === 0) throw new Error("no rates");
    cache = { at: Date.now(), rates: data as ShippingRate[] };
    return cache.rates;
  } catch {
    cache = { at: Date.now(), rates: FALLBACK_RATES };
    return FALLBACK_RATES;
  }
}

/** Active RoRo destination ports, in display order. */
export const portRoutes = (rates: ShippingRate[]) =>
  rates.filter((x) => x.method === "roro" && x.active).sort((a, b) => a.sort_order - b.sort_order);

// The delivery METHOD is one choice (port or door); German registration (TÜV)
// is an add-on combinable with either.
export type ShippingMethod =
  | { kind: "port"; port: string }
  | { kind: "door" };

export interface ShippingChoice {
  method: ShippingMethod;
  tuv: boolean;
}

/** The server's TÜV price (the editable shipping_rates row is not what's charged). */
export function tuvPriceEur(): number {
  return TUV_EUR;
}

/** Minimum price of the chosen method: door-to-door adds €3.50/km on top. */
export function getMethodPriceEur(method: ShippingMethod): number {
  switch (method.kind) {
    case "door": return PORT_FLAT_EUR;
    case "port": return PORT_FLAT_EUR;
  }
}

export function getShippingPriceEur(choice: ShippingChoice): number {
  return getMethodPriceEur(choice.method) + (choice.tuv ? TUV_EUR : 0);
}

// Localised via a passed-in t() — these are plain module functions (no hook),
// so callers in components thread their useTranslation t through.
type TFn = (key: string, values?: Record<string, string | number>) => string;

/** A port's name in the UI language ("Antwerp" → "Antwerpen"); the stored English name for any other port. */
export function portLabel(port: string, t: TFn): string {
  const key = `shipping.port_${port.trim().toLowerCase().replace(/[^a-z]+/g, "_")}`;
  const s = t(key);
  return s === key ? port : s;
}

export function describeMethod(method: ShippingMethod, t: TFn): string {
  switch (method.kind) {
    case "port": return t("shipping.nearestPortNamed", { port: portLabel(method.port, t) });
    case "door": return t("shipping.doorToDoor");
  }
}

export function describeShipping(choice: ShippingChoice, t: TFn): string {
  const base = describeMethod(choice.method, t);
  return choice.tuv ? t("shipping.withTuv", { base }) : base;
}
