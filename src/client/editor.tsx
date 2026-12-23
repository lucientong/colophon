import { useEffect, useRef, useState } from "react";
import { type Book, type BookInput, bookStatuses, bookTextLimits } from "../shared/books.ts";
import { type Media, mediaNames } from "../shared/media.ts";
import {
  canPublishBook,
  copyBook,
  parseTags,
  requestBooks,
  type Session,
  statusNames,
  visibilityPatch,
} from "./books.ts";
import { GrantEditor } from "./grant-editor.tsx";
import { ImageManager } from "./image-manager.tsx";
import { MediaFields, readMetadata } from "./media-fields.tsx";
import { PublishPreview } from "./publish-preview.tsx";
import { SignatureEditor } from "./signature-editor.tsx";

export type Selection = { mode: "new" } | { mode: "edit" | "copy"; book: Book; receive?: boolean };

type Props = {
  selection: Selection;
  session: Session;
  onExpire: () => void;
  onClose: () => void;
  onImages: (book: Book) => void;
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
  onImages,
  onCopy,
  onRefresh,
  onSaved,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [grants, setGrants] = useState(false);
  const [photos, setPhotos] = useState(false);
  const [archive, setArchive] = useState(false);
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
  const [media, setMedia] = useState<Media>(initial.media_type ?? "book");
  const [collectionStatus, setCollectionStatus] = useState(
    receiving ? "owned" : (initial.status ?? "owned"),
  );
  const [rows, setRows] = useState(initial.metadata?.variants ?? []);
  const isBook = media === "book";
  const caption = {
    ...labels,
    ...(!isBook && {
      title: media === "gacha" ? "系列名称" : "名称",
      creator: media === "vinyl" ? "艺人" : media === "game" ? "开发商" : "创作者",
      publisher_or_label: media === "vinyl" ? "厂牌" : "发行方",
      identifier_value: media === "model_kit" ? "JAN 码" : "条形码 / 编号",
      edition_note: "版本说明",
    }),
  };
  const title =
    selection.mode === "new"
      ? "登记藏品"
      : selection.mode === "copy"
        ? "复制登记"
        : readOnly
          ? "公开藏品"
          : "编辑藏品";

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
        {caption[name]}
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
          setError("旧档案含其他格式的资料，已保留原值。请核对别名或媒介字段。");
          return;
        }
        if (
          visibility === "public" &&
          (error === "signature_conflict" || error === "image_conflict")
        ) {
          setStale(true);
          setError("封面或签名档案已变更，请刷新收藏并重新预览。");
          return;
        }
        if (!input && (error === "signature_conflict" || error === "image_conflict")) {
          setError("该藏品关联了图片或签名档案，暂不能删除。");
          return;
        }
        setStale(true);
        setError("该藏品已被更新或删除。请先核对最新记录。");
        return;
      }
      if (response.status === 400) {
        setError(
          visibility ? "未能更改公开状态，请核对记录。" : "请核对名称、年份及其他录入内容。",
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
      setError("未能确认写入结果，请刷新收藏核对后再操作。");
    } finally {
      setBusy(false);
    }
  }

  function content() {
    if (grants && current && readOnly)
      return (
        <GrantEditor
          book={current}
          session={session}
          busy={busy}
          setBusy={setBusy}
          setChanged={setChanged}
          onExpire={onExpire}
          onBack={() => {
            if (!canLeave()) return;
            setChanged(false);
            setGrants(false);
          }}
          onRefresh={onRefresh}
          onSaved={onSaved}
        />
      );
    if (photos && current && !readOnly)
      return (
        <ImageManager
          session={session}
          item={current.id}
          title={current.title}
          revision={current.revision}
          busy={busy}
          setBusy={setBusy}
          onExpire={onExpire}
          onBack={() => setPhotos(false)}
          stale={stale}
          setStale={setStale}
          onRefresh={onRefresh}
          onChange={({ revision, images }) =>
            onImages({ ...current, revision, has_images: images.length > 0 })
          }
        />
      );
    if (archive && current && !readOnly)
      return (
        <SignatureEditor
          book={current}
          session={session}
          busy={busy}
          changed={changed}
          setBusy={setBusy}
          setChanged={setChanged}
          onBack={() => setArchive(false)}
          onExpire={onExpire}
          onSaved={() => onSaved(current)}
          onRefresh={onRefresh}
        />
      );
    if (preview && current) {
      return (
        <PublishPreview
          session={session}
          onExpire={onExpire}
          book={current}
          busy={busy}
          stale={stale}
          error={error}
          onBack={() => setPreview(false)}
          onRefresh={onRefresh}
          onConfirm={(includeSigner, coverId) =>
            void write(visibilityPatch(current, includeSigner, coverId))
          }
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
          if (!input.title) return setError("请填写名称。");
          for (const key of Object.keys(labels) as (keyof typeof labels)[]) {
            if (key !== "title" && fields.has(key)) input[key] = value(key) || null;
          }
          if (current && input.aliases === (current.aliases ?? null)) delete input.aliases;
          if (!current) input.media_type = media;
          const metadata = readMetadata(media, fields, rows);
          if (Object.keys(metadata).length) input.metadata = metadata;
          if (value("tags") !== (current?.tags ?? []).join("，"))
            input.tags = parseTags(value("tags"));
          if (
            media === "model_kit" &&
            status !== "owned" &&
            (initial.metadata?.build_status ||
              initial.metadata?.techniques?.length ||
              value("build_status") ||
              fields.has("techniques")) &&
            !window.confirm("保存后将清除这盒模型的拼装进度与制作工艺，是否继续？")
          )
            return;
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
            {readOnly && (
              <button
                type="button"
                className="primary"
                disabled={busy || stale}
                onClick={() => setGrants(true)}
              >
                管理公开内容
              </button>
            )}
            {canPublish && (
              <button
                className="primary"
                type="button"
                disabled={changed || busy || stale}
                onClick={() => {
                  setError("");
                  setPreview(true);
                }}
              >
                转为公开
              </button>
            )}
            {current && !readOnly && (
              <button
                type="button"
                disabled={changed || busy || stale}
                onClick={() => setPhotos(true)}
              >
                管理图片
              </button>
            )}
            {current && !readOnly && (
              <button
                className="secondary"
                type="button"
                disabled={busy || stale || changed}
                onClick={() => setArchive(true)}
              >
                签名档案
              </button>
            )}
          </div>
          {current && !readOnly && changed && <p>请先保存修改，再管理图片、签名档案或转为公开。</p>}
          {readOnly && <p>转为私密后，访客将无法再次查看该藏品。</p>}
          {receiving && <p>已选“已入库”，请核对版本后保存。</p>}
          {selection.mode === "copy" && (
            <p>
              {media === "model_kit"
                ? "已沿用模型规格和 JAN 码，新盒的进度与工艺请另填。"
                : "沿用版本信息，签名、位置和款式数量请另填。"}
            </p>
          )}
          {media === "model_kit" && selection.mode === "new" && (
            <p>每盒单独登记。同款多盒可在保存后使用“复制登记”。</p>
          )}
          <fieldset disabled={busy || readOnly}>
            <label>
              媒介
              <select
                value={media}
                disabled={selection.mode !== "new"}
                onChange={(e) => setMedia(e.target.value as Media)}
              >
                {Object.entries(mediaNames).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {field("title")}
            <div className="book-pair">
              {field("creator")}
              <label>
                收藏状态
                <select
                  name="status"
                  value={collectionStatus}
                  onChange={(event) => setCollectionStatus(event.target.value as Book["status"])}
                >
                  {bookStatuses.map((value) => (
                    <option key={value} value={value}>
                      {statusNames[value]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <MediaFields
              media={media}
              initial={initial.metadata}
              owned={collectionStatus === "owned"}
              rows={rows}
              update={(next) => {
                setRows(next);
                setChanged(true);
              }}
            />
            {field("identifier_value")}
            <label>
              标签
              <input
                name="tags"
                defaultValue={initial.tags?.join("，")}
                placeholder="多个标签用逗号分隔"
              />
            </label>
            {field("aliases", "多个别名用逗号分隔，仅馆主可见")}
            <div className="book-pair">
              {field("publisher_or_label")}
              {field("edition_note", isBook ? "如 初版一刷" : undefined)}
              {field("region", "如 日本")}
              <label>
                发行年份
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
                <p>
                  {readOnly ? "签名档案只读" : "请在签名档案中编辑"}　
                  {current.signer_names.join("、")}
                </p>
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
                复制登记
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
                刷新收藏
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
                {busy ? "提交中…" : current ? "保存修改" : "保存藏品"}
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
        if (photos && !busy) {
          if (stale) onRefresh();
          else setPhotos(false);
        } else if (canLeave()) onClose();
      }}
    >
      {content()}
    </dialog>
  );
}
