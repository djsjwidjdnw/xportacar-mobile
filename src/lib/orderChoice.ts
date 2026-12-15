// The shipping choice of an order that is not confirmed yet, per listing: the
// vehicle page's choice when buying, then the order screen's own changes. The
// order screen starts from it when it is opened again from Purchases, Profile
// or a notification: before, only the way in from the vehicle page carried the
// choice, and reopening fell back to Hamburg without TÜV. A confirmed order
// always shows what the database holds instead.
//
// Kept in memory and in SecureStore (already in every installed binary), so it
// also survives a restart. SecureStore values should stay under 2 KB: compact
// entries, the newest MAX orders (about 70 bytes each). Loading starts when this
// module is first imported, at app start.

import * as SecureStore from "expo-secure-store";

import type { ShippingChoice } from "../components/ShippingOptions";

const KEY = "xpc_order_choices";
const MAX = 8;
/** [kind ("p" port | "d" door), port, TÜV (1|0), saved at (ms)] */
type Entry = [string, string, number, number];

let memory: Record<string, Entry> = {};
let loading: Promise<void> | null = null;

function toChoice(e: Entry | undefined): ShippingChoice | null {
  if (!Array.isArray(e) || e.length < 4) return null;
  const [kind, port, tuv] = e;
  if (kind === "d") return { method: { kind: "door" }, tuv: tuv === 1 };
  if (kind === "p" && typeof port === "string" && port.trim()) return { method: { kind: "port", port }, tuv: tuv === 1 };
  return null;
}

/** Read the remembered choices from SecureStore (once; later calls wait for the same read). */
export function loadOrderChoices(): Promise<void> {
  if (!loading) {
    loading = (async () => {
      try {
        const raw = await SecureStore.getItemAsync(KEY);
        const saved = raw ? (JSON.parse(raw) as Record<string, Entry>) : {};
        // Anything remembered since the app started wins over the stored copy.
        memory = { ...saved, ...memory };
      } catch {
        /* nothing remembered */
      }
    })();
  }
  return loading;
}

/** The choice remembered for this listing (auction id), if any. */
export function orderChoice(auctionId: string): ShippingChoice | null {
  return toChoice(memory[auctionId]);
}

/** Remember the choice for this listing; keeps the newest MAX. */
export function rememberOrderChoice(auctionId: string, c: ShippingChoice): void {
  if (!auctionId || !c?.method) return;
  const entry: Entry = c.method.kind === "door"
    ? ["d", "", c.tuv ? 1 : 0, Date.now()]
    : ["p", String(c.method.port ?? "").slice(0, 40), c.tuv ? 1 : 0, Date.now()];
  if (!toChoice(entry)) return;
  const prev = memory[auctionId];
  if (prev && prev[0] === entry[0] && prev[1] === entry[1] && prev[2] === entry[2]) return;
  memory[auctionId] = entry;
  memory = Object.fromEntries(Object.entries(memory).sort((a, b) => b[1][3] - a[1][3]).slice(0, MAX));
  void SecureStore.setItemAsync(KEY, JSON.stringify(memory)).catch(() => {});
}

void loadOrderChoices();
