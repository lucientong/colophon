import type { BookInput } from "../shared/books.ts";
import {
  bookFields,
  type LookupCandidate,
  type LookupResult,
  type LookupSource,
  possibleRomanization,
  rankBooks,
} from "../shared/lookup.ts";
import type { Media } from "../shared/media.ts";

export const lookupKeys = [
  "title",
  "creator",
  "publisher_or_label",
  "release_year",
  "region",
  "edition_note",
  "discogs_id",
] as const;
export type LookupKey = (typeof lookupKeys)[number];
export type FieldOption = {
  value: string;
  sources: LookupSource[];
  weak: boolean;
  artistId?: string;
};
export type Fill = Partial<Record<LookupKey, FieldOption>>;
export type LookupRow = LookupCandidate & { source: LookupSource };

export function lookupRows(result: LookupResult) {
  const rows = "choices" in result ? result.choices : result.candidate ? [result.candidate] : [];
  return rows
    .map((row) => ({
      ...row,
      source: row.source ?? ("source" in result ? result.source : undefined),
    }))
    .filter((row): row is LookupRow => !!row.source);
}

// A recommendation is always one intact record. Weak evidence may be an
// excellent transcription aid, but must not contribute even one default field.
function recommendBook(rows: LookupRow[], exact: LookupRow[]) {
  const [first] = rows;
  if (!first || !exact.length) return first;
  return (
    rows.find(
      (row) => row.weak && exact.every((other) => possibleRomanization(other.title, row.title)),
    ) ?? first
  );
}

// Only compare values for the same field. Distinct releases, weak leads and
// physical details must never be composed into a new edition automatically.
export function reviewLookup(media: Media, result: LookupResult) {
  const candidates = lookupRows(result).filter(({ source }) => {
    if (media === "book")
      return source === "Open Library" || source === "Google Books" || source === "Wikidata";
    if (media === "vinyl")
      return (
        source === "MusicBrainz" ||
        source === "Wikidata" ||
        source === "Discogs" ||
        source === "日版资料"
      );
    return source === "UPCitemdb";
  });
  const rows = media === "book" ? rankBooks(candidates) : candidates;
  const exact = rows.filter((row) => !row.weak);
  const recommendation = media === "book" ? recommendBook(rows, exact) : undefined;
  const product = media !== "book" && media !== "vinyl";
  const draft: BookInput = { media_type: media, title: "" };
  const fields = new Map<LookupKey, FieldOption[]>();
  const fill: Fill = {};
  const ambiguous = ("choices" in result && rows.length === 1) || exact.some((r) => r.ambiguous);
  // One source with multiple editions or conflicting identity fields must not
  // lend a missing publisher or artist to a different pressing.
  const distinct = (key: LookupKey) =>
    new Set(exact.map((row) => String(row[key] ?? "").trim()).filter(Boolean));
  const compatible =
    new Set(exact.map((r) => r.source)).size === exact.length &&
    lookupKeys.every((key) => distinct(key).size <= 1);
  // Prefer an intact same-ISBN record to a probable romanization. Keep the
  // conflict pending and never borrow absent fields from another version.
  const original =
    recommendation &&
    !recommendation.weak &&
    recommendation.creator &&
    !ambiguous &&
    exact.length > 1 &&
    new Set(exact.map((row) => row.source)).size === exact.length &&
    distinct("release_year").size <= 1 &&
    exact.every(
      (row) =>
        row === recommendation ||
        (possibleRomanization(row.title, recommendation.title) &&
          bookFields.every((key) => !row[key] || recommendation[key])),
    )
      ? recommendation
      : undefined;
  const artistIds = exact.map((row) => row.artist_id).filter((v): v is string => !!v);
  const artistConflict = artistIds.some((a) =>
    artistIds.some((b) => a !== b && a.split(":")[0] === b.split(":")[0]),
  );
  let pending =
    product || !compatible || artistConflict || ambiguous || exact.length !== rows.length;
  for (const key of lookupKeys) {
    const groups = new Map<string, FieldOption>();
    for (const row of rows) {
      if (
        key === "discogs_id" &&
        (media !== "vinyl" ||
          row.source !== "Discogs" ||
          row.weak ||
          !/^[1-9]\d{0,14}$/.test(row.discogs_id ?? "") ||
          row.sourceUrl !== `https://www.discogs.com/release/${row.discogs_id}`)
      )
        continue;
      const value = String(row[key] ?? "").trim();
      if (!value) continue;
      const artistId = key === "creator" && media === "vinyl" ? row.artist_id : undefined;
      const id = JSON.stringify([value, !!row.weak]);
      const option = groups.get(id);
      if (!option) {
        groups.set(id, { value, sources: [row.source], weak: !!row.weak, artistId });
      } else {
        if (!option.sources.includes(row.source)) option.sources.push(row.source);
        if (artistConflict) delete option.artistId;
        else if (artistId && (!option.artistId || artistId.startsWith("discogs:")))
          option.artistId = artistId;
      }
    }
    if (!groups.size) continue;
    const options = [...groups.values()];
    fields.set(key, options);
    const first = options.find((opt) => !opt.weak);
    const physical =
      key === "region" || key === "edition_note" || (key === "release_year" && media !== "book");
    const common =
      first &&
      (original ||
        exact.every((row) => {
          const value = String(row[key] ?? "").trim();
          return value === first.value || (!value && compatible && !artistConflict);
        }));
    if (
      !first ||
      physical ||
      ambiguous ||
      !common ||
      (key === "discogs_id" && (!compatible || artistConflict)) ||
      (product && key !== "title")
    ) {
      pending = true;
      continue;
    }
    fill[key] = first;
    if (key === "discogs_id") draft.metadata = { ...draft.metadata, discogs_id: first.value };
    else if (key === "release_year") draft.release_year = Number(first.value);
    else draft[key] = first.value;
    if (first.artistId && !artistConflict)
      draft.metadata = { ...draft.metadata, artist_id: first.artistId };
  }
  pending ||= !draft.title || !draft.creator;
  return { draft, pending, batchSafe: !pending, fields, rows, fill, recommendation };
}

export type Review = ReturnType<typeof reviewLookup>;

// Missing critical fields only. Uncertain versions need a human decision,
// not another paid call to choose between existing matches.
export function needsEnrichment(media: Media, result: LookupResult) {
  const { rows } = reviewLookup(media, result);
  const trusted = rows.filter((row) => !row.weak);
  if (!trusted.some((row) => row.title)) return true;
  if (media === "book" || media === "vinyl")
    return !trusted.some((r) => r.creator) || !trusted.some((r) => r.publisher_or_label);
  // UPCitemdb only supplies a title, never platform, brand or series.
  return media !== "other";
}
