import { bookTextLimits } from "../shared/books.ts";
import type { LookupCandidate, LookupResult } from "../shared/lookup.ts";
import { record } from "../shared/media.ts";
import { fetchCatalog, plain, vinylCode } from "./lookup-source.ts";

const source = "Discogs";

// Search also returns matrix numbers, rights societies and catalog numbers
// under "barcode". Only a full equivalent GTIN on a vinyl release counts.
function match(row: unknown, code: string): LookupCandidate | undefined {
  if (
    !record(row) ||
    row.type !== "release" ||
    !Number.isSafeInteger(row.id) ||
    Number(row.id) < 1 ||
    !Array.isArray(row.format) ||
    !row.format.includes("Vinyl") ||
    !Array.isArray(row.barcode)
  )
    return;
  const codes = row.barcode
    .map((value) =>
      typeof value === "string" ? vinylCode(value.replace(/[\s-]/g, "")) : undefined,
    )
    .filter(Boolean);
  if (!codes.includes(code) || codes.some((v) => v !== code)) return;
  const text = plain(row.title, 610);
  if (!text) return;
  const parts = text.split(" - ");
  const creator = parts.length === 2 ? plain(parts[0], bookTextLimits.creator) : null;
  const title = plain(creator ? parts[1] : text, bookTextLimits.title);
  if (!title) return;
  return {
    title,
    creator,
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

export async function queryDiscogs(code: string, token: string): Promise<LookupResult> {
  if (!token || vinylCode(code) !== code) throw new Error("invalid input");
  const data = await fetchCatalog(
    "https://api.discogs.com/database/search?type=release&format=Vinyl&barcode=" +
      code +
      "&per_page=10",
    {
      Accept: "application/json",
      "User-Agent": "Colophon/1.0 +https://colophon.dkbirdo.com",
      Authorization: `Discogs token=${token}`,
    },
  );
  if (
    !record(data) ||
    !Array.isArray(data.results) ||
    data.results.length > 10 ||
    !record(data.pagination) ||
    !Number.isSafeInteger(data.pagination.items) ||
    Number(data.pagination.items) < data.results.length
  )
    throw new Error("invalid response");
  const choices = data.results.flatMap((row) => match(row, code) ?? []);
  if (!choices[0]) return { candidate: null };
  if (data.pagination.items !== 1) return { source, candidate: null, choices };
  return { source, candidate: choices[0] };
}
