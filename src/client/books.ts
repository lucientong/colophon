import type { Book, BookInput } from "../shared/books.ts";

export const statusNames = { owned: "已入库", preorder: "在途", wishlist: "心愿单" };

export type Session = { csrfToken: string; signal: AbortSignal };

export function copyBook(book: Book): BookInput {
  const {
    title,
    creator,
    original_title,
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
  const url = `/api/admin/items${options?.id ? `/${encodeURIComponent(options.id)}` : ""}`;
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
