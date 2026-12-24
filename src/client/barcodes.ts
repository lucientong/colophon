import { type Book, type BookInput, parseIdentifier } from "../shared/books.ts";

import type { LookupCandidate } from "../shared/lookup.ts";
export type Barcode = { value: string; key: string; kind: string };

export type PendingScan = Barcode & {
  scanId: string;
  draft?: BookInput;
  source?: string;
  note?: string;
  choices?: LookupCandidate[];
  medium?: "book" | "vinyl";
};

export function scanId(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  // Keyboard entry may also run where randomUUID requires a secure context.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  return Array.from(
    bytes,
    (byte, i) => ([4, 6, 8, 10].includes(i) ? "-" : "") + byte.toString(16).padStart(2, "0"),
  ).join("");
}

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

export function indexBarcodes(books: Book[]) {
  const matches = new Map<string, Book[]>();
  for (const book of books) {
    const keys = new Set(
      [book.identifier_value, book.identifier_norm, book.metadata?.jan_code].map(
        (value) => barcode(value)?.key,
      ),
    );
    for (const key of keys) {
      if (!key) continue;
      const copies = matches.get(key) ?? [];
      copies.push(book);
      matches.set(key, copies);
    }
  }
  return matches;
}
