import { useEffect, useState } from "react";
import { type Book, type BookStatus, bookStatuses } from "../shared/books.ts";
import { requestBooks, type Session, statusNames } from "./books.ts";
import { BookEditor, type Selection } from "./editor.tsx";
import study from "./study.svg";
import "./books.css";

export default function Bookshelf({
  session,
  onExpire,
  signOut,
}: {
  session: Session;
  onExpire: () => void;
  signOut: () => void;
}) {
  const [items, setItems] = useState<Book[]>();
  const [failed, setFailed] = useState(false);

  const [filter, setFilter] = useState<BookStatus | "all">("all");
  const [selection, select] = useState<Selection>();
  const [message, announce] = useState("");

  useEffect(() => {
    if (items || failed) return;
    let ignore = false;
    async function load() {
      try {
        const response = await requestBooks(session);
        if (ignore) return;
        if (response.status === 403 || response.status === 401) return onExpire();
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (!Array.isArray(result.items)) throw new Error();
        if (!ignore) setItems(result.items);
      } catch {
        if (!ignore && !session.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [session, onExpire, items, failed]);

  function refresh() {
    select(undefined);
    setItems(undefined);
    setFailed(false);
  }

  function saved(book: Book | null) {
    setFilter("all");
    announce(book ? `已保存《${book.title}》` : "已删除这一本");
    refresh();
    window.scrollTo(0, 0);
  }

  const shown = filter === "all" ? items : items?.filter((b) => b.status === filter);
  return (
    <section className="bookshelf">
      <div className="owner">
        <span>馆主书房</span>
        <button type="button" onClick={signOut}>
          退出登录
        </button>
      </div>
      <div className="book-title">
        <h1>我的藏书</h1>
        <button
          type="button"
          disabled={!items}
          className="primary"
          onClick={() => select({ mode: "new" })}
        >
          <span aria-hidden="true">＋</span> 登记新书
        </button>
      </div>
      {items && (
        <div className="book-tabs">
          {(["all", ...bookStatuses] as const).map((value) => (
            <button
              type="button"
              key={value}
              aria-pressed={filter === value}
              onClick={() => {
                setFilter(value);
                announce("");
              }}
            >
              {value === "all" ? "全部" : statusNames[value]}
              <small>
                {value === "all" ? items.length : items.filter((b) => b.status === value).length}
              </small>
            </button>
          ))}
        </div>
      )}
      <div role="status" className="shelf-message">
        {message}
      </div>
      {failed ? (
        <div className="book-empty">
          <p>暂时无法读取藏书，请检查网络。</p>
          <button type="button" onClick={refresh}>
            重新加载
          </button>
        </div>
      ) : !shown ? (
        <p>正在读取藏书…</p>
      ) : shown.length === 0 ? (
        <div className="book-empty">
          <img className="study" src={study} alt="" width={560} height={308} />
          <h2>{items?.length ? "这一栏暂时是空的" : "登记你的第一本藏书"}</h2>
          <p>新书默认收入私密收藏，仅馆主可见。</p>
        </div>
      ) : (
        <ul className="book-list">
          {shown.map((b) => (
            <li key={b.id}>
              <button
                type="button"
                onClick={() => {
                  announce("");
                  select({ mode: "edit", book: b });
                }}
              >
                <span className="binding" aria-hidden="true" data-shade={b.title.charCodeAt(0) % 4}>
                  {Array.from(b.title).slice(0, 4).join("")}
                </span>
                <span className="book-info">
                  <strong>{b.title}</strong>
                  <span>
                    {[b.creator, b.publisher_or_label, b.release_year].filter(Boolean).join(" · ")}
                  </span>
                  <span>
                    {[b.region, b.edition_note, b.shelf_location].filter(Boolean).join(" · ")}
                  </span>
                  <span className="copy-label">
                    <span>#{b.id.slice(-6)}</span>
                    {b.signer_names.length > 0 && (
                      <span className="signed">亲签　{b.signer_names.join("、")}</span>
                    )}
                    {b.visibility === "public" && <span>公开</span>}
                  </span>
                </span>
                <span className="book-state" data-state={b.status}>
                  {statusNames[b.status]}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {selection && (
        <BookEditor
          key={selection.mode}
          selection={selection}
          session={session}
          onExpire={onExpire}
          onClose={() => select(undefined)}
          onCopy={(book) => select({ mode: "copy", book })}
          onRefresh={refresh}
          onSaved={saved}
        />
      )}
    </section>
  );
}
