import { type CatalogRow, catalogRows } from "../shared/catalog.ts";
import { barcode, type PendingScan, scanId } from "./barcodes.ts";
export function referenceIndex(rows: CatalogRow[]) {
  return new Map(rows.map((row) => [barcode(row.identifier_value)?.key, row]));
}
export function scanDrafts(value: unknown): PendingScan[] {
  return catalogRows(value).map(({ identifier_value, ...draft }) => {
    const code = barcode(identifier_value);
    if (!code) throw new Error("无效条码");
    return { ...code, scanId: scanId(), draft, source: "本地清单" };
  });
}
