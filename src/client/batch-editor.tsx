import { useEffect, useRef, useState } from "react";
import type { Book } from "../shared/books.ts";
import { mediaNames } from "../shared/media.ts";
import { batchVisibilityPatch, parseTags, requestBooks, type Session } from "./books.ts";
import { PublicDetails } from "./publish-preview.tsx";

type Props = {
  books: Book[];
  visibility?: Book["visibility"];
  session: Session;
  onExpire: () => void;
  close: () => void;
  refresh: (message: string) => void;
};

export function BatchEditor({ visibility, books, session, onExpire, close, refresh }: Props) {
  const [preview, setPreview] = useState(false);
  const publish = visibility === "public";
  const action = publish ? "公开" : "转为私密";
  const heading = visibility ? `批量${action}` : "批量修改";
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
    if (busy || stale || !selected.length) return;
    let body: object;
    if (visibility) {
      if (!preview) {
        setPreview(true);
        return;
      }
      body = batchVisibilityPatch(selected, visibility);
    } else {
      if (!(location || tags)) return;
      const value = String(fields.get("location") ?? "").trim();
      const names = parseTags(String(fields.get("tags") ?? ""));
      const changes = [
        location && `手填位置改为 ${value || "空"}`,
        tags && `标签替换为 ${names.join("、") || "空"}`,
      ].filter(Boolean);
      if (!window.confirm(`确认将 ${selected.length} 条记录的${changes.join("，")}？`)) return;
      body = {
        items: selected.map(({ id, revision }) => ({ id, revision })),
        ...(location && { shelf_location: value || null }),
        ...(tags && { tags: names }),
      };
    }
    setBusy(true);
    setError("");
    try {
      const response = await requestBooks(session, {
        batch: true,
        method: "PATCH",
        body,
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
      if (response.status === 400)
        return setError(
          visibility
            ? "未能更改公开状态，请核对记录。"
            : "请核对标签，最多 50 个，每个不超过 64 字。",
        );
      if (!response.ok) throw new Error();
      refresh(`已${visibility ? action : "更新"} ${selected.length} 条记录`);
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
      aria-label={heading}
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
          <h2>
            {heading}
            {preview ? "预览" : ""}
          </h2>
          <button type="button" disabled={busy} onClick={close}>
            关闭
          </button>
        </div>
        <div className="editor-content" key={preview ? "preview" : "selection"}>
          {preview ? (
            <>
              <p>
                {publish
                  ? "所有人无需登录即可查看以下基本资料。批量公开不包含图片、签名人或签名档案。"
                  : "以下藏品将从公开收藏中撤下。访客已保存的副本无法收回。"}
              </p>
              {selected.map((book) => (
                <div key={book.id}>
                  <small>馆主核对编号 · #{book.id.slice(-6)}</small>
                  {publish ? (
                    <PublicDetails book={book} />
                  ) : (
                    <p>
                      {mediaNames[book.media_type]} · {book.title}
                    </p>
                  )}
                </div>
              ))}
            </>
          ) : (
            <>
              <p>
                仅列出当前筛选下的{visibility === "private" ? "公开" : "私密"}藏品（共{" "}
                {books.length} 条），最多选择 100 条。{!visibility && "勾选后留空将清除原值。"}
                {publish && "仅公开基本资料，不含图片和签名。"}
              </p>
              <fieldset disabled={busy || stale}>
                {visibility ? (
                  <div className="batch-selection">
                    <button type="button" onClick={() => setSelected(books.slice(0, 100))}>
                      {books.length > 100 ? "选择前 100 条" : "全选"}
                    </button>
                    <button
                      type="button"
                      disabled={!selected.length}
                      onClick={() => setSelected([])}
                    >
                      清空选择
                    </button>
                  </div>
                ) : (
                  <>
                    <label className="media-check">
                      <input
                        type="checkbox"
                        checked={location}
                        onChange={(e) => setLocation(e.target.checked)}
                      />
                      修改手填位置
                    </label>
                    {location && (
                      <input
                        aria-label="新手填位置"
                        name="location"
                        maxLength={300}
                        placeholder="新手填位置"
                      />
                    )}
                    <label className="media-check">
                      <input
                        type="checkbox"
                        checked={tags}
                        onChange={(e) => setTags(e.target.checked)}
                      />
                      替换标签
                    </label>
                    {tags && (
                      <input aria-label="新标签" name="tags" placeholder="新标签，用逗号分隔" />
                    )}
                  </>
                )}
                {books.map((book) => (
                  <label key={book.id} className="media-check batch-row">
                    <input
                      type="checkbox"
                      checked={selected.includes(book)}
                      disabled={selected.length >= 100 && !selected.includes(book)}
                      onChange={(e) =>
                        setSelected(
                          e.target.checked
                            ? [...selected, book]
                            : selected.filter((b) => b !== book),
                        )
                      }
                    />
                    <span>
                      {book.title} · {mediaNames[book.media_type]} #{book.id.slice(-6)}
                      <br />
                      <small>
                        {[
                          book.region,
                          book.edition_note,
                          book.shelf_location && `手填 · ${book.shelf_location}`,
                          ...(book.tags ?? []),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </small>
                    </span>
                  </label>
                ))}
              </fieldset>
            </>
          )}
        </div>
        <div className="editor-bottom">
          {error && <p role="alert">{error}</p>}
          <div className="book-actions" data-preview={preview}>
            {preview && !stale && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setError("");
                  setPreview(false);
                }}
              >
                返回选择
              </button>
            )}
            {stale ? (
              <button type="button" onClick={() => refresh("")}>
                刷新目录
              </button>
            ) : (
              <button
                key={preview ? "confirm" : "continue"}
                className="primary"
                type="submit"
                disabled={busy || !selected.length || (!visibility && !(location || tags))}
              >
                {visibility ? (preview ? `确认${action}` : "预览") : "更新"} {selected.length} 条
              </button>
            )}
          </div>
        </div>
      </form>
    </dialog>
  );
}
