import { record } from "./media.ts";
import { validSignatureDate } from "./signatures.ts";

// Store currency amounts as safe integer minor units. Never round a parsed float.
export const currencies = {
  CNY: 2,
  HKD: 2,
  JPY: 0,
  TWD: 2,
  USD: 2,
  EUR: 2,
  GBP: 2,
  KRW: 0,
  SGD: 2,
  AUD: 2,
  CAD: 2,
  MOP: 2,
};
export type Currency = keyof typeof currencies;
export type Purchase = {
  currency: Currency;
  date?: string;
  price_minor?: number;
  shipping_minor?: number;
  channel?: string;
  place?: string;
};

export function validPurchase(value: unknown): value is Purchase {
  if (
    !record(value) ||
    typeof value.currency !== "string" ||
    !Object.hasOwn(currencies, value.currency)
  )
    return false;
  return Object.entries(value).every(([key, v]) => {
    switch (key) {
      case "currency":
        return true;
      case "price_minor":
      case "shipping_minor":
        return typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
      case "date":
        return typeof v === "string" && validSignatureDate(v);
      case "channel":
      case "place":
        return typeof v === "string" && v.length <= 160 && v.trim() !== "" && !v.includes("\0");
      default:
        return false;
    }
  });
}

export function minorUnits(value: string, currency: Currency) {
  const scale = currencies[currency];
  if (!(scale ? /^\d+(?:\.\d{1,2})?$/ : /^\d+$/).test(value)) return;
  const [whole, fraction = ""] = value.split(".");
  const units = Number(whole + fraction.padEnd(scale, "0"));
  return Number.isSafeInteger(units) ? units : undefined;
}

export function formatAmount(value: number | undefined, currency: Currency) {
  if (value === undefined) return "";
  const scale = currencies[currency];
  if (!scale) return String(value);
  const digits = String(value).padStart(scale + 1, "0");
  return `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}
