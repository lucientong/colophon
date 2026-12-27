import { type ReactNode, useState } from "react";
import type { Book } from "../shared/books.ts";
import type { SignatureRecord } from "../shared/signatures.ts";
import { editionRows } from "./edition.ts";
import { EditionSpread } from "./edition-spread.tsx";
import { SignedPage } from "./signed-page.tsx";

type Props = {
  book: Book;
  records: SignatureRecord[];
  titlePage?: string;
  cover: ReactNode;
  onZoom: (id: string) => void;
  photo: (id: string) => ReactNode;
};

export function TitleLeaf({ book, records, cover, onZoom, photo, titlePage }: Props) {
  const [page, setPage] = useState<"plate" | "edition">("edition");
  const [selected, setSelected] = useState<"title" | "signed" | "version">();
  const [index, setIndex] = useState(0);
  const record = records[index] ?? records[0];
  const tab = selected ?? (titlePage ? "title" : record ? "signed" : "version");
  const label = { title: "扉页", signed: "亲签扉页", version: "版本页" }[tab];
  const rows = editionRows({ ...book, has_signed: !!records.length, signatures: records });
  if (book.identifier_value) rows.push(["书号", book.identifier_value]);
  return (
    <EditionSpread cover={cover} page={page} setPage={setPage} pageLabel={label}>
      <section className="title-leaf">
        {record || titlePage ? (
          <nav className="leaf-tabs" aria-label="书页">
            {titlePage && (
              <button
                type="button"
                aria-pressed={tab === "title"}
                onClick={() => setSelected("title")}
              >
                扉页
              </button>
            )}
            {record && (
              <button
                type="button"
                aria-pressed={tab === "signed"}
                onClick={() => setSelected("signed")}
              >
                亲签扉页
              </button>
            )}
            <button
              type="button"
              aria-pressed={tab === "version"}
              onClick={() => setSelected("version")}
            >
              版本页
            </button>
          </nav>
        ) : (
          <span className="edition-heading">版本页</span>
        )}
        <h2>{book.title}</h2>
        {tab === "title" && titlePage ? (
          <button
            type="button"
            className="leaf-mount"
            aria-label="放大扉页"
            onClick={() => onZoom(titlePage)}
          >
            {photo(titlePage)}
          </button>
        ) : tab === "signed" && record ? (
          <>
            {records.length > 1 && (
              <div className="leaf-pager">
                <button
                  type="button"
                  aria-label="上一份亲签"
                  onClick={() => setIndex((index + records.length - 1) % records.length)}
                >
                  ‹
                </button>
                <span aria-live="polite">
                  {index + 1} / {records.length}
                </span>
                <button
                  type="button"
                  aria-label="下一份亲签"
                  onClick={() => setIndex((index + 1) % records.length)}
                >
                  ›
                </button>
              </div>
            )}
            <SignedPage key={record.id} record={record} photo={photo} onZoom={onZoom} />
          </>
        ) : (
          <>
            {book.original_title && <p>{book.original_title}</p>}
            {!!rows.length && (
              <dl>
                {rows.map(([name, value]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            )}
            <span className="edition-imprint" lang="en">
              Colophon
            </span>
          </>
        )}
      </section>
    </EditionSpread>
  );
}
