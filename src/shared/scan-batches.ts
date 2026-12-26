import { barcode } from "./barcode.ts";
import { type CatalogRow, catalogLimit, catalogRows } from "./catalog.ts";
import type { LookupAttempt, LookupCandidate, LookupSource } from "./lookup.ts";
import { isMedia, type Media, type RecordFormat, record, validTags } from "./media.ts";

export const networks = {
  book: ["Open Library"],
  vinyl: ["MusicBrainz"],
  booksGoogle: ["Open Library", "Wikidata", "Google Books"],
  books: ["Open Library", "Wikidata"],
  records: ["MusicBrainz", "Wikidata"],
  product: ["UPCitemdb"],
} as const;

export const batchBytes = catalogLimit;
export const batchMax = 100;
export const batchUuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export type BatchDefaults = {
  tags: string[];
  status: "owned" | "preorder" | "wishlist";
  slot?: string;
};
export const emptyDefaults: BatchDefaults = { tags: [], status: "owned" };
export type StoredScan = {
  scanId: string;
  value: string;
  medium?: Media;
  recordFormat?: RecordFormat;
  paidFor?: (Media | "cd")[];
  warning?: true;
  row?: CatalogRow;
  network?: {
    mode: keyof typeof networks;
    sources: readonly LookupSource[];
    attempts: LookupAttempt[];
    rows: LookupCandidate[];
    multiple: boolean;
  };
};
export type ScanBatch = { entries: StoredScan[]; defaults: BatchDefaults };

function exact(o: unknown, keys: string[]): o is Record<string, unknown> {
  return record(o) && Object.keys(o).every((k) => keys.includes(k));
}
function validDefaults(o: unknown): o is BatchDefaults {
  return (
    exact(o, ["tags", "status", "slot"]) &&
    validTags(o.tags) &&
    (o.status === "owned" || o.status === "preorder" || o.status === "wishlist") &&
    (o.slot === undefined ||
      (o.status === "owned" && typeof o.slot === "string" && batchUuid.test(o.slot)))
  );
}

// Keep only structured, reviewable data. In particular there is no field for
// provider HTML, search suggestions, free-form notes, photos or permissions.
function validNetwork(net: unknown): boolean {
  if (
    !exact(net, ["mode", "sources", "attempts", "rows", "multiple"]) ||
    typeof net.mode !== "string" ||
    !Object.hasOwn(networks, net.mode) ||
    typeof net.multiple !== "boolean"
  )
    return false;
  const allowed: string[] = [...networks[net.mode as keyof typeof networks]];
  if (net.mode === "records") allowed.push("Discogs");
  const { sources, attempts, rows, multiple } = net;
  if (
    !Array.isArray(sources) ||
    !sources.length ||
    sources.length !== new Set(sources).size ||
    !sources.every((s) => allowed.includes(s)) ||
    !Array.isArray(attempts) ||
    !attempts.every(
      (a) =>
        exact(a, ["source", "status"]) &&
        sources.includes(a.source) &&
        typeof a.status === "string" &&
        ["matched", "weak", "missing", "timeout", "unavailable", "limited"].includes(a.status),
    ) ||
    new Set(attempts.map((a) => a.source)).size !== attempts.length ||
    !Array.isArray(rows) ||
    rows.length > (multiple ? 40 : 1)
  )
    return false;
  const fields = [
    "title",
    "creator",
    "publisher_or_label",
    "region",
    "edition_note",
    "artist_id",
    "discogs_id",
  ];
  return rows.every(
    (row) =>
      exact(row, [...fields, "source", "release_year", "sourceUrl", "ambiguous", "weak"]) &&
      sources.includes(row.source) &&
      typeof row.title === "string" &&
      !!row.title.trim() &&
      fields.every(
        (k) =>
          row[k] == null ||
          (typeof row[k] === "string" && row[k].length <= 600 && !row[k].includes("\0")),
      ) &&
      (row.release_year == null ||
        (typeof row.release_year === "number" &&
          Number.isInteger(row.release_year) &&
          row.release_year > 0 &&
          row.release_year <= 9999)) &&
      (row.weak === undefined || typeof row.weak === "boolean") &&
      (row.ambiguous === undefined || typeof row.ambiguous === "boolean") &&
      (row.sourceUrl === undefined ||
        (row.source === "Discogs" &&
          typeof row.sourceUrl === "string" &&
          /^https:\/\/www\.discogs\.com\/release\/[1-9]\d{0,14}$/.test(row.sourceUrl))),
  );
}

export function parseScanBatch(o: unknown): ScanBatch | undefined {
  if (
    !exact(o, ["defaults", "entries"]) ||
    !validDefaults(o.defaults) ||
    !Array.isArray(o.entries) ||
    o.entries.length > batchMax
  )
    return;
  const ids = new Set<string>();
  const codes = new Set<string>();
  for (const e of o.entries) {
    if (
      !exact(e, [
        "value",
        "scanId",
        "medium",
        "recordFormat",
        "paidFor",
        "warning",
        "row",
        "network",
      ]) ||
      typeof e.scanId !== "string" ||
      !batchUuid.test(e.scanId) ||
      ids.has(e.scanId) ||
      typeof e.value !== "string" ||
      e.value.length > 13 ||
      (e.medium !== undefined && !isMedia(e.medium)) ||
      (e.recordFormat !== undefined &&
        (e.medium !== "vinyl" || (e.recordFormat !== "vinyl" && e.recordFormat !== "cd"))) ||
      (e.warning !== undefined && e.warning !== true) ||
      (e.paidFor !== undefined &&
        (!Array.isArray(e.paidFor) ||
          e.paidFor.length > 8 ||
          !e.paidFor.every((m) => isMedia(m) || m === "cd"))) ||
      (e.network !== undefined && (e.row !== undefined || !validNetwork(e.network)))
    )
      return;
    const code = barcode(e.value);
    if (!code || code.value !== e.value || codes.has(code.key)) return;
    ids.add(e.scanId);
    codes.add(code.key);
    if (e.row !== undefined) {
      try {
        const [row] = catalogRows([e.row]);
        if (
          !row ||
          barcode(row.identifier_value)?.key !== code.key ||
          (e.medium && e.medium !== row.media_type)
        )
          return;
        e.row = row;
      } catch {
        return;
      }
    }
  }
  return { defaults: o.defaults, entries: o.entries };
}
