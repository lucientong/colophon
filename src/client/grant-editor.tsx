import { useEffect, useState } from "react";
import type { Book } from "../shared/books.ts";
import { imageNames } from "../shared/private-images.ts";
import type { SignatureRecord } from "../shared/signatures.ts";
import type { Session } from "./books.ts";
import {
  canGrantImage,
  type GrantSnapshot,
  type Grants,
  loadGrants,
  saveGrants,
  toggleGrant,
} from "./grants.ts";
import { imageUrl, requestImages } from "./private-images.ts";
import "./grant-editor.css";

type Props = {
  book: Book;
  session: Session;
  onExpire: () => void;
  busy: boolean;
  setBusy: (value: boolean) => void;
  setChanged: (value: boolean) => void;
  onBack: () => void;
  onSaved: (book: Book) => void;
  onRefresh: () => void;
};

function GrantPhoto({
  session,
  book,
  onExpire,
  id,
  preview,
  loaded,
}: Pick<Props, "session" | "book" | "onExpire"> & {
  id: string;
  preview: boolean;
  loaded: (ready: boolean) => void;
}) {
  const [src, setSrc] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, session.signal]);
    requestImages(session, book.id, signal, onExpire, { id, size: preview ? "full" : "thumb" })
      .then((response) => imageUrl(response, signal))
      .then((url) => {
        if (!signal.aborted) setSrc(url);
      })
      .catch(() => {
        if (!signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [session, book.id, id, onExpire, preview]);
  if (failed) return <p role="alert">图片无法显示，请取消勾选或刷新后重试。</p>;
  if (!src) return <p>正在读取图片…</p>;
  return (
    <img
      src={src}
      alt="图片预览"
      onLoad={() => loaded(true)}
      onError={() => {
        setFailed(true);
        loaded(false);
      }}
    />
  );
}

function SignatureDetails({ record }: { record: SignatureRecord }) {
  const fields = [
    ["签名日期", record.signed_date],
    ["地点或活动", record.signed_location],
    ["题词录文", record.inscription],
    ["收藏故事", record.story_note],
  ];
  return (
    <dl>
      {fields.map(
        ([label, value]) =>
          value && (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ),
      )}
    </dl>
  );
}

export function GrantEditor(props: Props) {
  const { book, session, onExpire, busy, setBusy, setChanged, onBack, onSaved, onRefresh } = props;
  const names = {
    ...imageNames,
    signature: "亲签照",
    spine: book.media_type === "book" ? "书脊" : "侧脊",
  };
  const [snapshot, setSnapshot] = useState<GrantSnapshot>();
  const [selection, setSelection] = useState<Grants>({ image_ids: [], signature_ids: [] });
  const [preview, setPreview] = useState(false);
  const [ready, setReady] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, session.signal]);
    loadGrants({ book, session, onExpire }, signal)
      .then((data) => {
        if (signal.aborted) return;
        setSnapshot(data);
        setSelection(data.initial);
      })
      .catch(() => {
        if (!signal.aborted) setError("未能读取同一版本的图片、签名与授权，请刷新收藏后重试。");
      });
    return () => controller.abort();
  }, [book, session, onExpire]);

  function choose(next: Grants) {
    setSelection(next);
    setChanged(true);
  }
  function stage(value: boolean) {
    setReady(new Set());
    setPreview(value);
  }
  const valid =
    snapshot &&
    selection.image_ids.every(
      (id) =>
        ready.has(id) &&
        snapshot.images.some(
          (image) =>
            image.id === id && canGrantImage(image, snapshot.signatures, selection.signature_ids),
        ),
    );
  async function save() {
    if (!preview || !valid || busy || error) return;
    setBusy(true);
    try {
      const item = await saveGrants({ book, session, onExpire }, selection);
      if (!session.signal.aborted) onSaved(item);
    } catch {
      if (!session.signal.aborted)
        setError("授权可能已变更，未能确认保存结果。请刷新收藏，核对当前公开内容。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="publish-preview grant-editor">
      <div className="editor-nav">
        <h2 id="editor-heading">{preview ? "公开内容预览" : "管理公开内容"}</h2>
        <button type="button" disabled={busy} onClick={error ? onRefresh : onBack}>
          {error ? "返回收藏" : "返回藏品"}
        </button>
      </div>
      <div className="editor-content" key={preview ? "preview" : "select"}>
        <strong>《{book.title}》</strong>
        <p>
          藏品基本信息保持公开。勾选签名会公开整份档案，包括签名人、日期、地点、题词和收藏故事。图片需单独勾选，原图说明不公开。
        </p>
        {preview ? (
          <p>以下档案与图片将对所有访客公开。未列出的授权将撤销，已保存的副本无法收回。</p>
        ) : (
          <p>
            已授权的图片和完整档案已勾选。仅公开过姓名的复杂档案需重新选择。撤选关联档案时，亲签照会自动撤选。
          </p>
        )}
        {!snapshot && !error && <p role="status">正在核对公开内容…</p>}
        {snapshot && (
          <>
            <h3>签名档案 · 已选 {selection.signature_ids.length} 份</h3>
            {snapshot.signatures.map((record) => {
              const selected = selection.signature_ids.includes(record.id);
              if (preview && !selected) return null;
              return (
                <div className="grant-entry" key={record.id}>
                  {preview ? (
                    <strong>{record.signer_name}</strong>
                  ) : (
                    <label>
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={() =>
                          choose(toggleGrant(selection, "signature_ids", record.id, snapshot))
                        }
                      />
                      公开签名档案 · {record.signer_name}
                    </label>
                  )}
                  <SignatureDetails record={record} />
                </div>
              );
            })}
            <h3>图片 · 已选 {selection.image_ids.length} 张</h3>
            {snapshot.images.map((image, index) => {
              const selected = selection.image_ids.includes(image.id);
              if (preview && !selected) return null;
              const allowed = canGrantImage(image, snapshot.signatures, selection.signature_ids);
              const label = `${names[image.image_type]} ${index + 1}`;
              const linked = snapshot.signatures.filter((record) => record.image_id === image.id);
              return (
                <div className="grant-entry" key={image.id}>
                  {preview ? (
                    <strong>{label}</strong>
                  ) : (
                    <label>
                      <input
                        type="checkbox"
                        checked={selected}
                        disabled={!selected && (!allowed || !ready.has(image.id))}
                        onChange={() =>
                          choose(toggleGrant(selection, "image_ids", image.id, snapshot))
                        }
                      />
                      公开{label}
                    </label>
                  )}
                  {linked.length > 0 && (
                    <p>关联档案 · {linked.map((record) => record.signer_name).join("、")}</p>
                  )}
                  {!allowed && (
                    <p>
                      仅可公开独立图片，或已勾选全部关联档案的亲签照。未关联档案的亲签照保持私密。
                    </p>
                  )}
                  <GrantPhoto
                    session={session}
                    book={book}
                    onExpire={onExpire}
                    id={image.id}
                    preview={preview}
                    loaded={(ok) =>
                      setReady((prior) => {
                        const next = new Set(prior);
                        if (ok) next.add(image.id);
                        else next.delete(image.id);
                        return next;
                      })
                    }
                  />
                </div>
              );
            })}
            {preview && !selection.image_ids.length && !selection.signature_ids.length && (
              <p>将撤销全部签名与图片授权，藏品本身仍然公开。</p>
            )}
          </>
        )}
      </div>
      <div className="editor-bottom">
        {error && <p role="alert">{error}</p>}
        <div className="book-actions" data-preview={preview}>
          {error ? (
            <button type="button" className="primary" onClick={onRefresh}>
              刷新收藏
            </button>
          ) : preview ? (
            <>
              <button
                type="button"
                className="primary"
                disabled={!valid || busy}
                onClick={() => void save()}
              >
                {busy ? "提交中…" : "确认更新授权"}
              </button>
              <button type="button" disabled={busy} onClick={() => stage(false)}>
                返回选择
              </button>
            </>
          ) : (
            <>
              <button
                className="danger"
                type="button"
                disabled={!selection.image_ids.length && !selection.signature_ids.length}
                onClick={() => choose({ image_ids: [], signature_ids: [] })}
              >
                取消全部授权
              </button>
              <button
                type="button"
                className="primary"
                disabled={!valid}
                onClick={() => stage(true)}
              >
                预览公开内容
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
