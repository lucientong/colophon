import type { PublicBook } from "./public-books.ts";

export function spineStyle(title: string) {
  let seed = 0;
  for (const char of title) seed = (seed * 31 + char.charCodeAt(0)) >>> 0;
  return { height: 180 + (seed % 47), width: 45 + (seed % 16), shade: seed % 6 };
}

type Item = Pick<PublicBook, "title" | "spine_id" | "cover_id" | "media_type" | "metadata">;

export function clothShades(books: Item[]) {
  let previous = -1;
  const shades = books.map(({ title }) => {
    const shade = spineStyle(title).shade;
    previous = shade === previous ? (shade + 1) % 6 : shade;
    return previous;
  });
  // The desk carousel also places the last and first covers side by side.
  const first = shades[0];
  if (first !== undefined && shades.length > 2 && shades.at(-1) === first) {
    const next = (first + 1) % 6;
    shades[shades.length - 1] = next === shades.at(-2) ? (next + 1) % 6 : next;
  }
  return shades;
}

const lp = 1.04;

function aspect(book: Item) {
  if (book.media_type !== "vinyl") return 0.76;
  // Reserve physical CD width in the wall layout rather than a full 12" slot.
  if (book.metadata?.format === "cd")
    return lp * 0.7 * (book.metadata.packaging === "纸套" ? 1 : 1.08);
  const inches = book.metadata?.size?.trim();
  if (/^7\b/.test(inches ?? "")) return 0.72;
  if (/^10\b/.test(inches ?? "")) return 0.9;
  return lp;
}

// Size each mixed row as a group so LPs and hardbacks share a common scale.
// Leave room for side edges and allow two jackets abreast on narrow screens.
export function mixedShelf(books: Item[], width: number, pitch: number) {
  const slots: { row: number; left: number; width: number; shade: number }[] = [];
  if (width <= 20 || pitch <= 68) return slots;
  const shades = clothShades(books);
  const gap = 10;
  const ideal = Math.min(pitch - 68, (width - 2 * gap) / (lp + 0.76));
  const minimum = Math.min(ideal * 0.9, (width - gap * 2) / (2 * lp));
  let start = 0;
  let row = 0;
  while (start < books.length) {
    const first = books[start];
    if (!first) break;
    let end = start + 1;
    let sum = aspect(first);
    while (end < books.length) {
      const book = books[end];
      if (!book) break;
      const next = sum + aspect(book);
      if (next * minimum + gap * (end - start + 1) > width) break;
      sum = next;
      end++;
    }
    const scale = Math.min(ideal, (width - gap * (end - start)) / sum);
    let left = gap / 2;
    for (let index = start; index < end; index++) {
      const book = books[index];
      if (!book) break;
      const size = scale * aspect(book);
      slots.push({ row, left, width: size, shade: shades[index] ?? 0 });
      left += size + gap;
    }
    start = end;
    row++;
  }
  return slots;
}

// Grid tracks come from CSS. In a book-only wall, pack variable-width spines
// and the occasional face-out volume in reading order.
export function shelfLayout(books: Item[], width: number, columns: number): Slots {
  const shades = clothShades(books);
  let used = 0;
  let row = 0;
  return books.map((book, index) => {
    const shade = shades[index];
    if (columns) return { shade, row: Math.floor(index / columns), column: (index % columns) + 1 };
    const spine = book.spine_id || (index && !book.cover_id) ? spineStyle(book.title) : undefined;
    const size = spine?.width ?? 175;
    if (used && used + size > width) {
      used = 0;
      row++;
    }
    const left = used;
    used += size;
    return { row, left, spine, shade };
  });
}

export type Slots = {
  row: number;
  column?: number;
  left?: number;
  width?: number;
  shade?: number;
  spine?: ReturnType<typeof spineStyle>;
}[];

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
