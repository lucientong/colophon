import { type ReactNode, type Touch, useRef } from "react";
import plate from "./bookplate.svg";
import { editionRows, swipePage } from "./edition.ts";
import type { PublicDetail } from "./public-books.ts";
import "./edition-spread.css";

function Version({ book }: { book: PublicDetail }) {
  const rows = editionRows(book);
  return (
    <>
      <span className="edition-heading">版本页</span>
      <h2>{book.title}</h2>
      {book.original_title?.trim() && <p>{book.original_title}</p>}
      {!!rows.length && (
        <dl>
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <span className="edition-imprint" lang="en">
        Colophon
      </span>
    </>
  );
}

export function EditionSpread({
  book,
  cover,
  children,
  page,
  setPage,
  navigation,
  pageLabel = "版本页",
}: {
  navigation?: ReactNode;
  pageLabel?: string;
  book?: PublicDetail;
  cover: ReactNode;
  children: ReactNode;
  page: "plate" | "edition";
  setPage: (value: "plate" | "edition") => void;
}) {
  const start = useRef<Touch | undefined>(undefined);
  return (
    <div
      className="edition-stage"
      data-page={page}
      onTouchStart={(event) => {
        start.current = event.touches.length === 1 ? event.touches[0] : undefined;
      }}
      onTouchEnd={(event) => {
        const from = start.current;
        start.current = undefined;
        const to = event.changedTouches[0];
        if (!from || !to || from.identifier !== to.identifier) return;
        const next = swipePage(to.clientX - from.clientX, to.clientY - from.clientY);
        if (next) setPage(next);
      }}
    >
      <div className="edition-volume">
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: The scrollable page must be keyboard accessible in Safari. */}
        <article className="edition-paper" tabIndex={0} aria-label={pageLabel}>
          <div>
            {navigation}
            {book ? <Version book={book} /> : children}
          </div>
        </article>
        <div className="edition-lid">
          {cover}
          <div className="edition-endpaper">
            <div className="edition-plate">
              <span lang="la">EX LIBRIS</span>
              <img src={plate} alt="" width="180" height="208" />藏 书 票
            </div>
          </div>
        </div>
      </div>
      <div className="edition-switch">
        <button type="button" aria-pressed={page === "plate"} onClick={() => setPage("plate")}>
          ‹　藏书票
        </button>
        <button type="button" aria-pressed={page === "edition"} onClick={() => setPage("edition")}>
          {pageLabel}　›
        </button>
      </div>
    </div>
  );
}
