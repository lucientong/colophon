import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { bookTextLimits } from "../shared/books.ts";
import type {
  LookupAttempt,
  LookupCandidate,
  LookupResult,
  LookupSource,
} from "../shared/lookup.ts";
import { rankBooks } from "../shared/lookup.ts";
import { type RecordFormat, record, validArtistId } from "../shared/media.ts";
import type { AccessEnv } from "./access.ts";
import { catalogNumber, queryDiscogs, queryDiscogsCatalog } from "./discogs.ts";
import { queryGoogleBooks } from "./google-books.ts";
import { failureStatus, fetchCatalog, isbn13, plain, vinylCode } from "./lookup-source.ts";
import { queryWikidata } from "./wikidata.ts";

function names(value: unknown, limit: number) {
  if (!Array.isArray(value)) return null;
  return plain(
    value
      .map((item) => record(item) && plain(item.name, limit))
      .filter(Boolean)
      .join("、"),
    limit,
  );
}

async function queryBook(isbn: string): Promise<LookupResult> {
  const key = `ISBN:${isbn}`;
  const data = await fetchCatalog(
    `https://openlibrary.org/api/books?bibkeys=${key}&jscmd=data&format=json`,
    { "User-Agent": "Colophon/0.1", Accept: "application/json" },
  );
  if (!record(data) || "error" in data || (Object.keys(data).length && !record(data[key])))
    throw new Error("invalid response");
  const book = data[key];
  if (!record(book) || !record(book.identifiers)) return { candidate: null };
  const { isbn_10, isbn_13 } = book.identifiers;
  const ids = [isbn_10, isbn_13].filter((v) => v !== undefined).flat();
  const title = plain(book.title, bookTextLimits.title);
  if (!title || !ids.length || !ids.every((id) => isbn13(id) === isbn)) return { candidate: null };
  const year =
    typeof book.publish_date === "string" ? book.publish_date.match(/\b[1-9]\d{3}\b/g) : null;
  return {
    source: "Open Library",
    candidate: {
      title,
      creator: names(book.authors, bookTextLimits.creator),
      publisher_or_label: names(book.publishers, bookTextLimits.publisher_or_label),
      release_year: year?.length === 1 ? Number(year[0]) : null,
    },
  };
}

function recordCandidate(
  release: Record<string, unknown>,
  code: string,
  format: RecordFormat,
): LookupCandidate | undefined {
  const title = plain(release.title, bookTextLimits.title);
  if (!title || vinylCode(release.barcode) !== code || !Array.isArray(release.media)) return;
  const formats = release.media
    .filter(record)
    .map((m) => plain(m.format, 32))
    .filter(
      (f): f is string => !!f && (format === "cd" ? /^CD$/i : /^(?:(?:7|10|12)" )?Vinyl$/i).test(f),
    );
  if (!formats.length || formats.length !== release.media.length) return;
  const credits = release["artist-credit"];
  const artist =
    Array.isArray(credits) &&
    credits.length === 1 &&
    record(credits[0]) &&
    record(credits[0].artist)
      ? credits[0].artist.id
      : null;
  const artistId = typeof artist === "string" ? `musicbrainz:${artist.toLowerCase()}` : "";
  const creator = names(
    Array.isArray(credits) ? credits.filter(record).map((a) => (a.name ? a : a.artist)) : [],
    bookTextLimits.creator,
  );
  const labels = release["label-info"];
  const info = Array.isArray(labels) ? labels.filter(record) : [];
  const catalog = info.map((l) => plain(l["catalog-number"], 80)).filter(Boolean);
  const year =
    typeof release.date === "string" && release.date.match(/^([1-9]\d{3})(?:-\d{2}){0,2}$/);
  return {
    title,
    ...(typeof release.id === "string" &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(release.id)
      ? { sourceUrl: `https://musicbrainz.org/release/${release.id}` }
      : {}),
    ...(creator && validArtistId(artistId) ? { artist_id: artistId } : {}),
    creator,
    publisher_or_label: names(
      info.map((l) => l.label),
      bookTextLimits.publisher_or_label,
    ),
    release_year: year ? Number(year[1]) : null,
    region:
      typeof release.country === "string" && /^[A-Z]{2}$/.test(release.country)
        ? release.country
        : null,
    edition_note: plain(
      [...new Set([...catalog, ...formats])].join(" · "),
      bookTextLimits.edition_note,
    ),
  };
}

async function queryRecord(code: string, format: RecordFormat): Promise<LookupResult> {
  const data = await fetchCatalog(
    `https://musicbrainz.org/ws/2/release/?query=barcode:${code}&fmt=json&limit=5`,
    {
      "User-Agent": "Colophon/0.1 ( https://colophon.dkbirdo.com )",
      Accept: "application/json",
    },
  );
  if (
    !record(data) ||
    "error" in data ||
    !Array.isArray(data.releases) ||
    data.offset !== 0 ||
    typeof data.count !== "number" ||
    !Number.isSafeInteger(data.count) ||
    data.count < data.releases.length ||
    data.releases.length > 5 ||
    (data.count > 0 && !data.releases.length) ||
    !data.releases.every(record)
  )
    throw new Error("invalid response");
  const distinct = new Map<string, LookupCandidate>();
  for (const release of data.releases) {
    const candidate = recordCandidate(release, code, format);
    if (candidate) distinct.set(JSON.stringify(candidate), candidate);
  }
  const choices = [...distinct.values()];
  const candidate = choices[0];
  if (!candidate) return { candidate: null };
  // A matching release among multiple results still needs explicit confirmation.
  if (data.count > 1) return { source: "MusicBrainz", candidate: null, choices };
  return { source: "MusicBrainz", candidate };
}

export const lookup = new Hono<{
  Bindings: Pick<AccessEnv["Bindings"], "GOOGLE_BOOKS_API" | "DISCOGS_TOKEN">;
}>();
// Per-isolate courtesy throttle for occasional single-owner requests.
const nextRequest = { book: 0, vinyl: 0, wikidata: 0, google: 0, discogs: 0 };

function reserve(key: keyof typeof nextRequest) {
  if (Date.now() < nextRequest[key]) return false;
  nextRequest[key] = Date.now() + 1100;
  return true;
}

async function attempt(
  key: keyof typeof nextRequest,
  source: LookupSource,
  run: () => Promise<LookupResult>,
): Promise<{ attempt: LookupAttempt; choices: LookupCandidate[]; ambiguous?: boolean }> {
  if (!reserve(key)) return { attempt: { source, status: "limited" }, choices: [] };
  try {
    const result = await run();
    const rows = "choices" in result ? result.choices : result.candidate ? [result.candidate] : [];
    return {
      attempt: {
        source,
        status: !rows.length ? "missing" : rows.every((r) => r.weak) ? "weak" : "matched",
      },
      choices: rows.map((row) => ({
        ...row,
        source,
        ...("choices" in result && rows.length === 1 && !row.weak ? { ambiguous: true } : {}),
      })),
      ambiguous: "choices" in result,
    };
  } catch (error) {
    return { attempt: { source, status: failureStatus(error) }, choices: [] };
  }
}

type CatalogSource = Exclude<LookupSource, "UPCitemdb" | "Gemini" | "日版资料">;

// A retry is always an explicit subset. Existing clients never send a code to a new provider.
function selectedSources(
  body: Record<string, unknown>,
  vinyl: boolean,
  configured: boolean,
  discogs: boolean,
  format: RecordFormat,
): CatalogSource[] | undefined {
  const defaults: CatalogSource[] = vinyl
    ? format === "cd"
      ? ["MusicBrainz"]
      : ["MusicBrainz", "Wikidata"]
    : ["Open Library", "Wikidata"];
  if (Object.keys(body).length === 2) return defaults;
  if (Object.keys(body).length !== 3) return;
  if (!vinyl && body.google === true) return configured ? [...defaults, "Google Books"] : defaults;
  const subset = body.sources;
  if (!Array.isArray(subset) || !subset.length || new Set(subset).size !== subset.length) return;
  const allowed: CatalogSource[] = vinyl
    ? discogs
      ? [...defaults, "Discogs"]
      : defaults
    : [...defaults, "Google Books"];
  if (subset.every((s): s is CatalogSource => allowed.includes(s))) return subset;
}

async function multiLookup(
  media: "book" | "vinyl",
  code: string,
  sources: CatalogSource[],
  key: string,
  token: string,
  format: RecordFormat,
): Promise<LookupResult> {
  const results = await Promise.all(
    sources.map((source) => {
      switch (source) {
        case "Wikidata":
          return attempt("wikidata", source, () => queryWikidata(code, media === "vinyl"));
        case "Open Library":
          return attempt("book", source, () => queryBook(code));
        case "Discogs":
          return attempt("discogs", source, () => queryDiscogs(code, token, format));
        case "MusicBrainz":
          return attempt("vinyl", source, () => queryRecord(code, format));
        case "Google Books":
          return attempt("google", source, () => queryGoogleBooks(code, key));
        default:
          throw new Error("invalid source");
      }
    }),
  );
  const attempts = results.map((row) => row.attempt);
  const rows = results.flatMap((row) => row.choices);
  const choices = media === "book" ? rankBooks(rows) : rows;
  const candidate = choices[0];
  if (!candidate?.source) return { candidate: null, attempts };
  const source = candidate.source;
  // Keep each source's facts together. Never combine two editions into an invented release.
  if (choices.length > 1 || results.some((row) => row.ambiguous))
    return { candidate: null, source, choices, attempts };
  return { candidate, source, attempts };
}

// Separate from barcode lookup: a catalog number is sent only on an explicit
// search, never during an automatic scan or retry. No result proves a GTIN.
lookup.post(
  "/scan/discogs",
  bodyLimit({
    maxSize: 512,
    onError: (c) => c.json({ error: "invalid_input" }, 413),
  }),
  async (c) => {
    const body = /^application\/json(?:;|$)/i.test(c.req.header("Content-Type") ?? "")
      ? await c.req.json<unknown>().catch(() => null)
      : null;
    const format = record(body) && body.format === "cd" ? "cd" : "vinyl";
    const catalog =
      record(body) &&
      Object.keys(body).length === (format === "cd" ? 2 : 1) &&
      catalogNumber(body.catalog);
    const token = c.env?.DISCOGS_TOKEN?.trim();
    if (!catalog || !token) return c.json({ error: "invalid_input" }, 400);
    const result = await attempt("discogs", "Discogs", () =>
      queryDiscogsCatalog(catalog, token, format),
    );
    return c.json({
      candidate: null,
      attempts: [result.attempt],
      ...(result.choices.length ? { source: "Discogs", choices: result.choices } : {}),
    });
  },
);

lookup.post(
  "/scan/lookup",
  bodyLimit({
    maxSize: 1024,
    onError: (c) => c.json({ error: "invalid_input" }, 413),
  }),
  async (c) => {
    const body = /^application\/json(?:;|$)/i.test(c.req.header("Content-Type") ?? "")
      ? await c.req.json<unknown>().catch(() => null)
      : null;
    if (!record(body) || (body.multi !== true && Object.keys(body).length !== 1))
      return c.json({ error: "invalid_input" }, 400);
    const format = Object.hasOwn(body, "cd") ? "cd" : "vinyl";
    const media = Object.hasOwn(body, format) ? "vinyl" : "book";
    const code = media === "vinyl" ? vinylCode(body[format]) : isbn13(body.isbn);
    if (!code) return c.json({ error: "invalid_input" }, 400);
    if (body.multi === true) {
      const key = c.env?.GOOGLE_BOOKS_API?.trim() || "";
      const token = c.env?.DISCOGS_TOKEN?.trim() || "";
      const sources = selectedSources(
        body,
        media === "vinyl",
        Boolean(key),
        Boolean(token),
        format,
      );
      if (!sources) return c.json({ error: "invalid_input" }, 400);
      return c.json(await multiLookup(media, code, sources, key, token, format));
    }
    if (!reserve(media)) return c.json({ error: "unavailable" }, 503);
    try {
      return c.json(media === "vinyl" ? await queryRecord(code, format) : await queryBook(code));
    } catch {
      return c.json({ error: "unavailable" }, 503);
    }
  },
);
