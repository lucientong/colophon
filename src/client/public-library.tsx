import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  filterPublicBooks,
  loadPublicBooks,
  loadPublicDetail,
  type PublicBook,
  type PublicDetail,
} from "./public-books.ts";
import study from "./study.svg";
import "./public-library.css";

const batch = 24;

// Decorative bindings use only the public title, never a private cover image.
function Binding({ title }: { title: string }) {
  const variant = Array.from(title).reduce((sum, char) => sum + char.charCodeAt(0), 0);
  return (
    <span className="library-cover" data-cloth={variant % 5} aria-hidden="true">
      <span>{Array.from(title).slice(0, 7).join("")}</span>
      <svg
        aria-hidden="true"
        viewBox="0 0 160 134"
        fill="none"
        stroke="currentColor"
        strokeWidth="0.8"
      >
        <circle cx="56" cy="37" r="18" />
        <circle cx="56" cy="37" r="21" strokeDasharray="1 3" />
        {variant % 5 === 4 ? (
          <>
            <path d="M90 85 112 42 112 85ZM115 52 134 84 115 84ZM79 89H139L131 98H92ZM14 32Q20 31 23 36Q24 31 30 31M6 20Q12 19 15 24Q16 19 22 19" />
            <path d="M10 71H83 M0 77H69 M17 84H74M0 91H60M40 98H76M10 105H155M0 112H160M25 119H135M104 126H160" />
          </>
        ) : variant % 2 ? (
          [0, 4, 8, 12, 16, 20, 24, 28].map((y) => (
            <path
              key={y}
              transform={`translate(0 ${y})`}
              d="M0 59Q20 22 52 67T109 64T164 61M-2 88Q30 113 60 90T122 84T166 97"
            />
          ))
        ) : (
          <>
            <path d="M0 58 26 32 50 70 64 48 82 68 104 31 126 75 160 58M16 43l7 2 3-4 4 5 3-3M90 54l8-6 7 6 4-10 6 9" />
            {[0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50].map((y) => (
              <path key={y} transform={`translate(0 ${y})`} d="M-4 69Q26 93 90 74T164 72" />
            ))}
          </>
        )}
      </svg>
    </span>
  );
}

function Detail({
  id,
  close,
  withdrawn,
}: {
  id: string;
  close: () => void;
  withdrawn: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [book, setBook] = useState<PublicDetail>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => modal?.close();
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

  return (
    <dialog className="library-detail" ref={dialog} aria-label="藏书详情" onCancel={close}>
      <button type="button" className="library-close" onClick={close} aria-label="关闭详情">
        ×
      </button>
      {failed ? (
        <>
          <p role="alert">暂时无法读取详情。</p>
          <button type="button" onClick={() => setFailed(false)}>
            重试
          </button>
        </>
      ) : !book ? (
        <p role="status">正在读取详情…</p>
      ) : (
        <>
          <Binding title={book.title} />
          <h2>{book.title}</h2>
          {book.original_title && <p>{book.original_title}</p>}
          <dl>
            {[
              ["作者", book.creator],
              ["出版社", book.publisher_or_label],
              ["年份", book.release_year],
              ["版本", book.edition_note],
              ["地区", book.region],
              ["语言", book.language],
              ["亲签", book.signatures.map((s) => s.signer_name).join("、")],
            ].map(
              ([label, value]) =>
                value && (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ),
            )}
          </dl>
        </>
      )}
    </dialog>
  );
}

export function PublicLibrary() {
  const [books, setBooks] = useState<PublicBook[]>();
  const [failed, setFailed] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState<string>();
  const [query, setQuery] = useState("");
  const [signed, setSigned] = useState(false);
  const [limit, setLimit] = useState(batch);
  const input = useRef<HTMLInputElement>(null);

  const refresh = useCallback((message = "") => {
    setBooks(undefined);
    setSelected(undefined);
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
  const withdrawn = useCallback(() => refresh("这本书已不再公开。"), [refresh]);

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

  const matches = useMemo(
    () => books && filterPublicBooks(books, query, signed),
    [books, query, signed],
  );

  function changeQuery(value: string) {
    setQuery(value);
    setLimit(batch);
    setNotice("");
  }

  if (!books?.length || !matches) {
    return (
      <section>
        <img className="study" src={study} alt="" width={560} height={308} />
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
            <h1>暂无公开馆藏</h1>
            <p>馆主还未展出藏品，欢迎改日再来。</p>
          </>
        )}
      </section>
    );
  }

  return (
    <section className="library">
      <div className="library-heading">
        <div>
          <h1>公开书架</h1>
          <p>
            共 {books.length} 本　·　亲签 {books.filter((b) => b.has_signed).length} 本
          </p>
        </div>
        <img src={study} alt="" width={560} height={308} />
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
            aria-label="搜索公开藏书"
            placeholder="书名、作者、出版社"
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
      <div className="library-status" role="status">
        {notice}
        {(signed || query.trim()) &&
          (matches.length ? `找到 ${matches.length} 本` : "没有匹配的公开藏书")}
      </div>
      <ul>
        {matches.slice(0, limit).map((book) => (
          <li key={book.id}>
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={() => {
                setNotice("");
                setSelected(book.id);
              }}
            >
              <Binding title={book.title} />
              {book.has_signed && <span className="library-seal">亲签</span>}
              <strong>{book.title}</strong>
              <span className="library-byline">
                {[book.creator, book.edition_note || book.release_year].filter(Boolean).join(" · ")}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {matches.length > limit && (
        <button type="button" className="library-more" onClick={() => setLimit(limit + batch)}>
          查看更多
        </button>
      )}
      {selected && (
        <Detail id={selected} close={() => setSelected(undefined)} withdrawn={withdrawn} />
      )}
    </section>
  );
}
