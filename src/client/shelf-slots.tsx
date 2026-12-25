import { useEffect, useRef, useState } from "react";
import { type Book, isFormer } from "../shared/books.ts";
import { mediaNames } from "../shared/media.ts";
import type { Shelf } from "../shared/shelves.ts";
import type { Session } from "./books.ts";
import { ShelfPhoto } from "./shelf-photo.tsx";
import "./shelf-slots.css";

const titles = {
  list: "格位",
  create: "新建格位",
  edit: "编辑格位",
  detail: "格位详情",
  assign: "分配藏品",
  move: "移动格位",
  unbind: "解绑格位",
};
type Page = keyof typeof titles;
export type SlotStart = {
  page: "list" | "detail" | "move" | "unbind";
  id?: string | null;
  book?: Book;
};
type Props = {
  start: SlotStart;
  books?: Book[];
  failed: boolean;
  session: Session;
  onExpire: () => void;
  refreshBooks: () => void;
  close: (book?: Book) => void;
};
const batchSize = 30;
const endpoint = "/api/admin/shelves";

function ItemLabel({ book, showSlot = false }: { book: Book; showSlot?: boolean }) {
  return (
    <span>
      <strong>{book.title}</strong>
      <small>
        {mediaNames[book.media_type]} · {book.visibility === "public" ? "公开" : "私密"} · #
        {book.id.slice(-6)}
      </small>
      {book.status === "lent" && (
        <small>已借出{book.lifecycle?.borrower && ` · ${book.lifecycle.borrower}`}</small>
      )}
      {book.shelf_location && <small>手填 · {book.shelf_location}</small>}
      {showSlot && book.shelf_slot_id && (
        <small>
          现有格位 · {book.shelf_slot_code}　{book.shelf_slot_name}
        </small>
      )}
    </span>
  );
}

export function ShelfSlots({
  start,
  books,
  failed,
  session,
  onExpire,
  refreshBooks,
  close,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [page, setPage] = useState<Page>(start.page);
  const [id, setId] = useState(start.id);
  const [shelves, setShelves] = useState<Shelf[]>();
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState("");
  const [changed, setChanged] = useState(false);
  const [query, setQuery] = useState("");
  const [title, setTitle] = useState("");
  const [selected, setSelected] = useState<Book[]>([]);
  const [limit, setLimit] = useState(batchSize);
  const [target, setTarget] = useState("");
  const [returning, setReturning] = useState(false);
  const origin = books?.find((book) => book.id === start.book?.id);
  const shelf = shelves?.find((row) => row.id === id);
  const editing = page === "edit" || page === "create";
  const moving = page === "move" || page === "unbind";
  const dirty = changed || selected.length > 0 || !!target;

  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => modal?.close();
  }, []);

  useEffect(() => {
    if (shelves || loadError) return;
    let ignore = false;
    async function read() {
      try {
        const response = await fetch(endpoint, {
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.any([session.signal, AbortSignal.timeout(15000)]),
        });
        if (ignore || session.signal.aborted) return;
        if (response.status === 401 || response.status === 403) return onExpire();
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (!Array.isArray(result.shelves)) throw new Error();
        if (!ignore) setShelves(result.shelves);
      } catch {
        if (!ignore && !session.signal.aborted) setLoadError(true);
      }
    }
    void read();
    return () => {
      ignore = true;
    };
  }, [shelves, loadError, session, onExpire]);

  useEffect(() => {
    if (returning && books) close(origin);
  }, [returning, books, origin, close]);

  function canLeave() {
    return !busy && (!dirty || window.confirm("放弃未保存的修改？"));
  }
  function navigate(next: Page, nextId?: string) {
    setPage(next);
    setId(nextId);
    setChanged(false);
    setSelected([]);
    setQuery("");
    setTitle("");
    setLimit(batchSize);
    setError("");
    setTarget("");
    setStale(false);
  }
  function leave() {
    if (!canLeave()) return;
    if (stale) refreshBooks();
    close(stale ? undefined : origin);
  }

  async function write(method: "POST" | "PATCH" | "DELETE", suffix: string, body: object) {
    if (busy || stale) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(endpoint + suffix, {
        method,
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([session.signal, AbortSignal.timeout(15000)]),
        headers: { "Content-Type": "application/json", "X-CSRF-Token": session.csrfToken },
        body: JSON.stringify(body),
      });
      if (session.signal.aborted) return;
      if (response.status === 401 || response.status === 403) return onExpire();
      if (response.status === 400) return setError("请核对编号、名称和录入内容。");
      if (response.status === 409 || response.status === 404) {
        const { error } = await response.json();
        if (error === "code_conflict") return setError("编号已使用，请换一个编号。");
        setStale(true);
        setError("格位或藏品已变更，请刷新后重新核对。");
        return;
      }
      if (!response.ok) throw new Error();
      if (editing) {
        const { shelf: updated } = await response.json();
        if (!updated?.id) throw new Error();
        if (page === "create" && start.page === "move") {
          navigate("move");
          setTarget(updated.id);
        } else navigate("detail", updated.id);
      } else {
        if (response.status !== 204) throw new Error();
        if (moving) {
          setTarget("");
          setReturning(true);
          refreshBooks();
          return;
        } else if (method === "DELETE") navigate("list");
        else navigate("detail", shelf?.id);
      }
      setShelves(undefined);
      refreshBooks();
    } catch {
      setStale(true);
      setError("未能确认写入结果，请刷新核对后再操作。");
    } finally {
      setBusy(false);
    }
  }
  function assign(items: Book[], slot_id: string | null) {
    void write("POST", "/assign", {
      items: items.map(({ id, revision }) => ({ id, revision })),
      slot_id,
    });
  }
  function search(value: string, byTitle = false) {
    if (byTitle) setTitle(value);
    else setQuery(value);
    setLimit(batchSize);
  }
  function more(total: number) {
    return (
      total > limit && (
        <button className="shelf-more" type="button" onClick={() => setLimit(limit + batchSize)}>
          显示更多（还有 {total - limit} 条）
        </button>
      )
    );
  }
  function content() {
    if (page === "create" || (page === "edit" && shelf))
      return (
        <form
          id="slot-form"
          autoComplete="off"
          onChange={() => setChanged(true)}
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const value = (key: string) => String(data.get(key) ?? "").trim();
            if (!value("code") || !value("name")) return setError("请填写编号和名称。");
            void write(shelf ? "PATCH" : "POST", shelf ? `/${encodeURIComponent(shelf.id)}` : "", {
              code: value("code"),
              name: value("name"),
              room: value("room") || null,
              notes: value("notes") || null,
              revision: shelf?.revision,
            });
          }}
        >
          <fieldset disabled={busy || stale}>
            <label>
              编号
              <input
                name="code"
                required
                maxLength={40}
                defaultValue={shelf?.code}
                placeholder="如 A-03"
              />
            </label>
            <label>
              名称
              <input
                name="name"
                required
                maxLength={100}
                defaultValue={shelf?.name}
                placeholder="如 靠窗第三格"
              />
            </label>
            <label>
              房间
              <input name="room" maxLength={100} defaultValue={shelf?.room ?? ""} />
            </label>
            <label>
              备注
              <textarea rows={3} name="notes" maxLength={1000} defaultValue={shelf?.notes ?? ""} />
            </label>
          </fieldset>
        </form>
      );
    if (failed || loadError)
      return (
        <>
          <p role="alert">暂时无法读取格位或藏品。</p>
          <button
            type="button"
            onClick={() => {
              setLoadError(false);
              if (failed) refreshBooks();
            }}
          >
            重新加载
          </button>
        </>
      );
    if (!shelves || !books || returning) return <p role="status">正在读取…</p>;
    if (moving && !origin) return <p>藏品已不存在，请关闭并核对最新收藏。</p>;
    if (moving && origin)
      return (
        <>
          <div className="slot-row">
            <ItemLabel book={origin} showSlot />
          </div>
          <p>格位仅自己可见。手填位置和公开状态保持不变。</p>
          {page === "move" && (
            <>
              <label>
                目标格位
                <select value={target} onChange={(e) => setTarget(e.target.value)} disabled={busy}>
                  <option value="">请选择格位</option>
                  {shelves
                    .filter((row) => row.id !== origin.shelf_slot_id)
                    .map((row) => (
                      <option key={row.id} value={row.id}>
                        {[row.code, row.name, row.room].filter(Boolean).join(" · ")}
                      </option>
                    ))}
                </select>
              </label>
              <button
                type="button"
                onClick={() => {
                  if (canLeave()) navigate("create");
                }}
              >
                新建格位
              </button>
            </>
          )}
        </>
      );
    if (page === "list") {
      const counts = new Map<string, number>();
      for (const { shelf_slot_id: key } of books)
        if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
      const results = shelves.filter((row) =>
        [row.code, row.name, row.room].some((value) =>
          value?.toLowerCase().includes(query.trim().toLowerCase()),
        ),
      );
      return (
        <>
          <div className="slot-actions">
            <p>{shelves.length} 个格位 · 仅自己可见</p>
            <button type="button" className="primary" onClick={() => navigate("create")}>
              新建格位
            </button>
          </div>
          {shelves.length > 0 ? (
            <input
              type="search"
              aria-label="搜索格位"
              placeholder="编号、名称或房间"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          ) : (
            <p>为书架或展柜编个号，把摆在一起的藏品放入同一格。</p>
          )}
          <div>
            {results.slice(0, limit).map((row) => (
              <button
                type="button"
                className="slot-row"
                key={row.id}
                onClick={() => navigate("detail", row.id)}
              >
                <span className="slot-code">{row.code}</span>
                <span>
                  <strong>{row.name}</strong>
                  <small>
                    {[row.room, row.has_photo && "有实景照片"].filter(Boolean).join(" · ")}
                  </small>
                </span>
                <small>{counts.get(row.id) ?? 0} 件 ›</small>
              </button>
            ))}
            {more(results.length)}
            {shelves.length > 0 && !results.length && <p>没有匹配的格位。</p>}
          </div>
        </>
      );
    }
    if (!shelf) return <p>未找到记录，请关闭并刷新收藏。</p>;
    if (page === "assign") {
      const matches = books.filter(
        (book) =>
          !isFormer(book.status) &&
          book.shelf_slot_id !== shelf.id &&
          (book.shelf_location ?? "").toLowerCase().includes(query.trim().toLowerCase()) &&
          book.title.toLowerCase().includes(title.trim().toLowerCase()),
      );
      return (
        <>
          <strong>
            {shelf.code} · {shelf.name}
          </strong>
          <p>勾选要移入的藏品。原格位将解除关联，手填位置和公开状态保持不变。</p>
          <input
            type="search"
            value={query}
            aria-label="按手填位置搜索"
            placeholder="按手填位置搜索"
            onChange={(e) => search(e.target.value)}
          />
          <input
            type="search"
            value={title}
            aria-label="按藏品名称搜索"
            placeholder="按藏品名称搜索"
            onChange={(e) => search(e.target.value, true)}
          />
          <div>
            {matches.slice(0, limit).map((book) => {
              const checked = selected.some((item) => item.id === book.id);
              return (
                <label className="slot-row" key={book.id}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={busy || stale || (!checked && selected.length >= 100)}
                    onChange={() =>
                      setSelected(
                        checked
                          ? selected.filter((item) => item.id !== book.id)
                          : [...selected, book],
                      )
                    }
                  />
                  <ItemLabel book={book} showSlot />
                </label>
              );
            })}
            {!matches.length && <p>没有可分配的匹配藏品。</p>}
            {more(matches.length)}
          </div>
        </>
      );
    }
    const members = books.filter((book) => book.shelf_slot_id === shelf.id);
    return (
      <>
        <div className="slot-actions">
          <button type="button" disabled={busy || stale} onClick={() => navigate("list")}>
            返回格位列表
          </button>
          <button type="button" disabled={busy || stale} onClick={() => navigate("edit", shelf.id)}>
            编辑格位
          </button>
        </div>
        <div>
          <span className="slot-code">{shelf.code}</span>
          <h3>{shelf.name}</h3>
          {shelf.room && <p>{shelf.room}</p>}
          {shelf.notes && <p className="slot-notes">{shelf.notes}</p>}
        </div>
        <ShelfPhoto
          shelf={shelf}
          session={session}
          onExpire={onExpire}
          refresh={() => setShelves(undefined)}
        />
        <div className="slot-actions">
          <strong>格内藏品 · {members.length} 件</strong>
          <button
            type="button"
            className="primary"
            disabled={busy || stale}
            onClick={() => navigate("assign", shelf.id)}
          >
            分配藏品
          </button>
        </div>
        <div>
          {members.slice(0, limit).map((book) => (
            <button
              type="button"
              className="slot-row"
              key={book.id}
              disabled={busy || stale}
              onClick={() => close(book)}
            >
              <ItemLabel book={book} />
              <span aria-hidden="true">›</span>
            </button>
          ))}
          {more(members.length)}
        </div>
        <div className="slot-actions">
          {shelf.has_photo && <p>请先移除照片，再删除格位。</p>}
          <button
            type="button"
            className="danger"
            disabled={busy || shelf.has_photo || stale}
            onClick={() => {
              if (
                window.confirm(
                  `删除格位「${shelf.code} · ${shelf.name}」？格内藏品将全部解绑，藏品和手填位置均保留。`,
                )
              )
                void write("DELETE", `/${encodeURIComponent(shelf.id)}`, {
                  revision: shelf.revision,
                });
            }}
          >
            删除格位
          </button>
        </div>
      </>
    );
  }
  return (
    <dialog
      className="book-editor slot-dialog"
      ref={dialog}
      aria-labelledby="slot-heading"
      onCancel={(e) => {
        e.preventDefault();
        leave();
      }}
    >
      <div className="editor-nav">
        <h2 id="slot-heading">{titles[page]}</h2>
        <button type="button" disabled={busy} onClick={leave}>
          关闭
        </button>
      </div>
      <div className="editor-content" key={page}>
        {content()}
      </div>
      {(error || editing || moving || page === "assign") && (
        <div className="editor-bottom">
          {error && <p role="alert">{error}</p>}
          {stale ? (
            <button
              type="button"
              onClick={() => {
                if (!canLeave()) return;
                navigate("list");
                setShelves(undefined);
                refreshBooks();
              }}
            >
              刷新格位与藏品
            </button>
          ) : (
            (books || editing) &&
            shelves &&
            !returning && (
              <div className="slot-actions">
                {editing && (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (canLeave())
                          navigate(
                            shelf ? "detail" : start.page === "move" ? "move" : "list",
                            shelf?.id,
                          );
                      }}
                    >
                      取消
                    </button>
                    <button type="submit" className="primary" form="slot-form" disabled={busy}>
                      保存格位
                    </button>
                  </>
                )}
                {moving && origin && (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || (page === "move" && !target)}
                    onClick={() => assign([origin], target || null)}
                  >
                    {page === "move" ? "确认移动" : "确认解绑"}
                  </button>
                )}
                {page === "assign" && shelf && (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (canLeave()) navigate("detail", shelf.id);
                      }}
                    >
                      返回
                    </button>
                    <small>已选 {selected.length}/100</small>
                    <button
                      type="button"
                      disabled={busy || !selected.length}
                      className="primary"
                      onClick={() => assign(selected, shelf.id)}
                    >
                      分配到此格位
                    </button>
                  </>
                )}
              </div>
            )
          )}
        </div>
      )}
    </dialog>
  );
}
