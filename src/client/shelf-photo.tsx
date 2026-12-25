import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { Shelf } from "../shared/shelves.ts";
import type { Session } from "./books.ts";
import { ImageError, imageUrl, photoForm } from "./private-images.ts";
import "./shelf-photo.css";

type Props = {
  shelf: Shelf;
  session: Session;
  onExpire: () => void;
  refresh: () => void;
};

export function ShelfPhoto(props: Props) {
  return <PhotoEditor key={JSON.stringify([props.shelf.id, props.shelf.revision])} {...props} />;
}

function PhotoEditor({ shelf, session, onExpire, refresh }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [src, setSrc] = useState("");
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outdated, setOutdated] = useState<Shelf | null>(null);
  const stale = outdated === shelf;
  const [message, setMessage] = useState("");
  const url = `/api/admin/shelves/${encodeURIComponent(shelf.id)}/photo`;
  const expire = useEffectEvent(onExpire);

  useEffect(() => () => request.current?.abort(), []);
  const preview =
    shelf.has_photo && !stale
      ? `${url}?size=${expanded ? "full" : "thumb"}${attempt ? `&retry=${attempt}` : ""}`
      : null;
  useEffect(() => {
    if (!preview) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([session.signal, controller.signal]);
    setFailed(false);
    setSrc("");
    fetch(preview, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    })
      .then((response) => {
        if (!signal.aborted && (response.status === 401 || response.status === 403)) expire();
        if (!response.ok) throw new Error();
        return imageUrl(response, signal);
      })
      .then((value) => {
        if (!signal.aborted) setSrc(value);
      })
      .catch(() => {
        if (!signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [preview, session.signal]);

  async function save(file?: File) {
    if (request.current || stale || session.signal.aborted) return;
    if (!file && !window.confirm("移除这张格位实景照片？")) return;
    const controller = new AbortController();
    request.current = controller;
    const signal = AbortSignal.any([controller.signal, session.signal]);
    setBusy(true);
    setMessage("");
    try {
      const headers = { "X-CSRF-Token": session.csrfToken };
      const body = file
        ? await photoForm(file, shelf.revision, "shelf")
        : JSON.stringify({ revision: shelf.revision });
      signal.throwIfAborted();
      const response = await fetch(url, {
        method: file ? "PUT" : "DELETE",
        body,
        headers: file ? headers : { ...headers, "Content-Type": "application/json" },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
      });
      signal.throwIfAborted();
      if (response.status === 401 || response.status === 403) return onExpire();
      if (response.status === 400 || response.status === 413)
        throw new ImageError("照片格式或大小不符合要求，请重新选择。");
      if (response.status === 409 || response.status === 404) {
        setOutdated(shelf);
        setMessage("格位已变更，请刷新后核对照片。");
        return;
      }
      if (response.status !== 204) throw new Error();
      setOutdated(shelf);
      setMessage("照片已更新。");
      refresh();
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ImageError) setMessage(error.message);
      else {
        setOutdated(shelf);
        setMessage("无法确认照片是否更新，请刷新后核对。");
      }
    } finally {
      request.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <section className="shelf-photo" aria-label="格位实景">
      <div className="shelf-photo-actions">
        <strong>格位实景</strong>
        <input
          hidden
          ref={input}
          type="file"
          accept="image/*"
          aria-label="选择格位照片"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void save(file);
          }}
        />
        {stale ? (
          <button
            type="button"
            onClick={() => {
              setMessage("");
              refresh();
            }}
          >
            刷新格位
          </button>
        ) : (
          <>
            <button type="button" disabled={busy} onClick={() => input.current?.click()}>
              {shelf.has_photo ? "替换照片" : "上传照片"}
            </button>
            {shelf.has_photo && (
              <button type="button" disabled={busy} onClick={() => void save()}>
                移除照片
              </button>
            )}
          </>
        )}
      </div>
      <p>实景可能包含私密藏品，仅自己可见。</p>
      {preview && (
        <>
          <button
            type="button"
            className="shelf-photo-view"
            aria-expanded={expanded}
            onClick={() => {
              if (failed && !expanded) setAttempt(attempt + 1);
              else {
                setSrc("");
                setFailed(false);
                setExpanded(!expanded);
              }
            }}
          >
            {!expanded && src && !failed && (
              <img
                src={src}
                alt={`${shelf.code} ${shelf.name} 实景`}
                onError={() => setFailed(true)}
              />
            )}
            <span>
              {expanded ? "收起照片" : failed ? "重新加载照片" : src ? "放大查看" : "读取中…"}
            </span>
          </button>
          {expanded &&
            (failed ? (
              <button type="button" onClick={() => setAttempt(attempt + 1)}>
                重新加载照片
              </button>
            ) : src ? (
              // biome-ignore lint/a11y/noNoninteractiveTabindex: Allow arrow-key panning in browsers without focusable scroll containers.
              <section className="shelf-photo-pan" aria-label="滚动查看格位照片细节" tabIndex={0}>
                <img
                  src={src}
                  alt={`${shelf.code} ${shelf.name} 实景`}
                  onError={() => setFailed(true)}
                />
              </section>
            ) : (
              <span>读取中…</span>
            ))}
        </>
      )}
      <div role="status">{busy ? "正在更新照片…" : message}</div>
    </section>
  );
}
