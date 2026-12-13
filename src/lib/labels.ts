// Display labels for values stored in canonical English: fuel, transmission,
// body type, damage severity and the damage panel names the Inspector app
// writes. The stored value stays English; only what the buyer reads is
// translated, with the raw value as the fallback for anything unknown.

type T = (key: string, values?: Record<string, string | number>) => string;

function lookup(t: T, key: string, fallback: string): string {
  const s = t(key);
  return s === key ? fallback : s;
}

export function enumLabel(
  t: T,
  group: "fuel" | "transmission" | "body" | "severity",
  value: string | null | undefined,
): string {
  if (!value) return "—";
  return lookup(t, `enum.${group}.${value}`, value);
}

// Inspector app panel names (InspectionWizardScreen PANEL_SECTIONS) → labels.
const DAMAGE_PANEL_KEY: Record<string, string> = {
  "front bumper": "vehicle.panelFrontBumper",
  hood: "vehicle.panelHood",
  windshield: "vehicle.panelWindshield",
  "left front door": "vehicle.panelFrontLeftDoor",
  "left rear door": "vehicle.panelRearLeftDoor",
  "left fender": "vehicle.panelFrontLeftFender",
  "right front door": "vehicle.panelFrontRightDoor",
  "right rear door": "vehicle.panelRearRightDoor",
  "right fender": "vehicle.panelFrontRightFender",
  "rear bumper": "vehicle.panelRearBumper",
  "trunk lid": "vehicle.panelTrunk",
  roof: "vehicle.panelRoof",
};

export function damagePanelLabel(t: T, location: string | null | undefined): string {
  if (!location) return "—";
  const key = DAMAGE_PANEL_KEY[location.trim().toLowerCase()];
  return key ? lookup(t, key, location) : location;
}

/**
 * The Inspector app stores "<severity> damage on <panel>" when the inspector
 * typed no description. It only repeats the panel and severity shown right
 * next to it — in English — so it isn't shown. Typed descriptions are.
 */
export function isAutoDamageDescription(d: {
  description?: string | null;
  severity?: string | null;
  location?: string | null;
}): boolean {
  const desc = (d.description ?? "").trim().toLowerCase();
  if (!desc) return true;
  return desc === `${(d.severity ?? "").trim().toLowerCase()} damage on ${(d.location ?? "").trim().toLowerCase()}`;
}
