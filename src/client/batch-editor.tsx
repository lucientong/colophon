import { useEffect, useRef, useState } from "react";
import type { Book } from "../shared/books.ts";
import { mediaNames } from "../shared/media.ts";
import { parseTags, requestBooks, type Session } from "./books.ts";

type Props = {
  books: Book[];
  session: Session;
  onExpire: () => void;
  close: () => void;
  refresh: (message: string) => void;
};

export function BatchEditor({ books, session, onExpire, close, refresh }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState<Book[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [location, setLocation] = useState(false);
  const [tags, setTags] = useState(false);
  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => modal?.close();
  }, []);
  async function submit(fields: FormData) {
    if (busy || stale || !selected.length || !(location || tags)) return;
    const value = String(fields.get("location") ?? "").trim();
    const names = parseTags(String(fields.get("tags") ?? ""));
    const changes = [
      location && `位置改为 ${value || "空"}`,
      tags && `标签替换为 ${names.join("、") || "空"}`,
    ].filter(Boolean);
    if (!window.confirm(`确认将 ${selected.length} 条记录的${changes.join("，")}？`)) return;
    setBusy(true);
    setError("");
    try {
      const response = await requestBooks(session, {
        batch: true,
        method: "PATCH",
        body: {
          items: selected.map(({ id, revision }) => ({ id, revision })),
          ...(location && { shelf_location: value || null }),
          ...(tags && { tags: names }),
        },
      });
      if (session.signal.aborted) return;
      if ([401, 403].includes(response.status)) return onExpire();
      if (response.status === 409) {
        const { conflicts } = (await response.json()) as { conflicts: { id: string }[] };
        setStale(true);
        setError(
          "本次未修改，请刷新核对 " +
            conflicts
              .map(({ id }) => `${selected.find((b) => b.id === id)?.title ?? ""} #${id.slice(-6)}`)
              .join("、"),
        );
        return;
      }
      if (response.status === 400) return setError("请核对标签，最多 50 个，每个不超过 64 字。");
      if (!response.ok) throw new Error();
      refresh(`已更新 ${selected.length} 条记录`);
    } catch {
      setStale(true);
      setError("写入结果未知，请刷新核对。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      className="book-editor"
      ref={dialog}
      aria-label="批量修改"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit(new FormData(e.currentTarget));
        }}
      >
        <div className="editor-nav">
          <h2>批量修改</h2>
          <button type="button" disabled={busy} onClick={close}>
            关闭
          </button>
        </div>
        <div className="editor-content">
          <p>仅列出当前筛选下的私密藏品，最多选择 100 条。勾选后留空将清除原值。</p>
          <fieldset disabled={busy || stale}>
            <label className="media-check">
              <input
                type="checkbox"
                checked={location}
                onChange={(e) => setLocation(e.target.checked)}
              />
              修改位置
            </label>
            {location && (
              <input aria-label="新位置" name="location" maxLength={300} placeholder="新位置" />
            )}
            <label className="media-check">
              <input type="checkbox" checked={tags} onChange={(e) => setTags(e.target.checked)} />
              替换标签
            </label>
            {tags && <input aria-label="新标签" name="tags" placeholder="新标签，用逗号分隔" />}
            {books.map((book) => (
              <label key={book.id} className="media-check batch-row">
                <input
                  type="checkbox"
                  checked={selected.includes(book)}
                  disabled={selected.length >= 100 && !selected.includes(book)}
                  onChange={(e) =>
                    setSelected(
                      e.target.checked ? [...selected, book] : selected.filter((b) => b !== book),
                    )
                  }
                />
                <span>
                  {book.title} · {mediaNames[book.media_type]} #{book.id.slice(-6)}
                  <br />
                  <small>
                    {[book.region, book.edition_note, book.shelf_location, ...(book.tags ?? [])]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                </span>
              </label>
            ))}
          </fieldset>
        </div>
        <div className="editor-bottom">
          {error && <p role="alert">{error}</p>}
          <div className="book-actions">
            {stale ? (
              <button type="button" onClick={() => refresh("")}>
                刷新目录
              </button>
            ) : (
              <button
                className="primary"
                type="submit"
                disabled={busy || !selected.length || !(location || tags)}
              >
                更新 {selected.length} 条
              </button>
            )}
          </div>
        </div>
      </form>
    </dialog>
  );
}
