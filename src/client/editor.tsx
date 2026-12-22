import { useEffect, useRef, useState } from "react";
import { type Book, type BookInput, bookStatuses, bookTextLimits } from "../shared/books.ts";
import {
  canPublishBook,
  copyBook,
  requestBooks,
  type Session,
  statusNames,
  visibilityPatch,
} from "./books.ts";
import { PublishPreview } from "./publish-preview.tsx";

export type Selection = { mode: "new" } | { mode: "edit" | "copy"; book: Book; receive?: boolean };

type Props = {
  selection: Selection;
  session: Session;
  onExpire: () => void;
  onClose: () => void;
  onCopy: (book: Book) => void;
  onRefresh: () => void;
  onSaved: (book: Book | null, visibility?: Book["visibility"]) => void;
};

const labels = {
  title: "书名",
  original_title: "原名",
  aliases: "别名",
  creator: "作者",
  identifier_value: "ISBN / 条形码",
  region: "发行地区",
  language: "语言",
  publisher_or_label: "出版社",
  edition_note: "版次说明",
  shelf_location: "存放位置",
  notes: "私人备注",
  signer_name: "签名人",
};

export function BookEditor({
  selection,
  session,
  onExpire,
  onClose,
  onCopy,
  onRefresh,
  onSaved,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const receiving = selection.mode === "edit" && selection.receive === true;
  const [changed, setChanged] = useState(receiving);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const current = selection.mode === "edit" ? selection.book : undefined;
  const readOnly = current?.visibility === "public";
  const canPublish = current && canPublishBook(current);
  const initial: BookInput =
    selection.mode === "copy" ? copyBook(selection.book) : (current ?? { title: "" });
  const title =
    selection.mode === "new"
      ? "登记新书"
      : selection.mode === "copy"
        ? "再收一本"
        : readOnly
          ? "公开藏书"
          : "编辑藏书";

  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => modal?.close();
  }, []);

  function canLeave() {
    return !busy && (!changed || window.confirm("放弃未保存的修改？"));
  }

  function field(name: keyof typeof labels, placeholder?: string) {
    return (
      <label>
        {labels[name]}
        {name === "title" && " *"}
        <input
          name={name}
          required={name === "title"}
          maxLength={bookTextLimits[name]}
          defaultValue={initial[name] ?? ""}
          placeholder={placeholder}
        />
      </label>
    );
  }

  async function write(input?: BookInput | ReturnType<typeof visibilityPatch>) {
    const visibility = input && "visibility" in input ? input.visibility : undefined;
    if (busy || stale || (readOnly && visibility !== "private")) return;
    if (visibility === "public" && (!preview || changed)) return;
    if (
      !input &&
      (!current ||
        !window.confirm(
          `删除《${current.title}》#${current.id.slice(-6)} 及其关联记录？此操作无法撤销。`,
        ))
    )
      return;
    setError("");
    setBusy(true);
    try {
      const response = await requestBooks(session, {
        method: !input ? "DELETE" : current ? "PATCH" : "POST",
        id: current?.id,
        body: current ? { ...input, revision: current.revision } : (input ?? {}),
      });
      if (session.signal.aborted) return;
      if (response.status === 401 || response.status === 403) return onExpire();
      if (response.status === 404 || response.status === 409) {
        const { error } = await response.json();
        if (error === "metadata_conflict") {
          setError("旧档案的别名格式不同，已保留原值。请清空新填的别名后重试。");
          return;
        }
        if (
          visibility === "public" &&
          (error === "signature_conflict" || error === "image_conflict")
        ) {
          setStale(true);
          setError("这本书关联了图片或复杂签名档案，暂不能公开。请刷新书架。");
          return;
        }
        if (!input && (error === "signature_conflict" || error === "image_conflict")) {
          setError("这本书关联了图片或签名档案，暂不能删除。");
          return;
        }
        setStale(true);
        setError("这本书已被更新或删除。请先核对最新记录。");
        return;
      }
      if (response.status === 400) {
        setError(
          visibility ? "未能更改公开状态，请核对记录。" : "请核对书名、年份及其他录入内容。",
        );
        return;
      }
      if (!response.ok) throw new Error();
      if (!input && response.status === 204) return onSaved(null);
      const { item } = await response.json();
      if (!item?.id || (visibility && (item.id !== current?.id || item.visibility !== visibility)))
        throw new Error();
      onSaved(item, visibility);
    } catch {
      setStale(true);
      setError("未能确认写入结果，请刷新书架核对后再操作。");
    } finally {
      setBusy(false);
    }
  }

  function content() {
    if (preview && current) {
      return (
        <PublishPreview
          book={current}
          busy={busy}
          stale={stale}
          error={error}
          onBack={() => setPreview(false)}
          onRefresh={onRefresh}
          onConfirm={(includeSigner) => void write(visibilityPatch(current, includeSigner))}
        />
      );
    }
    return (
      <form
        autoComplete="off"
        onChange={() => setChanged(true)}
        onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          const value = (name: string) => String(fields.get(name) ?? "").trim();
          const status = bookStatuses.find((key) => key === value("status"));
          const input: BookInput = {
            title: value("title"),
            status,
            release_year: Number(value("release_year")) || null,
          };
          if (!input.title) return setError("请填写书名。");
          for (const key of Object.keys(labels) as (keyof typeof labels)[]) {
            if (key !== "title" && fields.has(key)) input[key] = value(key) || null;
          }
          if (current && input.aliases === (current.aliases ?? null)) delete input.aliases;
          void write(input);
        }}
      >
        <div className="editor-nav">
          <h2 id="editor-heading">{title}</h2>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (canLeave()) onClose();
            }}
          >
            关闭
          </button>
        </div>
        <div className="editor-content">
          <div className="editor-visibility">
            <p>
              {current && `#${current.id.slice(-6)}　`}
              {readOnly ? "已公开，转为私密后可编辑。" : "私密收藏，仅馆主可见。"}
            </p>
            {canPublish && (
              <button
                type="button"
                disabled={changed || busy || stale}
                onClick={() => {
                  setError("");
                  setPreview(true);
                }}
              >
                预览公开内容
              </button>
            )}
          </div>
          {current && !readOnly && !canPublish && <p>关联图片或复杂签名档案的藏书暂不能公开。</p>}
          {canPublish && changed && <p>请先保存修改，再预览公开内容。</p>}
          {readOnly && <p>转为私密后，访客将无法再次查看这本书。</p>}
          {receiving && <p>已选“已入库”，请核对版本后保存。</p>}
          {selection.mode === "copy" && <p>只沿用书目信息，签名和存放位置请另填。</p>}
          <fieldset disabled={busy || readOnly}>
            {field("title")}
            <div className="book-pair">
              {field("creator")}
              <label>
                收藏状态
                <select
                  name="status"
                  defaultValue={receiving ? "owned" : (initial.status ?? "owned")}
                >
                  {bookStatuses.map((value) => (
                    <option key={value} value={value}>
                      {statusNames[value]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {field("identifier_value")}
            {field("aliases", "多个别名用逗号分隔，仅馆主可见")}
            <div className="book-pair">
              {field("publisher_or_label")}
              {field("edition_note", "如 初版一刷")}
              {field("region", "如 日本")}
              <label>
                出版年份
                <input
                  type="number"
                  name="release_year"
                  min="1"
                  max="9999"
                  inputMode="numeric"
                  defaultValue={initial.release_year ?? ""}
                />
              </label>
              {field("original_title")}
              {field("language")}
            </div>
            <div className="book-pair">
              {current?.signer_editable === false ? (
                <p>签名档案只读　{current.signer_names.join("、")}</p>
              ) : (
                field("signer_name")
              )}
              {field("shelf_location", "如 书房 A-1")}
            </div>
            <label>
              私人备注
              <textarea
                name="notes"
                rows={3}
                maxLength={bookTextLimits.notes}
                defaultValue={initial.notes ?? ""}
              />
            </label>
          </fieldset>
        </div>
        <div className="editor-bottom">
          {error && <p role="alert">{error}</p>}
          <div className="book-actions">
            {current && !readOnly && (
              <button
                type="button"
                className="danger"
                disabled={busy || stale}
                onClick={() => void write()}
              >
                删除
              </button>
            )}
            {current && (
              <button
                type="button"
                disabled={busy || stale}
                onClick={() => {
                  if (canLeave()) onCopy(current);
                }}
              >
                再收一本
              </button>
            )}
            {stale ? (
              <button
                type="button"
                className="primary"
                onClick={() => {
                  if (canLeave()) onRefresh();
                }}
              >
                刷新书架
              </button>
            ) : readOnly && current ? (
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => void write(visibilityPatch(current))}
              >
                {busy ? "提交中…" : "转为私密"}
              </button>
            ) : (
              <button type="submit" disabled={busy} className="primary">
                {busy ? "提交中…" : current ? "保存修改" : "保存藏书"}
              </button>
            )}
          </div>
        </div>
      </form>
    );
  }

  return (
    <dialog
      ref={dialog}
      className="book-editor"
      aria-labelledby="editor-heading"
      onCancel={(event) => {
        event.preventDefault();
        if (canLeave()) onClose();
      }}
    >
      {content()}
    </dialog>
  );
}
