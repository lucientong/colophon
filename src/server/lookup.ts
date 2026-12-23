import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { bookTextLimits, parseIdentifier } from "../shared/books.ts";
import type { LookupResult } from "../shared/lookup.ts";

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

async function query(isbn: string): Promise<LookupResult> {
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
  if (!record(data)) throw new Error("invalid response");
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

export const lookup = new Hono();
// Per-isolate courtesy throttle for occasional single-owner requests.
let nextRequest = 0;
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
    const isbn = record(body) && Object.keys(body).length === 1 && isbn13(body.isbn);
    if (!isbn) return c.json({ error: "invalid_input" }, 400);
    if (Date.now() < nextRequest) return c.json({ error: "unavailable" }, 503);
    nextRequest = Date.now() + 1000;
    try {
      return c.json(await query(isbn));
    } catch {
      return c.json({ error: "unavailable" }, 503);
    }
  },
);
