import { type Book, type BookInput, bookStatuses, bookTextLimits } from "../shared/books.ts";

import { matchesCode } from "../shared/search.ts";

export const statusNames = { owned: "已入库", preorder: "在途", wishlist: "心愿单" };

export type Session = { csrfToken: string; signal: AbortSignal };

export function copyBook(book: Book): BookInput {
  const {
    title,
    creator,
    original_title,
    aliases,
    publisher_or_label,
    region,
    language,
    identifier_value,
    edition_note,
    release_year,
  } = book;
  return {
    title,
    creator,
    original_title,
    aliases,
    publisher_or_label,
    region,
    language,
    identifier_value,
    edition_note,
    release_year,
    status: "owned",
  };
}

export async function requestBooks(
  session: Session,
  options?: { method: "PATCH" | "DELETE" | "POST"; id?: string; body: object },
) {
  const url = !options
    ? "/api/admin/index"
    : `/api/admin/items${options.id ? `/${encodeURIComponent(options.id)}` : ""}`;
  return fetch(url, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([session.signal, AbortSignal.timeout(15000)]),
    ...(options && {
      method: options.method,
      headers: { "Content-Type": "application/json", "X-CSRF-Token": session.csrfToken },
      body: JSON.stringify(options.body),
    }),
  });
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

// An incomplete index must not turn into a false negative or an unsafe edit.
export function indexBooks(items: unknown): Book[] {
  if (
    !Array.isArray(items) ||
    !items.every(
      (book) =>
        book &&
        typeof book.id === "string" &&
        book.id &&
        typeof book.title === "string" &&
        book.title.trim() &&
        book.media_type === "book" &&
        bookStatuses.includes(book.status) &&
        (book.visibility === "private" || book.visibility === "public") &&
        Number.isSafeInteger(book.revision) &&
        book.revision > 0 &&
        (book.release_year === null || Number.isInteger(book.release_year)) &&
        (book.identifier_norm === null || typeof book.identifier_norm === "string") &&
        typeof book.signer_editable === "boolean" &&
        isStringList(book.signer_names) &&
        (book.inscriptions === undefined || isStringList(book.inscriptions)) &&
        Object.keys(bookTextLimits).every(
          (name) =>
            (name === "aliases" && book[name] === undefined) ||
            book[name] === null ||
            typeof book[name] === "string",
        ),
    )
  )
    throw new Error("Invalid book index");
  return items;
}

// Split the ranked results before filtering or paging. A copy on a later
// page still counts, and a version from another ISBN never inflates ownership.
export function groupMatches(books: Book[], query: string) {
  if (!books[0] || !matchesCode(books[0], query)) return [{ heading: "", books }];
  const next = books.findIndex((book) => !matchesCode(book, query));
  return [
    { heading: "同码藏书", books: next < 0 ? books : books.slice(0, next) },
    { heading: "其他版本", books: next < 0 ? [] : books.slice(next) },
  ];
}
