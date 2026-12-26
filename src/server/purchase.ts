import { record } from "../shared/media.ts";
import type { Purchase } from "../shared/purchase.ts";
import { validPurchase } from "../shared/purchase.ts";

export const purchaseKey = "_colophon_purchase_v1";
export type PurchaseRow = {
  acquired_date: string | null;
  acquired_price_minor: number | null;
  acquired_currency: string;
  purchase_extra: string | null;
};

export const purchaseColumns = `i.acquired_date,i.acquired_price_minor,i.acquired_currency,
  i.extra_metadata -> '$.${purchaseKey}' AS purchase_extra`;

export function purchaseData(row: PurchaseRow): Purchase | undefined {
  const extra = JSON.parse(row.purchase_extra ?? "{}");
  if (
    !record(extra) ||
    Object.keys(extra).some((key) => !["channel", "place", "shipping_minor"].includes(key))
  )
    return;
  const purchase = {
    ...extra,
    currency: row.acquired_currency,
    ...(row.acquired_date != null && { date: row.acquired_date }),
    ...(row.acquired_price_minor != null && { price_minor: row.acquired_price_minor }),
  };
  return validPurchase(purchase) ? purchase : undefined;
}

export function purchaseExtra({ channel, place, shipping_minor }: Purchase) {
  if (channel || place || shipping_minor !== undefined) return { channel, place, shipping_minor };
}
