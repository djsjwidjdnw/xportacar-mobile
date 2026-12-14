// Market spec and drivetrain in the buyer's language. Generated from the
// inspector app's market spec list (lib/vehicleData.ts MARKET_SPECS + its market.*
// translations): the inspector stores the canonical English value, so the
// buyer's car page showed "GCC Specs (Gulf)" / "AWD" in every language.
// Values not recognised (an inspector's own wording) are shown as stored.
// Same table in the web (src/lib/spec-labels.ts) and the buyer app
// (src/lib/specLabels.ts).

type L = "en" | "de" | "fr" | "ar";

const MARKET_SPEC: Record<string, Record<L, string>> = {
  "GCC Specs": {
    "en": "GCC Specs (Gulf)",
    "de": "GCC-Version (Golf)",
    "fr": "Spéc. GCC (Golfe)",
    "ar": "مواصفات خليجية (GCC)"
  },
  "European Specs": {
    "en": "European Specs",
    "de": "Europäische Version",
    "fr": "Spéc. européenne",
    "ar": "مواصفات أوروبية"
  },
  "American Specs": {
    "en": "American Specs (USA)",
    "de": "US-Version (USA)",
    "fr": "Spéc. américaine (USA)",
    "ar": "مواصفات أمريكية (USA)"
  },
  "Canadian Specs": {
    "en": "Canadian Specs",
    "de": "Kanadische Version",
    "fr": "Spéc. canadienne",
    "ar": "مواصفات كندية"
  },
  "Japanese Specs": {
    "en": "Japanese Specs (JDM)",
    "de": "Japanische Version (JDM)",
    "fr": "Spéc. japonaise (JDM)",
    "ar": "مواصفات يابانية (JDM)"
  },
  "Korean Specs": {
    "en": "Korean Specs",
    "de": "Koreanische Version",
    "fr": "Spéc. coréenne",
    "ar": "مواصفات كورية"
  },
  "Australian Specs": {
    "en": "Australian Specs",
    "de": "Australische Version",
    "fr": "Spéc. australienne",
    "ar": "مواصفات أسترالية"
  },
  "UK Specs": {
    "en": "UK Specs (RHD)",
    "de": "UK-Version (RHD)",
    "fr": "Spéc. britannique (RHD)",
    "ar": "مواصفات بريطانية (RHD)"
  },
  "Chinese Specs": {
    "en": "Chinese Specs",
    "de": "Chinesische Version",
    "fr": "Spéc. chinoise",
    "ar": "مواصفات صينية"
  },
  "Mexican Specs": {
    "en": "Mexican Specs",
    "de": "Mexikanische Version",
    "fr": "Spéc. mexicaine",
    "ar": "مواصفات مكسيكية"
  },
  "GCC Specs (Gulf)": {
    "en": "GCC Specs (Gulf)",
    "de": "GCC-Version (Golf)",
    "fr": "Spéc. GCC (Golfe)",
    "ar": "مواصفات خليجية (GCC)"
  },
  "American Specs (USA)": {
    "en": "American Specs (USA)",
    "de": "US-Version (USA)",
    "fr": "Spéc. américaine (USA)",
    "ar": "مواصفات أمريكية (USA)"
  },
  "Japanese Specs (JDM)": {
    "en": "Japanese Specs (JDM)",
    "de": "Japanische Version (JDM)",
    "fr": "Spéc. japonaise (JDM)",
    "ar": "مواصفات يابانية (JDM)"
  },
  "UK Specs (RHD)": {
    "en": "UK Specs (RHD)",
    "de": "UK-Version (RHD)",
    "fr": "Spéc. britannique (RHD)",
    "ar": "مواصفات بريطانية (RHD)"
  }
};

const DRIVETRAIN: Record<"AWD" | "4WD" | "RWD" | "FWD", Record<L, string>> = {
  "AWD": {
    "en": "All-wheel drive (AWD)",
    "de": "Allradantrieb (AWD)",
    "fr": "Transmission intégrale (AWD)",
    "ar": "دفع كلي (AWD)"
  },
  "4WD": {
    "en": "Four-wheel drive (4WD)",
    "de": "Allrad (4WD)",
    "fr": "4 roues motrices (4WD)",
    "ar": "دفع رباعي (4WD)"
  },
  "RWD": {
    "en": "Rear-wheel drive (RWD)",
    "de": "Hinterradantrieb (RWD)",
    "fr": "Propulsion (RWD)",
    "ar": "دفع خلفي (RWD)"
  },
  "FWD": {
    "en": "Front-wheel drive (FWD)",
    "de": "Frontantrieb (FWD)",
    "fr": "Traction avant (FWD)",
    "ar": "دفع أمامي (FWD)"
  }
};

function lang(locale: string | null | undefined): L {
  const l = (locale ?? "").slice(0, 2);
  return (l === "de" || l === "fr" || l === "ar" ? l : "en") as L;
}

export function marketSpecLabel(value: string | null | undefined, locale: string | null | undefined): string {
  const v = (value ?? "").trim();
  if (!v) return "";
  const hit = MARKET_SPEC[v] ?? Object.entries(MARKET_SPEC).find(([k]) => k.toLowerCase() === v.toLowerCase())?.[1];
  return hit ? hit[lang(locale)] : v;
}

/** "AWD", "All-Wheel Drive", "AWD/All-Wheel Drive", "4x4", "Rear-wheel drive", ... */
export function drivetrainLabel(value: string | null | undefined, locale: string | null | undefined): string {
  const v = (value ?? "").trim();
  if (!v) return "";
  const u = v.toUpperCase().replace(/[\s_-]+/g, " ");
  const key =
    /\bAWD\b|ALL WHEEL/.test(u) ? "AWD" :
    /\b4WD\b|\b4X4\b|FOUR WHEEL|4 WHEEL/.test(u) ? "4WD" :
    /\bRWD\b|REAR WHEEL/.test(u) ? "RWD" :
    /\bFWD\b|FRONT WHEEL/.test(u) ? "FWD" : null;
  return key ? DRIVETRAIN[key][lang(locale)] : v;
}
