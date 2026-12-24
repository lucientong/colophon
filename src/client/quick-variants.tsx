import { useState } from "react";
import type { Book } from "../shared/books.ts";
import type { Metadata } from "../shared/media.ts";
import { albumInput, VariantAlbum } from "./variant-album.tsx";

type Props = {
  book: Book;
  reference?: Metadata;
  busy: boolean;
  stale: boolean;
  error: string;
  onSave: (metadata: Metadata) => void;
  onChange: () => void;
  onRefresh: () => void;
  onClose: () => void;
};

export function QuickVariants({
  book,
  reference,
  busy,
  stale,
  error,
  onSave,
  onChange,
  onRefresh,
  onClose,
}: Props) {
  const [rows, setRows] = useState(book.metadata?.variants ?? []);
  const [dirty, setDirty] = useState(false);
  function changed() {
    setDirty(true);
    onChange();
  }
  return (
    <form
      autoComplete="off"
      onChange={changed}
      onSubmit={(event) => {
        event.preventDefault();
        if (!dirty || busy || stale || book.visibility !== "private") return;
        onSave(albumInput(rows, new FormData(event.currentTarget)));
      }}
    >
      <div className="editor-nav">
        <h2 id="editor-heading">快速选款</h2>
        <button type="button" disabled={busy} onClick={onClose}>
          关闭
        </button>
      </div>
      <div className="editor-content">
        <p className="quick-series">
          {book.title} · #{book.id.slice(-6)}
        </p>
        <fieldset disabled={busy || stale} aria-label="私密系列">
          <VariantAlbum
            quick
            reference={reference}
            initialPartial={book.metadata?.partial_album}
            rows={rows}
            update={(next) => {
              setRows(next);
              changed();
            }}
          />
        </fieldset>
      </div>
      <div className="editor-bottom">
        {error && <p role="alert">{error}</p>}
        <div className="book-actions">
          {stale ? (
            <button type="button" className="primary" onClick={onRefresh}>
              刷新收藏
            </button>
          ) : (
            <button type="submit" className="primary" disabled={!dirty || busy}>
              {busy ? "提交中…" : "保存修改"}
            </button>
          )}
        </div>
      </div>
    </form>
  );
}
