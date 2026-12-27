import type { Media } from "../shared/media.ts";
import type { Barcode } from "./barcodes.ts";
import type { Session } from "./books.ts";
import type { Mode } from "./lookup.tsx";
import { possibleRecording } from "./scan-review.ts";

export type ScanMode = Mode | "google" | "auto" | "";
export type ScanLock = Media | "cd" | "";

// Pick a concrete source set per scan. The queue stores that exact set for retry.
// Never infer a pressing or an artist from a JAN or a product prefix.
export function autoMode(
  code: Barcode,
  lock: ScanLock,
  session: Pick<Session, "googleBooks" | "discogs">,
): Mode | "" {
  if (code.value.length === 8) return "";
  if (lock === "vinyl" || lock === "cd")
    return lock === "cd" && !session.discogs ? "vinyl" : "records";
  if (lock && lock !== "book") return "product";
  if (!code.kind.startsWith("ISBN")) return lock ? "" : "product";
  if (!lock && possibleRecording(code.key)) return "";
  return session.googleBooks ? "booksGoogle" : "books";
}
