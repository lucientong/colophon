import { bookTextLimits } from "../shared/books.ts";
import type { LookupCandidate, LookupResult } from "../shared/lookup.ts";
import { rankBooks } from "../shared/lookup.ts";
import { record } from "../shared/media.ts";
import { fetchCatalog, isbn13, plain } from "./lookup-source.ts";

const source = "Google Books";

function volume(row: unknown, code: string): LookupCandidate | undefined {
  if (!record(row) || !record(row.volumeInfo)) throw new Error("invalid volume");
  const info = row.volumeInfo;
  const title = plain(info.title, bookTextLimits.title);
  if (!title) return;
  const identifiers = info.industryIdentifiers ?? [];
  if (!Array.isArray(identifiers)) throw new Error("invalid identifiers");
  let exact = false;
  for (const id of identifiers) {
    if (!record(id)) throw new Error("invalid identifier");
    if (id.type !== "ISBN_10" && id.type !== "ISBN_13") continue;
    // A volume with a conflicting ISBN can never lend fields to this edition.
    if (isbn13(id.identifier) !== code) return;
    exact = true;
  }
  const year =
    typeof info.publishedDate === "string" &&
    info.publishedDate.match(/^([1-9]\d{3})(?:-\d{2}){0,2}$/);
  const authors =
    Array.isArray(info.authors) && info.authors.every((v) => typeof v === "string")
      ? info.authors.join("、")
      : null;
  return {
    title,
    creator: plain(authors, bookTextLimits.creator),
    publisher_or_label: plain(info.publisher, bookTextLimits.publisher_or_label),
    release_year: year ? Number(year[1]) : null,
    ...(!exact ? { weak: true } : {}),
    ...(typeof row.id === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(row.id)
      ? { sourceUrl: `https://books.google.com/books?id=${row.id}` }
      : {}),
  };
}

export async function queryGoogleBooks(code: string, apiKey: string): Promise<LookupResult> {
  if (isbn13(code) !== code || !apiKey.trim()) throw new Error("invalid lookup");
  const params = new URLSearchParams({
    q: `isbn:${code}`,
    maxResults: "10",
    fields:
      "totalItems,items(id,volumeInfo(title,authors,publisher,publishedDate,industryIdentifiers))",
  });
  const data = await fetchCatalog(`https://www.googleapis.com/books/v1/volumes?${params}`, {
    Accept: "application/json",
    "X-Goog-Api-Key": apiKey.trim(),
  });
  if (
    !record(data) ||
    "error" in data ||
    typeof data.totalItems !== "number" ||
    !Number.isSafeInteger(data.totalItems) ||
    data.totalItems < 0
  )
    throw new Error("invalid response");
  const items = data.items ?? [];
  if (
    !Array.isArray(items) ||
    items.length > 10 ||
    items.length > data.totalItems ||
    (data.totalItems > 0 && !items.length)
  )
    throw new Error("invalid items");
  const choices = rankBooks(items.map((row) => volume(row, code)).filter((v) => v !== undefined));
  const candidate = choices[0];
  if (!candidate) return { candidate: null };
  // ISBN searches sometimes return a library's local identifier only.
  if (candidate.weak || data.totalItems > 1) return { source, candidate: null, choices };
  return { source, candidate };
}
