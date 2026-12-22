import { type ReactNode, type Touch, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Book } from "../shared/books.ts";
import type { PrivateImage } from "../shared/private-images.ts";
import type { SignatureArchive, SignatureRecord } from "../shared/signatures.ts";
import { Binding } from "./binding.tsx";
import type { Session } from "./books.ts";
import { displayImage } from "./display-image.ts";
import { swipeStep } from "./exhibition-state.ts";
import { Gallery } from "./image-manager.tsx";
import { MediaDisplay } from "./media-display.tsx";
import { checkImages, imageUrl, requestImages } from "./private-images.ts";
import { StudyScene } from "./study-scene.tsx";
import { TitleLeaf } from "./title-leaf.tsx";
import "./owner-showcase.css";

type Props = {
  book: Book;
  session: Session;
  onExpire: () => void;
  position: number;
  total: number;
  move: (step: number) => void;
  edit: () => void;
};
function Album({ close, children }: { close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  return (
    <dialog ref={ref} className="edition-dialog" aria-label="馆主藏品档案" onCancel={close}>
      <button className="edition-close" type="button" onClick={close}>
        合上书　×
      </button>
      {children}
    </dialog>
  );
}

function Thumbnail({
  id,
  book,
  session,
  onExpire,
}: Pick<Props, "book" | "session" | "onExpire"> & { id: string }) {
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, session.signal]);
    requestImages(session, book.id, signal, onExpire, { id, size: "thumb" })
      .then((r) => imageUrl(r, signal))
      .then((src) => {
        if (!signal.aborted) setUrl(src);
      })
      .catch(() => {
        if (!signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [id, book.id, session, onExpire]);
  return url ? <img alt="亲签实拍" src={url} /> : failed ? "点此重试高清图" : "正在读取照片…";
}

export default function OwnerShowcase({
  book,
  session,
  onExpire,
  position,
  total,
  move,
  edit,
}: Props) {
  const [images, setImages] = useState<PrivateImage[]>([]);
  const [art, setArt] = useState<string>();
  const [records, setRecords] = useState<SignatureRecord[]>([]);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [zoom, setZoom] = useState<number>();
  const start = useRef<Touch>(undefined);
  const swiped = useRef(false);
  const isBook = book.media_type === "book";
  const signed = book.signer_names.length > 0 && book.visibility === "private";
  // Parent keys this component by item and revision. Never carry archived media across items.
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, session.signal]);
    async function pictures() {
      if (!book.has_images) return;
      const res = await requestImages(session, book.id, signal, onExpire);
      const { images } = checkImages(await res.json(), book.revision);
      if (signal.aborted) return;
      setImages(images);
      const cover = displayImage(book.media_type, images);
      if (!cover) return;
      const photo = await requestImages(session, book.id, signal, onExpire, {
        id: cover.id,
        size: "thumb",
      });
      const url = await imageUrl(photo, signal);
      if (!signal.aborted) setArt(url);
    }
    async function signatures() {
      if (!signed) return;
      const res = await fetch(`/api/admin/items/${encodeURIComponent(book.id)}/signatures`, {
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      });
      if (res.status === 401 || res.status === 403) return onExpire();
      if (!res.ok) throw new Error();
      const archive: SignatureArchive = await res.json();
      if (archive.revision !== book.revision || !Array.isArray(archive.signatures))
        throw new Error();
      if (!signal.aborted) setRecords(archive.signatures);
    }
    Promise.all([pictures(), signatures()]).catch(() => {
      if (!signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [book.id, book.revision, book.has_images, book.media_type, session, onExpire, signed]);
  const cover = art ? (
    <span className="library-cover mounted-cover">
      <img alt="" draggable={false} src={art} />
    </span>
  ) : (
    <Binding title={book.title} />
  );
  const label = signed ? "翻开亲签扉页" : "翻开版本页";
  const canOpen = isBook || signed;
  return (
    <section className="owner-showcase" aria-label="藏品展桌">
      <div className="object-nav">
        <button type="button" aria-label="上一件" disabled={total < 2} onClick={() => move(-1)}>
          ←
        </button>
        <span aria-live="polite">
          {position + 1}　/　{total}
        </span>
        <button type="button" aria-label="下一件" disabled={total < 2} onClick={() => move(1)}>
          →
        </button>
        <button type="button" onClick={edit}>
          编辑藏品
        </button>
      </div>
      <div
        className="owner-stage"
        onTouchStart={(e) => {
          start.current = e.touches.length === 1 ? e.touches[0] : undefined;
          swiped.current = false;
        }}
        onTouchEnd={(e) => {
          const from = start.current;
          start.current = undefined;
          const to = e.changedTouches[0];
          if (!from || !to || total < 2 || from.identifier !== to.identifier) return;
          const step = swipeStep(to.clientX - from.clientX, to.clientY - from.clientY);
          if (step) {
            swiped.current = true;
            move(step);
          }
        }}
        onClickCapture={(e) => {
          if (swiped.current && e.detail) e.stopPropagation();
        }}
      >
        {isBook ? (
          <>
            <StudyScene>
              <div className="study-display">
                <button
                  type="button"
                  className="study-volume"
                  data-side="0"
                  aria-label={`${label} · ${book.title}`}
                  onClick={() => setOpen(true)}
                >
                  {cover}
                  {signed && <span className="library-seal">亲签</span>}
                </button>
              </div>
            </StudyScene>
            <div className="object-caption">
              <span>{book.creator}</span>
              <strong>{book.title}</strong>
              <p>{[book.publisher_or_label, book.edition_note].filter(Boolean).join(" · ")}</p>
            </div>
          </>
        ) : (
          <MediaDisplay book={book} imageUrl={art} />
        )}
      </div>
      {failed && <p role="alert">档案或照片读取失败，请刷新核对。</p>}
      <div className="object-links">
        {canOpen && (
          <button type="button" className="study-open" onClick={() => setOpen(true)}>
            {label}
          </button>
        )}
        {!!images.length && (
          <button type="button" onClick={() => setZoom(0)}>
            查看照片 · {images.length}
          </button>
        )}
      </div>
      {open && (
        <Album close={() => setOpen(false)}>
          <TitleLeaf
            book={book}
            records={records}
            cover={cover}
            onZoom={(id) => {
              const i = images.findIndex((p) => p.id === id);
              if (i >= 0) setZoom(i);
              else setFailed(true);
            }}
            photo={(id) => (
              <Thumbnail key={id} id={id} session={session} onExpire={onExpire} book={book} />
            )}
          />
        </Album>
      )}
      {zoom !== undefined && (
        <Gallery
          access={{ item: book.id, session, onExpire }}
          images={images}
          start={zoom}
          close={() => setZoom(undefined)}
        />
      )}
    </section>
  );
}
