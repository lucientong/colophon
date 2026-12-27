import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { EditionSpread } from "./edition-spread.tsx";
import { loadPublicCover, PhotoWithdrawn, type PublicDetail, photoNames } from "./public-books.ts";
import { SignedPage } from "./signed-page.tsx";
import "./public-album.css";

type PhotoProps = { id: string; withdrawn: () => void };

function Photo({ id, withdrawn, full = false }: PhotoProps & { full?: boolean }) {
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    loadPublicCover(id, full ? "full" : "thumb", controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (error instanceof PhotoWithdrawn) withdrawn();
        else setFailed(true);
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id, full, withdrawn]);
  if (failed) return <span role="alert">暂时无法查看照片</span>;
  return url ? (
    <img alt={full ? "高清照片" : "照片缩略图"} src={url} onError={() => setFailed(true)} />
  ) : (
    <span role="status">照片加载中…</span>
  );
}

export function Enlarged({ id, withdrawn, close }: PhotoProps & { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      className="album-lightbox"
      ref={ref}
      aria-label="高清照片"
      onCancel={(event) => {
        event.stopPropagation();
        close();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <button type="button" onClick={close}>
        关闭大图　×
      </button>
      <Photo id={id} withdrawn={withdrawn} full />
    </dialog>
  );
}

function Pager({
  count,
  index,
  setIndex,
  unit,
}: {
  count: number;
  index: number;
  setIndex: (n: number) => void;
  unit: string;
}) {
  if (count < 2) return null;
  return (
    <div className="leaf-pager">
      <button
        type="button"
        aria-label={`上一${unit}`}
        onClick={() => setIndex((index + count - 1) % count)}
      >
        ‹
      </button>
      <span aria-live="polite">
        {index + 1} / {count}
      </span>
      <button
        type="button"
        aria-label={`下一${unit}`}
        onClick={() => setIndex((index + 1) % count)}
      >
        ›
      </button>
    </div>
  );
}

type Props = {
  book: PublicDetail | undefined;
  cover: ReactNode;
  children?: ReactNode;
  page: "plate" | "edition";
  setPage: (page: "plate" | "edition") => void;
  withdrawn: () => void;
};

export function PublicAlbum({ book, cover, children, page, setPage, withdrawn }: Props) {
  const isBook = (book?.media_type ?? "book") === "book";
  const records = (book?.signatures ?? []).filter(
    (s) => s.signed_date || s.signed_location || s.image_id || s.inscription || s.story_note,
  );
  const titlePage = isBook ? book?.images?.find((p) => p.image_type === "title_page") : undefined;
  const images = book?.images?.filter((p) => p !== titlePage) ?? [];
  // The first tab depends on signatures that may arrive after the spread opens.
  const [selected, setTab] = useState<"edition" | "signature" | "photos" | "title">();
  const tab =
    selected ?? (titlePage ? "title" : isBook && records.length ? "signature" : "edition");
  const [index, setIndex] = useState(0);
  const [photo, setPhoto] = useState(0);
  const [zoom, setZoom] = useState<string>();
  const record = records[index],
    image = images[photo];
  const photoName =
    image && (!isBook && image.image_type === "spine" ? "侧脊" : photoNames[image.image_type]);
  const labels = {
    title: "扉页",
    edition: isBook ? "版本页" : "藏品",
    signature: "亲签扉页",
    photos: "照片",
  };
  const tabs = (["title", "edition", "signature", "photos"] as const).filter(
    (key) =>
      key === "edition" || (key === "title" ? titlePage : key === "signature" ? record : image),
  );
  const navigation = tabs.length > 1 && (
    <nav className="album-tabs" aria-label="藏品内容">
      {tabs.map((key) => (
        <button key={key} type="button" aria-pressed={key === tab} onClick={() => setTab(key)}>
          {labels[key]}
        </button>
      ))}
    </nav>
  );
  const content =
    !book || tab === "edition" ? (
      children
    ) : (
      <section className="title-leaf album-page">
        <h2>{book.title}</h2>
        {tab === "title" && titlePage && (
          <button
            type="button"
            className="leaf-mount"
            aria-label="放大扉页"
            onClick={() => setZoom(titlePage.id)}
          >
            <Photo key={titlePage.id} id={titlePage.id} withdrawn={withdrawn} />
          </button>
        )}
        {tab === "signature" && record && (
          <>
            <Pager count={records.length} index={index} setIndex={setIndex} unit="份亲签" />
            <SignedPage
              record={record}
              onZoom={setZoom}
              photo={(id) => <Photo key={id} id={id} withdrawn={withdrawn} />}
            />
          </>
        )}
        {tab === "photos" && image && (
          <>
            <Pager count={images.length} index={photo} setIndex={setPhoto} unit="张照片" />
            <button
              type="button"
              className="leaf-mount"
              aria-label={`放大${photoName}照片`}
              onClick={() => setZoom(image.id)}
            >
              <Photo key={image.id} id={image.id} withdrawn={withdrawn} />
            </button>
            <p className="album-label">{photoName}</p>
          </>
        )}
      </section>
    );
  return (
    <>
      {isBook ? (
        <EditionSpread
          cover={cover}
          book={tab === "edition" ? book : undefined}
          page={page}
          setPage={setPage}
          navigation={navigation}
          pageLabel={labels[tab]}
        >
          {content}
        </EditionSpread>
      ) : (
        <>
          {navigation}
          {content}
        </>
      )}
      {zoom && <Enlarged id={zoom} withdrawn={withdrawn} close={() => setZoom(undefined)} />}
    </>
  );
}
