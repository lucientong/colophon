import { useEffect, useState } from "react";
import type { Book } from "../shared/books.ts";
import {
  type SignatureArchive,
  type SignatureRecord,
  signatureLimits,
  validSignatureDate,
} from "../shared/signatures.ts";
import type { Session } from "./books.ts";
import "./signature-editor.css";

type Props = {
  book: Book;
  session: Session;
  busy: boolean;
  changed: boolean;
  setBusy: (b: boolean) => void;
  setChanged: (b: boolean) => void;
  onBack: () => void;
  onExpire: () => void;
  onSaved: () => void;
  onRefresh: () => void;
};

export function SignatureEditor({
  book,
  session,
  busy,
  changed,
  setBusy,
  setChanged,
  onBack,
  onExpire,
  onSaved,
  onRefresh,
}: Props) {
  const [archive, setArchive] = useState<SignatureArchive>();
  const [record, setRecord] = useState<SignatureRecord>();
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [editing, setEditing] = useState(false);
  const [replaceDate, setReplaceDate] = useState(false);
  const [replacePhoto, setReplacePhoto] = useState(false);
  const legacyDate = record?.signed_date != null && !validSignatureDate(record.signed_date);
  const legacyPhoto =
    record?.image_id != null && !archive?.photos.some((p) => p.id === record.image_id);
  const base = `/api/admin/items/${encodeURIComponent(book.id)}`;
  const path = `${base}/signatures`;
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, session.signal, AbortSignal.timeout(15000)]);
    async function load() {
      const res = await fetch(path, { cache: "no-store", redirect: "error", signal });
      if (res.status === 401 || res.status === 403) return onExpire();
      if (!res.ok) throw new Error();
      const data: SignatureArchive = await res.json();
      if (signal.aborted) return;
      if (
        data.revision !== book.revision ||
        !Array.isArray(data.signatures) ||
        !Array.isArray(data.photos)
      )
        throw new Error();
      setArchive(data);
      setEditing(data.signatures.length === 0);
    }
    load().catch(() => {
      if (!controller.signal.aborted && !session.signal.aborted) {
        setError("签名档案未能载入或已更新，请刷新后重试。");
        setStale(true);
      }
    });
    return () => controller.abort();
  }, [path, book.revision, onExpire, session]);

  function choose(entry?: SignatureRecord) {
    setRecord(entry);
    setReplaceDate(false);
    setReplacePhoto(false);
    setEditing(true);
    setError("");
  }
  function back() {
    if (busy || (changed && !window.confirm("放弃本次签名档案修改？"))) return;
    setChanged(false);
    setError("");
    if (editing && archive?.signatures.length) setEditing(false);
    else onBack();
  }
  async function write(form?: FormData) {
    if (stale || busy || !archive) return;
    if (!form && (!record || !window.confirm("确认删除这条签名档案？关联照片将保留在私密图库。")))
      return;
    const fields = form
      ? Object.fromEntries(
          Object.keys(signatureLimits).map((key) => [
            key,
            String(form.get(key) ?? "").trim() || null,
          ]),
        )
      : {};
    if (form && !fields.signer_name) return setError("请填写签名人。");
    setBusy(true);
    setError("");
    try {
      const res = await fetch(path + (record ? `/${encodeURIComponent(record.id)}` : ""), {
        method: !form ? "DELETE" : record ? "PATCH" : "POST",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([session.signal, AbortSignal.timeout(15000)]),
        headers: { "Content-Type": "application/json", "X-CSRF-Token": session.csrfToken },
        body: JSON.stringify({
          ...fields,
          revision: archive.revision,
          ...(form && legacyDate && replaceDate && { replace_original_date: true }),
          ...(form && legacyPhoto && replacePhoto && { replace_original_photo: true }),
        }),
      });
      if (session.signal.aborted) return;
      if (res.status === 401 || res.status === 403) return onExpire();
      if (res.status === 400) return setError("请核对签名人、日期和文字长度。");
      if (!res.ok) throw new Error();
      onSaved();
    } catch {
      if (!session.signal.aborted) {
        setStale(true);
        setError("提交结果未确认，请刷新核对档案与照片。");
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="autographs"
      autoComplete="off"
      onChange={() => setChanged(true)}
      onSubmit={(e) => {
        e.preventDefault();
        if (editing) void write(new FormData(e.currentTarget));
      }}
    >
      <div className="editor-nav">
        <h2 id="editor-heading">签名档案</h2>
        <button type="button" disabled={busy} onClick={back}>
          返回
        </button>
      </div>
      <div className="editor-content" key={editing ? "edit" : "list"}>
        <p>《{book.title}》 · 仅自己可见</p>
        {!archive && !error && <p role="status">正在载入…</p>}
        {archive &&
          (editing ? (
            <fieldset disabled={busy || stale}>
              {legacyDate && (
                <div>
                  <p>原签名日期为「{record?.signed_date}」，日期选择器无法显示。默认保留原值。</p>
                  <label className="media-check">
                    <input
                      type="checkbox"
                      checked={replaceDate}
                      onChange={(e) => setReplaceDate(e.currentTarget.checked)}
                    />
                    确认替换原日期，留空则清除
                  </label>
                </div>
              )}
              <div className="book-pair">
                <label>
                  签名人 *
                  <input
                    name="signer_name"
                    required
                    maxLength={signatureLimits.signer_name}
                    defaultValue={record?.signer_name}
                  />
                </label>
                <label>
                  签名日期
                  <input
                    name="signed_date"
                    type="date"
                    disabled={legacyDate && !replaceDate}
                    defaultValue={legacyDate ? "" : (record?.signed_date ?? "")}
                  />
                </label>
              </div>
              <label>
                签名地点或活动
                <input
                  name="signed_location"
                  maxLength={signatureLimits.signed_location}
                  defaultValue={record?.signed_location ?? ""}
                />
              </label>
              <label>
                题词录文
                <textarea
                  name="inscription"
                  rows={3}
                  maxLength={signatureLimits.inscription}
                  defaultValue={record?.inscription ?? ""}
                />
              </label>
              <label>
                收藏故事
                <textarea
                  name="story_note"
                  rows={3}
                  maxLength={signatureLimits.story_note}
                  defaultValue={record?.story_note ?? ""}
                />
              </label>
              {legacyPhoto && (
                <div>
                  <p>原关联图片「{record?.image_id}」不在亲签照列表中。默认保留原关联。</p>
                  <label className="media-check">
                    <input
                      type="checkbox"
                      checked={replacePhoto}
                      onChange={(e) => setReplacePhoto(e.currentTarget.checked)}
                    />
                    确认更换原关联，未选新图则解除关联
                  </label>
                </div>
              )}
              {archive.photos.length ? (
                <fieldset className="autograph-photos" disabled={legacyPhoto && !replacePhoto}>
                  <legend>关联亲签照</legend>
                  <label>
                    <input
                      type="radio"
                      name="image_id"
                      value=""
                      defaultChecked={!record?.image_id || (legacyPhoto && replacePhoto)}
                    />
                    不关联
                  </label>
                  {archive.photos.map((p, i) => (
                    <label key={p.id}>
                      <input
                        type="radio"
                        name="image_id"
                        value={p.id}
                        defaultChecked={p.id === record?.image_id}
                      />
                      <img
                        src={`${base}/images/${encodeURIComponent(p.id)}?size=thumb`}
                        alt=""
                        loading="lazy"
                      />
                      <span>{p.caption || `亲签照 ${i + 1}`}</span>
                    </label>
                  ))}
                </fieldset>
              ) : (
                !legacyPhoto && <p>可先保存文字，上传亲签照后再关联。</p>
              )}
            </fieldset>
          ) : (
            archive.signatures.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className="autograph-entry"
                onClick={() => choose(entry)}
              >
                <span>
                  <strong>{entry.signer_name}</strong>　{entry.signed_date}
                </span>
                {entry.signed_location && <span>{entry.signed_location}</span>}
                {entry.inscription && <q>{entry.inscription}</q>}
                {entry.image_id && <small>已关联亲签照</small>}
              </button>
            ))
          ))}
      </div>
      <div className="editor-bottom">
        {error && <p role="alert">{error}</p>}
        <div className="book-actions">
          {stale ? (
            <button type="button" onClick={onRefresh}>
              刷新核对
            </button>
          ) : (
            archive &&
            (editing ? (
              <>
                {record && (
                  <button
                    type="button"
                    disabled={busy}
                    className="danger"
                    onClick={() => void write()}
                  >
                    删除档案
                  </button>
                )}
                <button type="submit" className="primary" disabled={busy}>
                  {busy ? "保存中…" : "保存签名"}
                </button>
              </>
            ) : (
              <button type="button" className="primary" onClick={() => choose()}>
                新增签名
              </button>
            ))
          )}
        </div>
      </div>
    </form>
  );
}
