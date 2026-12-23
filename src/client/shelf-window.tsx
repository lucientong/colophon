import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { mediaNames } from "../shared/media.ts";
import { label } from "./exhibition.tsx";
import type { PublicBook } from "./public-books.ts";
import { PublicCover } from "./public-cover.tsx";
import { mixedShelf, rowStart, shelfLayout, shelfWindow } from "./shelf-layout.ts";

const words =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("zh", { granularity: "word" })
    : undefined;

function catalogTitle(title: string) {
  if (!words) return title;
  return Array.from(words.segment(title), ({ segment, index }) =>
    /^[\p{Script=Han}]{2,4}$/u.test(segment) ? (
      <span className="keep-word" key={index}>
        {segment}
      </span>
    ) : (
      segment
    ),
  );
}

function byline(book: PublicBook, mixed: boolean) {
  const { media_type: type = "book", metadata: m, publisher_or_label: label, creator } = book;
  const attribution = {
    book: [creator || label],
    vinyl: [creator, label],
    game: [m?.platform, creator || label],
    figure: [m?.ip, m?.manufacturer || label, m?.line, creator],
    model_kit: [
      [m?.grade, m?.scale].filter(Boolean).join(" "),
      m?.series,
      m?.manufacturer || label,
    ],
    gacha: [m?.ip, label, m?.wave],
    other: [creator || label],
  };
  return [
    ...new Set(
      [
        mixed && mediaNames[type],
        ...attribution[type],
        book.edition_note || book.release_year,
      ].filter(Boolean),
    ),
  ].join(" · ");
}

type Props = {
  books: PublicBook[];
  current: number;
  catalog: boolean;
  mixed: boolean;
  dialog: boolean;
  open: (id: string) => void;
};

export function ShelfWindow({ books, current, catalog, mixed, dialog, open }: Props) {
  const initial = useRef(current);
  const grid = useRef<HTMLUListElement>(null);
  const objects = useMemo(
    () => books.some((book) => (book.media_type ?? "book") !== "book"),
    [books],
  );
  const [layout, setLayout] = useState<{
    slots: ReturnType<typeof shelfLayout>;
    pitch: number;
  }>();
  const [range, setRange] = useState({ first: 0, last: 0 });
  const [focused, setFocused] = useState<number>();
  const pending = useRef<number | undefined>(undefined);
  const anchor = useRef<{ index: number; offset: number } | undefined>(undefined);

  useLayoutEffect(() => {
    const node = grid.current;
    if (!node) return;
    let width = 0;
    let pitch = 0;
    let columns = 0;
    let slots: ReturnType<typeof shelfLayout> = [];
    function measure() {
      if (!node) return;
      const css = getComputedStyle(node);
      const tracks = css.gridTemplateColumns.split(" ");
      const count = catalog ? tracks.length : 0;
      const size = node.getBoundingClientRect().width;
      // Catalog auto rows reserve three title lines and two attribution lines.
      const step =
        parseFloat(css.gridAutoRows) + (catalog ? parseFloat(tracks[0] ?? "") / 0.76 : 0);
      if (size === width && step === pitch && columns === count) return;
      const top = node.getBoundingClientRect().top;
      if (pitch && top < 0) {
        const index = Math.min(slots.length - 1, rowStart(slots, Math.floor(-top / pitch)));
        anchor.current = { index, offset: top + (slots[index]?.row ?? 0) * pitch };
      } else if (initial.current && slots.length === 0 && books[initial.current]) {
        anchor.current = { index: initial.current, offset: 0 };
      }
      initial.current = 0;
      width = size;
      pitch = step;
      columns = count;
      slots =
        objects && !catalog ? mixedShelf(books, width, pitch) : shelfLayout(books, width, columns);
      setLayout({ slots, pitch });
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [books, catalog, objects]);

  useLayoutEffect(() => {
    const node = grid.current;
    if (!node || !layout) return;
    const { pitch, slots } = layout;
    const target = anchor.current;
    anchor.current = undefined;
    const slot = target && slots[target.index];
    if (slot) {
      const y = node.getBoundingClientRect().top + slot.row * pitch;
      if (target.offset || y < 0 || y + pitch > window.innerHeight)
        window.scrollBy(0, y - target.offset);
    }
    function update() {
      if (!node) return;
      const offset = -node.getBoundingClientRect().top;
      const first = Math.floor(offset / pitch);
      const last = Math.floor((offset + window.innerHeight) / pitch);
      setRange((old) => (old.first === first && old.last === last ? old : { first, last }));
    }
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [layout]);

  // A native dialog moves focus away from its trigger. Keep the trigger
  // mounted through the closing commit, even after a viewport rotation.
  useLayoutEffect(() => {
    if (dialog) setFocused(current);
  }, [dialog, current]);

  useLayoutEffect(() => {
    if (focused === undefined || pending.current !== focused) return;
    const item = grid.current?.querySelector<HTMLElement>(
      `[data-index="${pending.current}"] button`,
    );
    if (item) {
      pending.current = undefined;
      item.focus({ preventScroll: true });
      item.scrollIntoView({ block: "nearest" });
    }
  }, [focused]);

  const pitch = layout?.pitch ?? 0;
  const slots = layout?.slots ?? [];
  const shown = shelfWindow(slots, range.first, range.last, dialog ? current : focused);
  return (
    <div className={catalog ? "catalog-window" : "study-shelves"} data-mixed={objects}>
      <ul
        className="shelf-window"
        ref={grid}
        style={{ height: ((slots.at(-1)?.row ?? -1) + 1) * pitch }}
      >
        {shown.map((index) => {
          const book = books[index];
          const slot = slots[index];
          if (!book || !slot) return null;
          const { spine } = slot;
          const subtitle = catalog ? byline(book, mixed) : "";
          return (
            <li
              key={book.id}
              className="shelf-slot"
              data-index={index}
              data-depth={index % 4}
              aria-setsize={books.length}
              aria-posinset={index + 1}
              style={{
                top: slot.row * pitch,
                left: slot.left,
                width: slot.width,
                gridColumn: slot.column && `${slot.column} / span 1`,
              }}
            >
              <button
                type="button"
                aria-haspopup="dialog"
                aria-current={current === index}
                className={catalog ? undefined : spine ? "study-spine" : "study-feature"}
                aria-label={catalog ? undefined : label(book)}
                title={catalog ? [book.title, subtitle].filter(Boolean).join(" · ") : label(book)}
                data-cloth={spine && slot.shade}
                style={spine && { height: spine.height, width: spine.width }}
                onKeyDown={(event) => {
                  if (event.altKey || event.ctrlKey || event.metaKey) return;
                  let next: number;
                  if (event.key === "Home") next = 0;
                  else if (event.key === "End") next = books.length - 1;
                  else if (event.key === "Tab") next = index + (event.shiftKey ? -1 : 1);
                  else return;
                  if (!books[next] || next === index) return;
                  event.preventDefault();
                  pending.current = next;
                  setFocused(next);
                }}
                onFocus={() => setFocused(index)}
                onBlur={() => {
                  if (!dialog) setFocused((old) => (old === index ? undefined : old));
                }}
                onClick={(event) => {
                  event.currentTarget.focus({ preventScroll: true });
                  open(book.id);
                }}
              >
                {spine ? (
                  <span data-long={Array.from(book.title).length > 7}>{book.title}</span>
                ) : catalog ? (
                  <span className="catalog-art">
                    <PublicCover book={book} shade={slot.shade} />
                  </span>
                ) : (
                  <PublicCover book={book} shade={slot.shade} />
                )}
                {!catalog && book.cover_id && book.media_type && book.media_type !== "book" && (
                  <span className="study-object-label">
                    {mediaNames[book.media_type]} · {book.title}
                  </span>
                )}
                {book.has_signed && <span className="library-seal">亲签</span>}
                {catalog && (
                  <>
                    <strong>{catalogTitle(book.title)}</strong>
                    <span className="library-byline">{subtitle}</span>
                  </>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
