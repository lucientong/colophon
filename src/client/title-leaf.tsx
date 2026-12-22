import { type ReactNode, useState } from "react";
import type { Book } from "../shared/books.ts";
import type { SignatureRecord } from "../shared/signatures.ts";
import { editionRows } from "./edition.ts";
import { EditionSpread } from "./edition-spread.tsx";
import "./title-leaf.css";

type Props = {
  book: Book;
  records: SignatureRecord[];
  cover: ReactNode;
  onZoom: (id: string) => void;
  photo: (id: string) => ReactNode;
};

function SignedPage({
  record,
  photo,
  onZoom,
}: Pick<Props, "photo" | "onZoom"> & { record: SignatureRecord }) {
  const { signer_name, signed_date, signed_location, image_id, story_note, inscription } = record;
  const message = inscription?.trim();
  const when = [signed_date, signed_location].filter(Boolean).join(" · ");
  const vertical = !image_id && message && message.length <= 36 && message.split("\n").length <= 3;
  return (
    <>
      {image_id && (
        <button
          type="button"
          className="leaf-mount"
          aria-label={`放大${signer_name}的亲签照片`}
          onClick={() => onZoom(image_id)}
        >
          {photo(image_id)}
        </button>
      )}
      {message && (
        <blockquote className={vertical ? "leaf-calligraphy" : "leaf-transcript"}>
          {message}
        </blockquote>
      )}
      <div className="leaf-byline">
        <strong>{signer_name}</strong>
        <span aria-hidden="true" className="leaf-seal">
          藏印
        </span>
      </div>
      {when && <p className="leaf-place">{when}</p>}
      {story_note && <p className="leaf-story">{story_note}</p>}
    </>
  );
}

export function TitleLeaf({ book, records, cover, onZoom, photo }: Props) {
  const [page, setPage] = useState<"plate" | "edition">("edition");
  const [version, setVersion] = useState(false);
  const [index, setIndex] = useState(0);
  const record = records[index] ?? records[0];
  const signed = record && !version;
  const label = signed ? "亲签扉页" : "版本页";
  const rows = editionRows({ ...book, has_signed: !!records.length, signatures: records });
  if (book.identifier_value) rows.push(["书号", book.identifier_value]);
  return (
    <EditionSpread cover={cover} page={page} setPage={setPage} pageLabel={label}>
      <section className="title-leaf">
        {record ? (
          <nav className="leaf-tabs" aria-label="书页">
            <button type="button" aria-pressed={!!signed} onClick={() => setVersion(false)}>
              亲签扉页
            </button>
            <button type="button" aria-pressed={version} onClick={() => setVersion(true)}>
              版本页
            </button>
          </nav>
        ) : (
          <span className="edition-heading">版本页</span>
        )}
        <h2>{book.title}</h2>
        {signed ? (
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
