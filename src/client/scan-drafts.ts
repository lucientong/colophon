import { type BookInput, bookTextLimits } from "../shared/books.ts";
import { isMedia, metadataFor, record } from "../shared/media.ts";
import { barcode, type PendingScan, scanId } from "./barcodes.ts";

const fields = [
  "title",
  "creator",
  "publisher_or_label",
  "original_title",
  "edition_note",
  "region",
  "language",
] as const;

function draft(row: unknown): PendingScan | undefined {
  if (
    !record(row) ||
    !isMedia(row.media_type) ||
    typeof row.identifier_value !== "string" ||
    row.identifier_value.length > bookTextLimits.identifier_value ||
    typeof row.title !== "string" ||
    !row.title.trim()
  )
    return;
  const code = barcode(row.identifier_value);
  if (!code) return;
  const input: BookInput = { media_type: row.media_type, title: row.title.trim() };
  for (const key of fields) {
    const v = row[key];
    if (v === undefined) continue;
    if (typeof v !== "string" || v.length > bookTextLimits[key] || v.includes("\0")) return;
    input[key] = v.trim();
  }
  if (
    Object.keys(row).some(
      (k) => ![...fields, "media_type", "identifier_value", "metadata", "release_year"].includes(k),
    )
  )
    return;
  if (row.release_year !== undefined) {
    const year = row.release_year;
    if (typeof year !== "number" || !Number.isInteger(year) || year < 1 || year > 9999) return;
    input.release_year = year;
  }
  if (row.metadata !== undefined) {
    const data = metadataFor(row.media_type, row.metadata);
    if (!data || data.build_status !== undefined || data.techniques !== undefined) return;
    input.metadata = data;
  }
  return { ...code, scanId: scanId(), draft: input, source: "本地清单" };
}

// The file is a set of suggestions. Never accept inventory ids, visibility, or private notes.
export function scanDrafts(value: unknown): PendingScan[] {
  if (!Array.isArray(value) || !value.length || value.length > 100)
    throw new Error("清单需要包含 1 至 100 条记录。");
  const keys = new Set<string>();
  return value.map((item, i) => {
    const entry = draft(item);
    if (!entry) throw new Error(`第 ${i + 1} 条的条码、媒介或资料有误，未加载清单。`);
    if (keys.has(entry.key)) throw new Error(`第 ${i + 1} 条与前面的条码重复，未加载清单。`);
    keys.add(entry.key);
    return entry;
  });
}
