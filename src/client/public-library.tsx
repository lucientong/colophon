import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type Media, mediaNames } from "../shared/media.ts";
import { EditionSpread } from "./edition-spread.tsx";
import { BookWall, Desk, EmptyStudy } from "./exhibition.tsx";
import { exhibitionState } from "./exhibition-state.ts";
import { PublicAlbum } from "./public-album.tsx";
import {
  filterPublicBooks,
  loadPublicBooks,
  loadPublicDetail,
  type PublicBook,
  type PublicDetail,
  publicMedia,
} from "./public-books.ts";
import { BookCover, PublicCover, usePublicImage } from "./public-cover.tsx";
import { MediaDisplay } from "./public-media-display.tsx";
import "./public-library.css";

const batch = 24;

function Detail({
  item,
  close,
  withdrawn,
  photoWithdrawn,
}: {
  item: PublicBook;
  close: () => void;
  withdrawn: () => void;
  photoWithdrawn: () => void;
}) {
  const { id } = item;
  const [showCover, setShowCover] = useState(false);
  const [page, setPage] = useState<"plate" | "edition">("edition");
  const dialog = useRef<HTMLDialogElement>(null);
  const [book, setBook] = useState<PublicDetail>();
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    const modal = dialog.current;
    const trigger = document.activeElement;
    modal?.showModal();
    return () => {
      modal?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected)
        trigger.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    if (failed) return;
    const controller = new AbortController();
    const { signal } = controller;
    loadPublicDetail(id, signal)
      .then((item) => {
        if (signal.aborted) return;
        if (!item) withdrawn();
        else setBook(item);
      })
      .catch(() => {
        if (!signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [id, withdrawn, failed]);

  const imageUrl = usePublicImage(book?.cover_id);
  const media = (book ?? item).media_type ?? "book";
  const loading = failed ? (
    <>
      <p role="alert">暂时无法读取详情。</p>
      <button type="button" onClick={() => setFailed(false)}>
        重试
      </button>
    </>
  ) : (
    <p role="status">正在读取详情…</p>
  );
  return (
    <dialog
      className={media === "book" ? "edition-dialog" : "library-detail"}
      ref={dialog}
      aria-label={media === "book" ? "藏书详情" : "藏品详情"}
      onCancel={close}
      onKeyDown={(event) => {
        if (media !== "book" || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "ArrowLeft") setPage("plate");
        if (event.key === "ArrowRight") setPage("edition");
      }}
    >
      <div
        className={
          media === "book" ? "edition-close detail-actions" : "detail-actions public-close"
        }
      >
        {media === "book" && imageUrl && (
          <button type="button" onClick={() => setShowCover(!showCover)}>
            {showCover ? "返回书页" : "查看封面"}
          </button>
        )}
        <button type="button" onClick={close} aria-label="关闭详情">
          {media === "book" ? "合上书" : "关闭"}　×
        </button>
      </div>
      {showCover && imageUrl ? (
        <div className="edition-stage">
          <img
            className="public-book-photo"
            src={imageUrl}
            alt={book?.title}
            onError={() => setShowCover(false)}
          />
        </div>
      ) : book ? (
        <PublicAlbum
          book={book}
          page={page}
          setPage={setPage}
          withdrawn={photoWithdrawn}
          cover={<BookCover title={book.title} imageUrl={imageUrl} />}
        >
          {media !== "book" && (
            <>
              <MediaDisplay book={{ ...book, media_type: media }} imageUrl={imageUrl} />
              {book.original_title && <p>{book.original_title}</p>}
              <p>
                {[
                  book.creator,
                  book.publisher_or_label,
                  book.release_year,
                  ...(media === "other" ? [] : [book.region, book.edition_note]),
                  book.language,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {book.has_signed && (
                <p>亲签　{book.signatures.map((s) => s.signer_name).join("、")}</p>
              )}
            </>
          )}
        </PublicAlbum>
      ) : media === "book" ? (
        <EditionSpread page={page} setPage={setPage} cover={<BookCover title="藏印" />}>
          {loading}
        </EditionSpread>
      ) : (
        loading
      )}
    </dialog>
  );
}

const viewKey = "colophon.public.view";

function initialCatalog() {
  try {
    return localStorage.getItem(viewKey) === "catalog";
  } catch {
    return false;
  }
}

export function PublicLibrary() {
  const [catalog, setCatalog] = useState(initialCatalog);
  const [active, setActive] = useState<string>();
  const result = useRef<HTMLDivElement>(null);
  function switchMode(next: boolean) {
    if (next === catalog) return;
    setCatalog(next);
    try {
      localStorage.setItem(viewKey, next ? "catalog" : "study");
    } catch {
      // The mode still works for this visit when storage is blocked.
    }
    requestAnimationFrame(() => {
      result.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
    });
  }

  function open(id: string) {
    setActive(id);
    setSelected(books?.find((book) => book.id === id));
    setNotice("");
  }

  const [books, setBooks] = useState<PublicBook[]>();
  const [failed, setFailed] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState<PublicBook>();
  const [requestedMedia, setMedia] = useState<Media>();
  const [query, setQuery] = useState("");
  const [signed, setSigned] = useState(false);
  const [limit, setLimit] = useState(batch);
  const input = useRef<HTMLInputElement>(null);

  const refresh = useCallback((message = "") => {
    setBooks(undefined);
    setSelected(undefined);
    setActive(undefined);
    setNotice(message);
    setFailed(false);
    pending.current?.abort();
    if (document.hidden) return;
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    loadPublicBooks(signal)
      .then((items) => {
        if (!signal.aborted) setBooks(items);
      })
      .catch(() => {
        if (!signal.aborted) setFailed(true);
      });
  }, []);
  const photoWithdrawn = useCallback(() => refresh("这张照片已不再公开。"), [refresh]);
  const withdrawn = useCallback(() => refresh("这件藏品已不再公开。"), [refresh]);

  useEffect(() => {
    refresh();
    function onChange() {
      refresh();
    }
    function restored(event: PageTransitionEvent) {
      if (event.persisted) refresh();
    }
    document.addEventListener("visibilitychange", onChange);
    window.addEventListener("pagehide", onChange);
    window.addEventListener("pageshow", restored);
    return () => {
      pending.current?.abort();
      document.removeEventListener("visibilitychange", onChange);
      window.removeEventListener("pagehide", onChange);
      window.removeEventListener("pageshow", restored);
    };
  }, [refresh]);

  const available = useMemo(() => publicMedia(books ?? []), [books]);
  const media = requestedMedia && available.includes(requestedMedia) ? requestedMedia : undefined;
  const matches = useMemo(
    () => books && filterPublicBooks(books, query, signed, media),
    [books, query, signed, media],
  );

  function changeQuery(value: string) {
    setQuery(value);
    setLimit(batch);
    setActive(undefined);
    setNotice("");
  }

  const visible = matches?.slice(0, limit) ?? [];
  const { scene, current } = exhibitionState(books?.length ?? 0, visible, active);
  if (!books || !matches || scene === "empty") {
    return (
      <section className="library library-empty">
        {notice && <p role="status">{notice}</p>}
        {failed ? (
          <>
            <h1>暂时无法打开书房</h1>
            <button className="library-more" type="button" onClick={() => refresh()}>
              重新加载
            </button>
          </>
        ) : !books ? (
          <p role="status">正在读取公开馆藏…</p>
        ) : (
          <>
            <EmptyStudy />
            <h1>暂无公开馆藏</h1>
            <p>馆主还未展出藏品，欢迎改日再来。</p>
          </>
        )}
      </section>
    );
  }

  const mixed = available.some((key) => key !== "book");
  const unit = mixed ? "件" : "本";
  const View = scene === "wall" ? BookWall : Desk;
  return (
    <section className="library">
      <div className="library-heading">
        <div>
          <h1>{mixed ? "公开馆藏" : "公开书架"}</h1>
          <p>
            共 {books.length} {unit}　·　亲签 {books.filter((b) => b.has_signed).length} {unit}
          </p>
        </div>
        <div className="library-modes">
          <button type="button" aria-pressed={!catalog} onClick={() => switchMode(false)}>
            书房
          </button>
          <button type="button" aria-pressed={catalog} onClick={() => switchMode(true)}>
            目录
          </button>
        </div>
      </div>
      <search>
        <label>
          <svg
            width="19"
            height="19"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            aria-hidden="true"
          >
            <circle cx="10" cy="10" r="7" />
            <path d="m15 15 6 6" />
          </svg>
          <input
            type="search"
            ref={input}
            autoComplete="off"
            aria-label={mixed ? "搜索公开馆藏" : "搜索公开藏书"}
            placeholder={
              available.includes("model_kit") && (!media || media === "model_kit")
                ? "名称、机体、等级"
                : mixed
                  ? "名称、创作者、平台、角色"
                  : "书名、作者、出版社"
            }
            value={query}
            onChange={(e) => changeQuery(e.target.value)}
          />
        </label>
        {query && (
          <button
            type="button"
            className="library-clear"
            aria-label="清除搜索"
            onClick={() => {
              changeQuery("");
              input.current?.focus();
            }}
          >
            ×
          </button>
        )}
        <button
          type="button"
          className="library-signed"
          aria-pressed={signed}
          onClick={() => {
            setSigned(!signed);
            setNotice("");
            setLimit(batch);
            setActive(undefined);
          }}
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
          >
            <path d="M4 12 14 2a1.5 1.5 0 0 1 2 0l2 2a1.5 1.5 0 0 1 0 2L8 16l-6 2zm0 0 4 4m5-13 4 4M11 18h8" />
          </svg>
          仅亲签
        </button>
      </search>
      {mixed && (
        <div className="library-media">
          <button
            type="button"
            aria-pressed={!media}
            onClick={() => {
              setMedia(undefined);
              changeQuery(query);
            }}
          >
            全部
          </button>
          {available.map((key) => (
            <button
              type="button"
              key={key}
              aria-pressed={media === key}
              onClick={() => {
                setMedia(key);
                changeQuery(query);
              }}
            >
              {mediaNames[key]}
            </button>
          ))}
        </div>
      )}
      <div className="library-status" role="status">
        {notice}
        {(signed || media || query.trim()) &&
          (matches.length
            ? `找到 ${matches.length} ${unit}`
            : mixed
              ? "没有匹配的公开藏品"
              : "没有匹配的公开藏书")}
      </div>
      <div className="library-results" ref={result}>
        {catalog ? (
          <ul>
            {visible.map((book, index) => (
              <li key={book.id}>
                <button
                  type="button"
                  aria-haspopup="dialog"
                  aria-current={current === index}
                  onClick={(event) => {
                    event.currentTarget.focus({ preventScroll: true });
                    open(book.id);
                  }}
                >
                  <PublicCover book={book} />
                  {book.has_signed && <span className="library-seal">亲签</span>}
                  <strong>{book.title}</strong>
                  <span className="library-byline">
                    {[
                      mixed && mediaNames[book.media_type ?? "book"],
                      book.media_type === "model_kit"
                        ? [book.metadata?.grade, book.metadata?.scale].filter(Boolean).join(" ")
                        : book.creator,
                      book.edition_note || book.release_year,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <View books={visible} current={current} open={open} pick={setActive} />
        )}
      </div>
      {matches.length > limit && (
        <button type="button" className="library-more" onClick={() => setLimit(limit + batch)}>
          查看更多
        </button>
      )}
      {selected && (
        <Detail
          photoWithdrawn={photoWithdrawn}
          item={selected}
          close={() => setSelected(undefined)}
          withdrawn={withdrawn}
        />
      )}
    </section>
  );
}
