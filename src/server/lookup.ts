import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { bookTextLimits, parseIdentifier } from "../shared/books.ts";
import type { LookupCandidate, LookupResult } from "../shared/lookup.ts";

function isbn13(value: unknown) {
  if (typeof value !== "string" || value.length > bookTextLimits.identifier_value) return;
  const { type, normalized } = parseIdentifier(value);
  if (type === "ISBN10" || type === "ISBN13") return normalized;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function plain(value: unknown, limit: number) {
  if (typeof value !== "string" || value.length > limit || /[<>]|:\/\//.test(value)) return null;
  return value.trim() || null;
}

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
  const response = await fetch(
    `https://openlibrary.org/api/books?bibkeys=${key}&jscmd=data&format=json`,
    {
      headers: { "User-Agent": "Colophon/0.1", Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    },
  );
  if (response.status !== 200 || response.redirected) throw new Error("unavailable");
  const data: unknown = await response.json();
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

// A record may carry a 978 ISBN. Match its digits independently of the selected medium.
function vinylCode(value: unknown) {
  if (typeof value !== "string" || !/^\d{12,13}$/.test(value) || /^0+$/.test(value)) return;
  const parsed = parseIdentifier(value.padStart(13, "0"));
  return parsed.type ? parsed.normalized : undefined;
}

function vinylCandidate(
  release: Record<string, unknown>,
  code: string,
): LookupCandidate | undefined {
  const title = plain(release.title, bookTextLimits.title);
  if (!title || vinylCode(release.barcode) !== code || !Array.isArray(release.media)) return;
  const formats = release.media
    .filter(record)
    .map((m) => plain(m.format, 32))
    .filter((f): f is string => !!f && /^(?:(?:7|10|12)" )?Vinyl$/i.test(f));
  if (!formats.length) return;
  const credits = release["artist-credit"];
  const labels = release["label-info"];
  const info = Array.isArray(labels) ? labels.filter(record) : [];
  const catalog = info.map((l) => plain(l["catalog-number"], 80)).filter(Boolean);
  const year =
    typeof release.date === "string" && release.date.match(/^([1-9]\d{3})(?:-\d{2}){0,2}$/);
  return {
    title,
    creator: names(
      Array.isArray(credits) ? credits.filter(record).map((a) => (a.name ? a : a.artist)) : [],
      bookTextLimits.creator,
    ),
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

async function queryVinyl(code: string): Promise<LookupResult> {
  const response = await fetch(
    `https://musicbrainz.org/ws/2/release/?query=barcode:${code}&fmt=json&limit=5`,
    {
      headers: {
        "User-Agent": "Colophon/0.1 ( https://colophon.dkbirdo.com )",
        Accept: "application/json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    },
  );
  if (response.status !== 200 || response.redirected) throw new Error("unavailable");
  const data: unknown = await response.json();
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
    const candidate = vinylCandidate(release, code);
    if (candidate) distinct.set(JSON.stringify(candidate), candidate);
  }
  const choices = [...distinct.values()];
  const candidate = choices[0];
  if (!candidate) return { candidate: null };
  // A matching release among multiple results still needs explicit confirmation.
  if (data.count > 1) return { source: "MusicBrainz", candidate: null, choices };
  return { source: "MusicBrainz", candidate };
}

export const lookup = new Hono();
// Per-isolate courtesy throttle for occasional single-owner requests.
const nextRequest = { book: 0, vinyl: 0 };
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
    if (!record(body) || Object.keys(body).length !== 1)
      return c.json({ error: "invalid_input" }, 400);
    const media = Object.hasOwn(body, "vinyl") ? "vinyl" : "book";
    const code = media === "vinyl" ? vinylCode(body.vinyl) : isbn13(body.isbn);
    if (!code) return c.json({ error: "invalid_input" }, 400);
    if (Date.now() < nextRequest[media]) return c.json({ error: "unavailable" }, 503);
    nextRequest[media] = Date.now() + 1100;
    try {
      return c.json(media === "vinyl" ? await queryVinyl(code) : await queryBook(code));
    } catch {
      return c.json({ error: "unavailable" }, 503);
    }
  },
);
