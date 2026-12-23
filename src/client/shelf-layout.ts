import type { PublicBook } from "./public-books.ts";

export function spineStyle(title: string) {
  let seed = 0;
  for (const char of title) seed = (seed * 31 + char.charCodeAt(0)) >>> 0;
  return { height: 180 + (seed % 47), width: 45 + (seed % 16), shade: seed % 6 };
}

type Item = Pick<PublicBook, "title" | "cover_id">;

// Grid tracks come from CSS. In a book-only wall, pack variable-width spines
// and the occasional face-out volume in reading order.
export function shelfLayout(books: Item[], width: number, columns: number) {
  let used = 0;
  let row = 0;
  return books.map((book, index) => {
    if (columns) return { row: Math.floor(index / columns), column: (index % columns) + 1 };
    const spine = index && !book.cover_id ? spineStyle(book.title) : undefined;
    const size = spine?.width ?? 175;
    if (used && used + size > width) {
      used = 0;
      row++;
    }
    const left = used;
    used += size;
    return { row, left, spine };
  });
}

export type Slots = ReturnType<typeof shelfLayout>;

// Binary search keeps scroll work independent of the number of preceding shelves.
export function rowStart(slots: Slots, row: number) {
  let lo = 0;
  let hi = slots.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((slots[mid]?.row ?? 0) < row) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function shelfWindow(slots: Slots, first: number, last: number, pinned?: number) {
  const start = rowStart(slots, first - 1);
  const end = rowStart(slots, last + 2);
  const indices = Array.from({ length: end - start }, (_, i) => start + i);
  // Keep a focused button connected, even when a dialog covers the shelf.
  if (pinned !== undefined && slots[pinned]) {
    if (pinned < start) indices.unshift(pinned);
    if (pinned >= end) indices.push(pinned);
  }
  return indices;
}
