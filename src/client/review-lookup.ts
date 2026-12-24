import type { BookInput } from "../shared/books.ts";
import type { LookupCandidate, LookupResult, LookupSource } from "../shared/lookup.ts";
import type { Media } from "../shared/media.ts";

export const lookupKeys = [
  "title",
  "creator",
  "publisher_or_label",
  "release_year",
  "region",
  "edition_note",
] as const;
export type LookupKey = (typeof lookupKeys)[number];
export type FieldOption = {
  value: string;
  sources: LookupSource[];
  weak: boolean;
  artistId?: string;
};
export type Fill = Partial<Record<LookupKey, FieldOption>>;

export function lookupRows(result: LookupResult) {
  const rows = "choices" in result ? result.choices : result.candidate ? [result.candidate] : [];
  return rows
    .map((row) => ({
      ...row,
      source: row.source ?? ("source" in result ? result.source : undefined),
    }))
    .filter((row): row is LookupCandidate & { source: LookupSource } => !!row.source);
}

// Only compare values for the same field. Distinct releases, weak leads and
// physical details must never be composed into a new edition automatically.
export function reviewLookup(media: Media, result: LookupResult) {
  const rows = lookupRows(result).filter(({ source }) => {
    if (media === "book")
      return source === "Open Library" || source === "Google Books" || source === "Wikidata";
    if (media === "vinyl") return source === "MusicBrainz" || source === "Wikidata";
    return source === "UPCitemdb";
  });
  const exact = rows.filter((row) => !row.weak);
  const product = media !== "book" && media !== "vinyl";
  const draft: BookInput = { media_type: media, title: "" };
  const fields = new Map<LookupKey, FieldOption[]>();
  const fill: Fill = {};
  const ambiguous = "choices" in result && rows.length === 1;
  let pending =
    product ||
    new Set(exact.map((row) => row.source)).size < exact.length ||
    new Set(exact.map((row) => row.artist_id).filter(Boolean)).size > 1 ||
    ambiguous ||
    exact.length !== rows.length ||
    !!result.attempts?.some((a) => a.status !== "matched" && a.status !== "missing");
  for (const key of lookupKeys) {
    const groups = new Map<string, FieldOption>();
    for (const row of rows) {
      const value = String(row[key] ?? "").trim();
      if (!value) continue;
      const artistId = key === "creator" && media === "vinyl" ? row.artist_id : undefined;
      const id = JSON.stringify([value, !!row.weak]);
      const option = groups.get(id);
      if (!option) {
        groups.set(id, { value, sources: [row.source], weak: !!row.weak, artistId });
      } else {
        if (!option.sources.includes(row.source)) option.sources.push(row.source);
        if (option.artistId !== artistId) delete option.artistId;
      }
    }
    if (!groups.size) continue;
    const options = [...groups.values()];
    fields.set(key, options);
    const first = options.find((opt) => !opt.weak);
    const physical =
      key === "region" || key === "edition_note" || (key === "release_year" && media !== "book");
    const common = first && exact.every((row) => String(row[key] ?? "").trim() === first.value);
    if (!first || physical || ambiguous || !common || (product && key !== "title")) {
      pending = true;
      continue;
    }
    fill[key] = first;
    if (key === "release_year") draft.release_year = Number(first.value);
    else draft[key] = first.value;
    if (first.artistId) draft.metadata = { artist_id: first.artistId };
  }
  pending ||= !draft.title || !draft.creator;
  return { draft, pending, batchSafe: !pending, fields, rows, fill };
}

export type Review = ReturnType<typeof reviewLookup>;
