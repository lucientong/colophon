import { parseIdentifier } from "./books.ts";
export type Barcode = { value: string; key: string; kind: string };

export function barcode(raw?: string | null): Barcode | undefined {
  if (!raw) return;
  const value = raw
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[\s\u2010-\u2015-]/g, "");
  if (/^0+$/.test(value)) return;
  // Left-pad GTINs so the existing EAN-13 checksum also covers UPC-A and EAN-8.
  const padded = /^(\d{8}|\d{12})$/.test(value) ? value.padStart(13, "0") : value;
  const { normalized, type } = parseIdentifier(padded);
  if (!type) return;
  let kind = type;
  if (value.length === 8) kind = "EAN-8";
  else if (value.length === 12) kind = "UPC-A";
  else if (type === "EAN") kind = /^(45|49)/.test(value) ? "JAN" : "EAN-13";
  return { value, key: normalized, kind };
}
