import { type Barcode, barcode } from "../shared/barcode.ts";
import type { Book, BookInput } from "../shared/books.ts";
import type { LookupResult } from "../shared/lookup.ts";
import type { Media } from "../shared/media.ts";

export { type Barcode, barcode };
export type PendingScan = Barcode & {
  scanId: string;
  draft?: BookInput;
  source?: string;
  note?: string;
  lookup?: LookupResult;
  chosen?: boolean;
  lookupMode?: import("./lookup.tsx").Mode;
  writeWarning?: string;
  medium?: Media;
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
