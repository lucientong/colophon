import { bookTextLimits } from "../shared/books.ts";
import type { LookupCandidate, LookupResult } from "../shared/lookup.ts";
import { record } from "../shared/media.ts";
import { fetchCatalog, isbn13, plain, vinylCode } from "./lookup-source.ts";

// Match the P437 format entity, not a localized or user-supplied label.
export const vinylFormats = new Map([
  ["Q178588", "Vinyl"],
  ["Q55077709", '45 RPM 7" Vinyl'],
  ["Q58853770", '33 RPM 7" Vinyl'],
  ["Q59457225", '45 RPM 12" Vinyl'],
  ["Q60648403", '33 RPM 12" Vinyl'],
  ["Q74712711", '45 RPM 10" Vinyl'],
  ["Q81935459", '33 RPM 10" Vinyl'],
]);

// Wikidata indexes hyphenated ISBNs. Probe exact partitions instead of a table-wide regex.
export function isbnValues(code: string) {
  const digits = code.slice(3, 12);
  const values = [code];
  const sum = [...digits].reduce((n, d, i) => n + Number(d) * (10 - i), 0);
  const check = (11 - (sum % 11)) % 11;
  const tail = check === 10 ? "X" : String(check);
  const legacy = code.startsWith("978");
  if (legacy) values.push(digits + tail);
  for (let i = 1; i <= 5; i++) {
    for (let j = i + 1; j < digits.length; j++) {
      const body = [digits.slice(0, i), digits.slice(i, j), digits.slice(j)].join("-");
      values.push(`${code.slice(0, 3)}-${body}-${code.slice(-1)}`);
      if (legacy) values.push(`${body}-${tail}`);
    }
  }
  return values;
}

function query(code: string, vinyl: boolean) {
  const values = vinyl
    ? [code, ...(code.startsWith("0") ? [code.slice(1)] : [])]
    : isbnValues(code);
  // All interpolated identifiers are checksum-validated digits (or generated ISBN-10 X).
  return `SELECT ?item ?code ?itemLabel ?creator ?creatorLabel ?publisherLabel ?date ?format WHERE {
    { SELECT DISTINCT ?item ?code WHERE {
      VALUES ?code { ${values.map((v) => `"${v}"`).join(" ")} }
      ?item ${vinyl ? "wdt:P3962" : "wdt:P212|wdt:P957"} ?code .
    } LIMIT 6 }
    ${vinyl ? "?item wdt:P437 ?format ." : ""}
    OPTIONAL { ?item wdt:${vinyl ? "P175" : "P50"} ?creator . }
    OPTIONAL { ?item wdt:${vinyl ? "P264" : "P123"} ?publisher . }
    OPTIONAL { ?item wdt:P577 ?date . }
    SERVICE wikibase:label { bd:serviceParam wikibase:language "zh,zh-hans,zh-hant,en,ja" . }
  } LIMIT 31`;
}

type Row = Record<string, unknown>;

function value(row: Row, key: string) {
  const binding = row[key];
  return record(binding) && typeof binding.value === "string" ? binding.value : "";
}

function entity(value: string) {
  return value.match(/^https?:\/\/www\.wikidata\.org\/entity\/(Q[1-9]\d{0,11})$/)?.[1] ?? "";
}

function labels(rows: Row[], key: string, limit: number) {
  const values = rows
    .map((row) => plain(value(row, key), limit))
    .filter((v) => v && !/^Q\d+$/.test(v));
  return plain([...new Set(values)].join("、"), limit);
}

function edition(rows: Row[], vinyl: boolean): LookupCandidate | undefined {
  const title = labels(rows, "itemLabel", bookTextLimits.title);
  if (!title) return;
  const years = new Set(
    rows.map((row) => value(row, "date").match(/^([1-9]\d{3})-/)?.[1]).filter(Boolean),
  );
  const ids = new Set(rows.map((row) => value(row, "creator")));
  const artist = vinyl && ids.size === 1 && entity([...ids][0] ?? "");
  const creator = labels(rows, "creatorLabel", bookTextLimits.creator);
  return {
    title,
    creator,
    ...(creator && artist ? { artist_id: `wikidata:${artist}` } : {}),
    publisher_or_label: labels(rows, "publisherLabel", bookTextLimits.publisher_or_label),
    release_year: years.size === 1 ? Number([...years][0]) : null,
    ...(vinyl ? { edition_note: labels(rows, "format", bookTextLimits.edition_note) } : {}),
  };
}

export async function queryWikidata(code: string, vinyl: boolean): Promise<LookupResult> {
  if ((vinyl ? vinylCode(code) : isbn13(code)) !== code) throw new Error("invalid code");
  const url = `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query(code, vinyl))}`;
  const data = await fetchCatalog(url, {
    "User-Agent": "Colophon/0.1 ( https://colophon.dkbirdo.com )",
    Accept: "application/sparql-results+json",
  });
  if (
    !record(data) ||
    "error" in data ||
    !record(data.results) ||
    !Array.isArray(data.results.bindings)
  )
    throw new Error("invalid response");
  const rows = data.results.bindings;
  // Don't infer a sole artist or edition from a truncated credit list.
  if (rows.length > 30) throw new Error("too many credits");
  const items = new Map<string, Row[]>();
  for (const row of rows) {
    if (!record(row)) throw new Error("invalid row");
    const id = entity(value(row, "item"));
    const raw = value(row, "code");
    if (!id || !raw) throw new Error("invalid binding");
    if ((vinyl ? vinylCode(raw) : isbn13(raw)) !== code) continue;
    const format = vinylFormats.get(entity(value(row, "format")));
    if (vinyl && !format) continue;
    const group = items.get(id) ?? [];
    group.push(vinyl ? { ...row, format: { value: format } } : row);
    items.set(id, group);
  }
  const choices = [...items]
    .map(([id, group]) => {
      const row = edition(group, vinyl);
      return row && { ...row, sourceUrl: `https://www.wikidata.org/wiki/${id}` };
    })
    .filter((c) => c !== undefined);
  const source = "Wikidata";
  if (!choices[0]) return { candidate: null };
  if (items.size > 1) return { candidate: null, source, choices };
  return { candidate: choices[0], source };
}
