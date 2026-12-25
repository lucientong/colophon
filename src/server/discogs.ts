import { bookTextLimits } from "../shared/books.ts";
import type { LookupCandidate, LookupResult } from "../shared/lookup.ts";
import { type RecordFormat, record, validArtistId } from "../shared/media.ts";
import { fetchCatalog, plain, Throttled, vinylCode } from "./lookup-source.ts";

const source = "Discogs";

// Share a rolling, per-isolate allowance between barcode search, optional
// details and manual catalog lookups. Keep timestamps only.
const calls: number[] = [];
function request(path: string, token: string, timeout: number) {
  const now = Date.now();
  while (calls[0] !== undefined && calls[0] <= now - 60000) calls.shift();
  if (calls.length >= 55) throw new Throttled();
  calls.push(now);
  return fetchCatalog(
    `https://api.discogs.com/${path}`,
    {
      Accept: "application/json",
      "User-Agent": "Colophon/1.0 +https://colophon.dkbirdo.com",
      Authorization: `Discogs token=${token}`,
    },
    { timeout, limit: 512 * 1024 },
  );
}

export function catalogNumber(value: unknown) {
  if (typeof value !== "string" || value.length > 128) return;
  const number = value.normalize("NFKC").trim();
  if (/^[A-Za-z0-9][A-Za-z0-9._ /-]{1,63}$/.test(number) && /\d/.test(number)) return number;
}

function catalogMatches(value: unknown, catalog: string) {
  const listed = plain(value, bookTextLimits.edition_note);
  if (!listed) return false;
  // Include box sets and suffixes for repressings. Do not let a short
  // numeric prefix match every release that shares the first few digits.
  const key = (s: string) =>
    s
      .normalize("NFKC")
      .toUpperCase()
      .replace(/[ ._-]/g, "");
  const query = key(catalog);
  return listed.split(",").some((part) => {
    const number = key(part);
    return (
      number === query ||
      number.startsWith(`${query}/`) ||
      (query.length >= 5 &&
        number.startsWith(query) &&
        /^[A-Z]{1,5}(?:\/|$)/.test(number.slice(query.length)))
    );
  });
}

function gtin(value: unknown) {
  return typeof value === "string" ? vinylCode(value.replace(/[\s-]/g, "")) : undefined;
}

type Search = { barcode: string } | { catno: string };

function matchesFormat(values: unknown[], format: RecordFormat) {
  const cd = format === "cd";
  return values.includes(cd ? "CD" : "Vinyl") && !values.includes(cd ? "Vinyl" : "CD");
}

function isRelease(
  row: unknown,
  format: RecordFormat,
): row is Record<string, unknown> & { id: number } {
  return (
    record(row) &&
    row.type === "release" &&
    Number.isSafeInteger(row.id) &&
    Number(row.id) > 0 &&
    Array.isArray(row.format) &&
    matchesFormat(row.format, format)
  );
}

function match(row: unknown, query: Search, format: RecordFormat): LookupCandidate | undefined {
  if (!isRelease(row, format)) return;
  if ("barcode" in query) {
    // Discogs indexes matrix numbers and rights societies in this field too.
    if (!Array.isArray(row.barcode)) return;
    const codes = row.barcode.map(gtin).filter(Boolean);
    if (!codes.includes(query.barcode) || codes.some((v) => v !== query.barcode)) return;
  } else if (!catalogMatches(row.catno, query.catno)) return;
  const text = plain(row.title, 610);
  if (!text) return;
  const parts = text.split(" - ");
  const creator = parts.length === 2 ? plain(parts[0], bookTextLimits.creator) : null;
  const title = plain(creator ? parts[1] : text, bookTextLimits.title);
  if (!title) return;
  return {
    title,
    creator,
    discogs_id: String(row.id),
    ...("catno" in query ? { weak: true } : {}),
    publisher_or_label: Array.isArray(row.label)
      ? plain(
          [...new Set(row.label.filter((v) => plain(v, 180)))].join("、"),
          bookTextLimits.publisher_or_label,
        ) || null
      : null,
    release_year:
      typeof row.year === "string" && /^[1-9]\d{3}$/.test(row.year) ? Number(row.year) : null,
    region: plain(row.country, bookTextLimits.region),
    edition_note: plain(row.catno, bookTextLimits.edition_note),
    sourceUrl: `https://www.discogs.com/release/${row.id}`,
  };
}

// Search may list only a primary label's catalog number. Resolve at most
// one release and require the printed number on an actual label in its detail.
async function labelMatch(
  row: unknown,
  query: { catno: string },
  format: RecordFormat,
  token: string,
  deadline: number,
) {
  if (!isRelease(row, format) || catalogMatches(row.catno, query.catno)) return;
  const remaining = deadline - Date.now();
  if (remaining < 1) throw new DOMException("Catalog timeout", "TimeoutError");
  const detail = await request(`releases/${row.id}`, token, remaining);
  if (
    !record(detail) ||
    detail.id !== row.id ||
    !Array.isArray(detail.formats) ||
    !Array.isArray(detail.labels)
  )
    throw new Error("invalid release detail");
  if (
    !matchesFormat(
      detail.formats.filter(record).map((f) => f.name),
      format,
    )
  )
    return;
  const title = plain(detail.title, bookTextLimits.title);
  if (!title || !plain(row.title, 610)?.endsWith(` - ${title}`)) return;
  const label = detail.labels.filter(record).find((l) => catalogMatches(l.catno, query.catno));
  if (label) return match({ ...row, catno: label.catno }, query, format);
}

async function search(
  query: Search,
  token: string,
  format: RecordFormat = "vinyl",
): Promise<LookupResult> {
  const params = new URLSearchParams({
    type: "release",
    format: format === "cd" ? "CD" : "Vinyl",
    ...query,
    per_page: "10",
  });
  const deadline = Date.now() + 8000;
  const data = await request(`database/search?${params}`, token, "catno" in query ? 6500 : 5000);
  if (
    !record(data) ||
    !Array.isArray(data.results) ||
    data.results.length > 10 ||
    !record(data.pagination) ||
    !Number.isSafeInteger(data.pagination.items) ||
    Number(data.pagination.items) < data.results.length ||
    (Number(data.pagination.items) > 0 && !data.results.length)
  )
    throw new Error("invalid response");
  const choices = data.results.flatMap((row) => match(row, query, format) ?? []);
  if (!choices.length && "catno" in query && data.pagination.items === 1) {
    const candidate = await labelMatch(data.results[0], query, format, token, deadline);
    if (candidate) choices.push(candidate);
  }
  if (!choices[0]) return { candidate: null };
  if ("catno" in query || data.pagination.items !== 1) return { source, candidate: null, choices };
  return { source, candidate: choices[0] };
}

// A release ID is not an artist ID. Attach the latter only if the detail
// page independently confirms the pressing and a single matching credit.
function credit(data: unknown, candidate: LookupCandidate, code: string, format: RecordFormat) {
  if (!record(data) || data.id !== Number(candidate.discogs_id)) return;
  const formats = data.formats;
  const ids = data.identifiers;
  if (!Array.isArray(formats) || !Array.isArray(ids)) return;
  const codes = ids
    .filter((id) => record(id) && id.type === "Barcode")
    .map((id) => gtin(id.value))
    .filter(Boolean);
  if (
    !codes.length ||
    codes.some((v) => v !== code) ||
    !matchesFormat(
      formats.filter(record).map((f) => f.name),
      format,
    )
  ) {
    candidate.weak = true;
    return;
  }
  if (!Array.isArray(data.artists) || data.artists.length !== 1) return;
  const artist = data.artists[0];
  if (
    !record(artist) ||
    !Number.isSafeInteger(artist.id) ||
    !candidate.creator ||
    typeof artist.name !== "string" ||
    /^(?:Various|No Artist|Unknown Artist)$/i.test(artist.name) ||
    (candidate.creator !== artist.name && candidate.creator !== artist.anv) ||
    candidate.title !== plain(data.title, bookTextLimits.title)
  )
    return;
  const id = `discogs:${artist.id}`;
  if (validArtistId(id)) candidate.artist_id = id;
}

export async function queryDiscogs(
  code: string,
  token: string,
  format: RecordFormat = "vinyl",
): Promise<LookupResult> {
  if (!token || vinylCode(code) !== code) throw new Error("invalid input");
  const result = await search({ barcode: code }, token, format);
  const row = result.candidate;
  if (row?.creator) {
    // Never follow a resource URL supplied by a third-party search row.
    // Search metadata remains usable if the optional detail request fails.
    try {
      credit(await request(`releases/${row.discogs_id}`, token, 3000), row, code, format);
    } catch {
      return result;
    }
  }
  return result;
}

export async function queryDiscogsCatalog(
  catalog: string,
  token: string,
  format: RecordFormat = "vinyl",
): Promise<LookupResult> {
  if (!token || catalogNumber(catalog) !== catalog) throw new Error("invalid input");
  return search({ catno: catalog }, token, format);
}
