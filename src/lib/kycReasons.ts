// KYC rejection reasons (same list and text as the web's src/lib/kyc-reasons.ts).
// The admin picks one of these canonical English
// reasons (or types their own) in KycReviewActions; the English text is what is
// stored on the profile. Buyers read a canonical reason in their language — in
// the rejection e-mail, on the profile and on the pending-verification page.
// A typed reason is shown as written.

export const KYC_REASONS = [
  "Document is unclear or unreadable",
  "Document appears expired",
  "Name on document does not match account",
  "Trade licence required for business account",
  "Document type not accepted",
] as const;

const TRANSLATED: Record<"de" | "fr" | "ar", readonly string[]> = {
  de: [
    "Das Dokument ist unscharf oder nicht lesbar",
    "Das Dokument scheint abgelaufen zu sein",
    "Der Name auf dem Dokument stimmt nicht mit dem Konto überein",
    "Für ein Geschäftskonto ist ein Gewerbeschein erforderlich",
    "Dieser Dokumenttyp wird nicht akzeptiert",
  ],
  fr: [
    "Le document est flou ou illisible",
    "Le document semble expiré",
    "Le nom sur le document ne correspond pas au compte",
    "Une licence commerciale est requise pour un compte professionnel",
    "Ce type de document n'est pas accepté",
  ],
  ar: [
    "المستند غير واضح أو غير مقروء",
    "يبدو أن المستند منتهي الصلاحية",
    "الاسم على المستند لا يطابق الحساب",
    "الرخصة التجارية مطلوبة لحساب الأعمال",
    "نوع المستند غير مقبول",
  ],
};

/** The buyer-facing text of a stored reason: canonical ones translated, typed ones as written. */
export function kycReasonText(reason: string | null | undefined, locale: string | null | undefined): string {
  const r = (reason ?? "").trim();
  const i = (KYC_REASONS as readonly string[]).indexOf(r);
  if (i < 0 || !locale || !(locale in TRANSLATED)) return r;
  return TRANSLATED[locale as keyof typeof TRANSLATED][i] ?? r;
}
