import Fuse from "fuse.js";
import { type Book, isFormer, normalizeIdentifier } from "./books.ts";
import { kitStatuses, kitTechniques, mediaKeywords } from "./media.ts";

function fold(text: string) {
  return text.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, "");
}

// Credit searches allow full-width characters, dash variants and joined spellings.
export function artistKey(value: string) {
  return fold(value).replace(/[\p{Pd}−]/gu, "");
}

// Only numeric barcodes can drop separators. Never fuzzy-match an identifier.
function code(text: string) {
  const normalized = normalizeIdentifier(text);
  const digits = normalized.replace(/[\s\u2010-\u2015-]/g, "");
  return /^\d+X?$/.test(digits) ? digits : normalized;
}

function bookCode(book: Book) {
  return code(book.identifier_norm || book.identifier_value || "");
}

export function kitNumber(book: Book) {
  return book.media_type === "model_kit" && book.metadata?.kit_type === "lego"
    ? fold(book.metadata.set_number ?? "")
    : "";
}

export function matchesCode(book: Book, query: string) {
  const key = code(query);
  return !!key && (key === bookCode(book) || kitNumber(book) === fold(query));
}

function indexBook(book: Book) {
  const titles = [book.title, book.original_title ?? "", ...(book.aliases ?? "").split(/[,，]/)]
    .map(fold)
    .filter(Boolean);
  const creator = fold(book.creator ?? "");
  const signers = book.signer_names.length ? book.signer_names : [book.signer_name ?? ""];
  const artists =
    book.media_type === "vinyl"
      ? [
          creator,
          book.metadata?.artist_credit ?? "",
          ...(book.metadata?.artist_aliases ?? "").split(/[,，]/),
        ]
          .map(artistKey)
          .filter(Boolean)
      : [];
  const people = [creator, ...artists, ...signers.map(fold)].filter(Boolean);
  const publisher = fold(book.publisher_or_label ?? "");
  const fields = [
    ...titles,
    ...people,
    publisher,
    ...[
      book.identifier_value,
      book.edition_note,
      book.region,
      book.language,
      book.release_year?.toString(),
      book.notes,
      book.lifecycle?.borrower,
      book.lifecycle?.recipient,
      book.lifecycle?.memo,
      book.shelf_location,
      book.shelf_slot_code,
      book.shelf_slot_name,
      ...(book.tags ?? []),
      ...mediaKeywords(book.media_type, book.metadata),
      ...Object.values(book.metadata ?? {}).filter((v): v is string => typeof v === "string"),
      book.metadata?.build_status ? kitStatuses[book.metadata.build_status] : "",
      ...(book.metadata?.techniques ?? []).map((key) => kitTechniques[key]),
      ...(book.metadata?.variants ?? []).map((row) => row.name),
      ...(book.inscriptions ?? []),
    ].map((value) => fold(value ?? "")),
  ];
  const subject = book.media_type === "model_kit" ? fold(book.metadata?.subject ?? "") : "";
  return {
    book,
    code: bookCode(book),
    setNumber: kitNumber(book),
    theme: book.metadata?.kit_type === "lego" ? fold(book.metadata.series ?? "") : "",
    titles,
    creator,
    artists,
    people,
    publisher,
    fields,
    subject,
  };
}

// Preserve relevance within each group and keep exact codes ahead of other versions.
export function currentFirst(items: Book[]) {
  return items.sort((a, b) => Number(isFormer(a.status)) - Number(isFormer(b.status)));
}

// Build once per authorized snapshot. The caller discards the closure on logout.
export function createBookSearch(books: Book[]) {
  const rows = books.map(indexBook);
  const fuzzy = new Fuse(rows, {
    keys: ["titles", "people", "publisher"],
    threshold: 0.25,
    ignoreLocation: true,
  });
  return (query: string): Book[] => {
    const text = fold(query);
    if (!text) return books;
    const key = code(query);
    const copies = rows.filter((row) => row.code === key || row.setNumber === text);
    if (copies.length) {
      // A second box may have a regional barcode or just the set number.
      const numbers = new Set(copies.map((copy) => copy.setNumber).filter(Boolean));
      if (numbers.size)
        copies.push(
          ...rows.filter(
            (row) => row.code !== key && row.setNumber !== text && numbers.has(row.setNumber),
          ),
        );
      const matched = new Set(copies);
      // A shared title alone is weak evidence if both authors are known and disagree.
      const versions = rows.filter(
        (row) =>
          !matched.has(row) &&
          copies.some(
            (copy) =>
              copy.book.media_type === row.book.media_type &&
              (copy.book.metadata?.kit_type === "lego" || row.book.metadata?.kit_type === "lego"
                ? !!copy.theme && copy.theme === row.theme
                : copy.subject && row.subject
                  ? copy.subject === row.subject
                  : (!copy.creator || !row.creator || copy.creator === row.creator) &&
                    row.titles.some((title) => copy.titles.includes(title))),
          ),
      );
      return [
        ...currentFirst(copies.map((row) => row.book)),
        ...currentFirst(versions.map((row) => row.book)),
      ];
    }

    const terms = query.trim().split(/\s+/).map(fold).filter(Boolean);
    const artist = artistKey(query);
    const numeric = /^\d+X?$/.test(key);
    if (numeric && key.length >= 10)
      return currentFirst(
        rows
          .filter(({ book }) =>
            [
              book.metadata?.jan_code,
              book.metadata?.discogs_id,
              book.metadata?.igdb_id,
              book.shelf_slot_code,
              book.shelf_slot_name,
            ].some((value) => value && code(value) === key),
          )
          .map((row) => row.book),
      );
    const exact: Book[] = [];
    const partial: Book[] = [];
    const other: Book[] = [];
    for (const row of rows) {
      if (row.titles.includes(text)) exact.push(row.book);
      else if (row.titles.some((title) => title.includes(text))) partial.push(row.book);
      else if (
        numeric
          ? row.code.includes(key) || row.fields.some((field) => field.includes(text))
          : (!!artist && row.artists.includes(artist)) ||
            (terms.length > 0 &&
              terms.every((term) => row.fields.some((field) => field.includes(term))))
      )
        other.push(row.book);
    }
    if (exact.length || partial.length || other.length)
      return currentFirst([...exact, ...partial, ...other]);

    // Short names, numbers and long multi-part queries should not yield near misses.
    if (text.length < 4 || text.length > 32 || !/^\p{L}+$/u.test(text)) return [];
    return currentFirst(fuzzy.search(text).map((result) => result.item.book));
  };
}
