// Locale for Intl dates and numbers in the app language (both used to be
// en-GB everywhere). Arabic keeps Western digits, like the web.
import type { Locale } from "./i18n";

const INTL_LOCALES: Record<Locale, string> = {
  en: "en-GB",
  de: "de-DE",
  fr: "fr-FR",
  ar: "ar-AE-u-nu-latn",
};

export function intlLocale(locale: Locale): string {
  return INTL_LOCALES[locale] ?? "en-GB";
}
