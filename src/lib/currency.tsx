// Lightweight currency conversion + display formatting.
// Hard-coded rates are loaded into the provider on first mount; if we ever
// hook up a live FX feed it lands here without touching the screens.

import { createContext, createElement, useContext, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "./i18n";
import { intlLocale } from "./intl";

export type Currency = "EUR" | "USD" | "AED" | "GBP";
export const CURRENCIES: Currency[] = ["EUR", "USD", "AED", "GBP"];

const SYMBOL: Record<Currency, string> = {
  EUR: "€",
  USD: "$",
  AED: "AED ",
  GBP: "£",
};

// Reference rates relative to 1 EUR. AED is the platform's fixed rate (1 EUR =
// 3.92 AED): the DB trigger sync_vehicle_eur_from_aed() derives the EUR listing
// price from the seller's AED price with it, so an AED 200,000 car shows as
// AED 200,000 again (3.97 showed 202,551). Same value as the web app.
// USD/GBP are display approximations.
const RATE_FROM_EUR: Record<Currency, number> = {
  EUR: 1,
  USD: 1.08,
  AED: 3.92,
  GBP: 0.86,
};

interface CurrencyValue {
  currency: Currency;
  setCurrency: (c: Currency) => void;
  format: (amountEur: number | null | undefined) => string;
  /** Same, with cents (per-km rates). */
  formatExact: (amountEur: number, decimals?: number) => string;
  convert: (amountEur: number) => number;
  symbol: string;
}

const CurrencyContext = createContext<CurrencyValue | null>(null);

// Grouping and symbol position follow the UI language, as on the web:
// en "€85,000", de "85.000 €", fr "85 000 €", ar Latin digits.
function formatAmount(amount: number, currency: Currency, locale: string, decimals = 0): string {
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency", currency, minimumFractionDigits: decimals, maximumFractionDigits: decimals,
    }).format(amount);
  } catch {
    const num = decimals ? amount.toFixed(decimals) : Math.round(amount).toLocaleString("en-US");
    return currency === "AED" ? `${SYMBOL.AED}${num}` : `${SYMBOL[currency]}${num}`;
  }
}

export function CurrencyProvider({ children }: { children: ReactNode }) {
  const [currency, setCurrency] = useState<Currency>("EUR");
  const { locale } = useTranslation();
  const intl = intlLocale(locale);

  const value = useMemo<CurrencyValue>(() => {
    const rate = RATE_FROM_EUR[currency];
    return {
      currency,
      setCurrency,
      symbol: SYMBOL[currency],
      convert: (amt) => amt * rate,
      format: (amt) => (amt == null ? "—" : formatAmount(amt * rate, currency, intl)),
      formatExact: (amt, decimals = 2) => formatAmount(amt * rate, currency, intl, decimals),
    };
  }, [currency, intl]);

  return createElement(CurrencyContext.Provider, { value }, children);
}

export function useCurrency() {
  const ctx = useContext(CurrencyContext);
  if (!ctx) throw new Error("useCurrency must be used inside <CurrencyProvider>");
  return ctx;
}
