import type { PublicDetail } from "./public-books.ts";

export function editionRows(book: PublicDetail) {
  const names = book.has_signed
    ? book.signatures.map(({ signer_name }) => signer_name.trim()).filter(Boolean)
    : [];
  const rows: [string, string | number | null][] = [
    ["作者", book.creator],
    ["出版社", book.publisher_or_label],
    ["年份", book.release_year],
    ["版本", book.edition_note],
    ["地区", book.region],
    ["语言", book.language],
    ["亲签", names.join("、")],
  ];
  return rows.filter(([, value]) => value !== null && String(value).trim());
}

export function swipePage(dx: number, dy: number) {
  if (Math.abs(dx) < 44 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
  return dx > 0 ? "plate" : "edition";
}
