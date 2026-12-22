import { useRef } from "react";
import { mediaNames } from "../shared/media.ts";
import { adjacentBook, swipeStep } from "./exhibition-state.ts";
import type { PublicBook } from "./public-books.ts";
import { PublicCover } from "./public-cover.tsx";
import { StudyScene } from "./study-scene.tsx";
import "./exhibition.css";

type Props = {
  books: PublicBook[];
  current: number;
  pick: (id: string) => void;
  open: (id: string) => void;
};

export function EmptyStudy() {
  return (
    <StudyScene>
      <div className="study-plate">
        <i lang="la">EX LIBRIS</i>
        <img src="/seal.svg" alt="" width="40" height="40" />
        <strong>藏 印</strong>
        <small>Colophon</small>
      </div>
    </StudyScene>
  );
}

function label(book: PublicBook) {
  return [
    book.media_type && book.media_type !== "book" && mediaNames[book.media_type],
    book.title,
    book.creator,
    book.edition_note || book.release_year,
    book.has_signed && "亲签",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function Desk({ books, current, pick, open }: Props) {
  const start = useRef<React.Touch | undefined>(undefined);
  const swiped = useRef(false);
  const book = books[current];
  if (!book) return <StudyScene>{null}</StudyScene>;
  const mixed = books.some((b) => b.media_type && b.media_type !== "book");
  const count = books.length;
  function adjacent(step: number) {
    return adjacentBook(books, current, step);
  }
  function move(step: number) {
    const next = adjacent(step);
    if (next) pick(next.id);
  }
  return (
    <>
      <StudyScene>
        <div
          className="study-display"
          onTouchStart={(event) => {
            start.current = event.touches.length === 1 ? event.touches[0] : undefined;
            swiped.current = false;
          }}
          onTouchEnd={(event) => {
            const first = start.current;
            start.current = undefined;
            const last = event.changedTouches[0];
            if (!first || !last || count < 2) return;
            const step = swipeStep(last.clientX - first.clientX, last.clientY - first.clientY);
            if (step) {
              swiped.current = true;
              move(step);
            }
          }}
          onClickCapture={(event) => {
            if (event.detail && swiped.current) event.stopPropagation();
          }}
          onPointerDown={() => {
            swiped.current = false;
          }}
        >
          {[-1, 0, 1].map((step) => {
            const item = adjacent(step);
            if (!item || (step && count < 2) || (count === 2 && step === 1)) return null;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={step === 0}
                data-side={step}
                className="study-volume"
                aria-label={
                  step
                    ? `移至中央 · ${label(item)}`
                    : `${item.media_type && item.media_type !== "book" ? "查看" : "翻开"} · ${label(item)}`
                }
                aria-haspopup={!step && "dialog"}
                onClick={(e) => {
                  if (step) pick(item.id);
                  else {
                    e.currentTarget.focus({ preventScroll: true });
                    open(item.id);
                  }
                }}
              >
                <PublicCover book={item} />
                {item.has_signed && <span className="library-seal">亲签</span>}
              </button>
            );
          })}
        </div>
      </StudyScene>
      <div className="study-caption">
        {count > 1 && (
          <button type="button" aria-label={mixed ? "上一件" : "上一本"} onClick={() => move(-1)}>
            ‹
          </button>
        )}
        <div role="status">
          <small>
            {current + 1} / {count} {mixed && mediaNames[book.media_type ?? "book"]}
          </small>
          <h2>{book.title}</h2>
          <p>
            {[book.creator, book.edition_note || book.release_year].filter(Boolean).join(" · ")}
          </p>
          <button
            type="button"
            className="study-open"
            aria-haspopup="dialog"
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              open(book.id);
            }}
          >
            {book.media_type && book.media_type !== "book" ? "查看详情" : "查看版本"}
          </button>
        </div>
        {count > 1 && (
          <button type="button" aria-label={mixed ? "下一件" : "下一本"} onClick={() => move(1)}>
            ›
          </button>
        )}
      </div>
    </>
  );
}

export function BookWall({ books, current, open }: Props) {
  const mixed = books.some((book) => (book.media_type ?? "book") !== "book");
  return (
    <div className="study-shelves" data-mixed={mixed}>
      {books.map((book, i) => {
        // Keep the face-out slot fixed so selecting a spine never reflows the rows.
        const featured = mixed || i === 0 || !!book.cover_id;
        const seed = Array.from(book.title).reduce(
          (value, char) => (value * 31 + char.charCodeAt(0)) >>> 0,
          0,
        );
        return (
          <button
            type="button"
            key={book.id}
            aria-haspopup="dialog"
            className={featured ? "study-feature" : "study-spine"}
            aria-current={i === current}
            title={label(book)}
            aria-label={label(book)}
            data-cloth={seed % 6}
            style={
              featured
                ? undefined
                : {
                    height: 180 + (seed % 47),
                    marginTop: 67 - (seed % 47),
                    width: 45 + (seed % 16),
                  }
            }
            onClick={(e) => {
              e.currentTarget.focus({ preventScroll: true });
              open(book.id);
            }}
          >
            {featured ? <PublicCover book={book} /> : <span>{book.title}</span>}
            {book.cover_id && book.media_type && book.media_type !== "book" && (
              <span className="study-object-label">
                {mediaNames[book.media_type]} · {book.title}
              </span>
            )}
            {book.has_signed && <span className="library-seal">亲签</span>}
          </button>
        );
      })}
    </div>
  );
}
