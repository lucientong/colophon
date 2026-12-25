import { useEffect, useRef, useState } from "react";
import { maxClueBytes, maxClueLength, validClue } from "../shared/clues.ts";
import type { LookupResult } from "../shared/lookup.ts";
import type { Session } from "./books.ts";
import { SearchEntry } from "./search-entry.tsx";
import "./clue-lookup.css";

type Photo = { file: File; preview: string; edge: number };

// Re-encode pixels locally. Neither the original filename nor EXIF belongs in a lookup.
async function resize(file: File): Promise<Photo> {
  if (file.size > 16 * 1024 * 1024 || !/^image\/(jpeg|png|webp|heic|heif)$/.test(file.type))
    throw new Error();
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  try {
    for (const edge of [960, 768]) {
      const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error();
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", edge === 960 ? 0.84 : 0.7),
      );
      if (blob?.type !== "image/jpeg" || blob.size > maxClueBytes) continue;
      const preview = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error());
        reader.onload = () => resolve(String(reader.result));
        reader.readAsDataURL(blob);
      });
      return {
        file: new File([blob], "cover.jpg", { type: "image/jpeg" }),
        preview,
        edge: Math.max(canvas.width, canvas.height),
      };
    }
    throw new Error();
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

type Props = {
  session: Session;
  onExpire: () => void;
  disabled: boolean;
  start?: string;
  cover?: File;
  setCover: (file?: File) => void;
};

export function ClueLookup({ session, onExpire, disabled, start, cover, setCover }: Props) {
  const [expanded, setExpanded] = useState(start !== undefined);
  const [text, setText] = useState(start ?? "");
  const [photo, setPhoto] = useState<Photo>();
  const [attach, setAttach] = useState(false);
  const [answer, setAnswer] = useState<LookupResult>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | undefined>(undefined);
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const clue = text.trim();
  const hasImage = !!photo && attach;
  const valid = validClue(clue, hasImage);
  function clear() {
    setNotice("");
    setAnswer(undefined);
  }
  function discard() {
    clear();
    setPhoto(undefined);
    setCover(undefined);
    setAttach(false);
  }
  async function pick(file: File) {
    if (pending.current || disabled) return;
    discard();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setNotice("正在本机压缩…");
    try {
      const next = await resize(file);
      if (controller.signal.aborted || session.signal.aborted) return;
      setPhoto(next);
      setNotice("");
    } catch {
      setNotice("照片未添加，请换一张 16 MB 以内的 JPEG、PNG 或 WebP。");
    } finally {
      pending.current = undefined;
      setBusy(false);
    }
  }

  async function consult() {
    if (pending.current || disabled || !session.gemini || session.signal.aborted || !valid) return;
    const description = clue ? `线索「${clue}」` : "";
    const outgoing = hasImage
      ? [description, "当前预览的 1 张压缩图"].filter(Boolean).join("和")
      : `${description}，不发送照片`;
    if (
      !window.confirm(
        `本次将发送${outgoing}，由 Gemini 结合 Google 搜索查询，可能收费。请确认没有防伪码、个人信息或私人备注。继续吗？`,
      )
    )
      return;
    const controller = new AbortController();
    pending.current = controller;
    const signal = AbortSignal.any([controller.signal, session.signal, AbortSignal.timeout(12500)]);
    setBusy(true);
    setAnswer(undefined);
    setNotice("正在查询，结果仅供核对…");
    try {
      const response = await fetch("/api/admin/scan/clue", {
        method: "POST",
        cache: "no-store",
        redirect: "error",
        signal,
        headers: { "Content-Type": "application/json", "X-CSRF-Token": session.csrfToken },
        body: JSON.stringify({
          clue,
          ...(attach && photo
            ? { image: photo.preview.slice(photo.preview.indexOf(",") + 1) }
            : {}),
        }),
      });
      if (response.status === 403 || response.status === 401) return onExpire();
      if (response.status === 400 || response.status === 413)
        return setNotice("请核对线索，或换一张清晰的近照。");
      if (!response.ok) throw new Error();
      const result: LookupResult = await response.json();
      signal.throwIfAborted();
      if (!result.guidance) {
        const status = result.attempts?.[0]?.status;
        setNotice(
          status === "limited"
            ? "查询太频繁，请稍后再试。"
            : status === "timeout"
              ? "查询超时，可稍后重试。"
              : "暂未获得参考，可换个线索或直接填写。",
        );
        return;
      }
      setNotice("");
      setAnswer(result);
      setExpanded(false);
    } catch {
      if (!controller.signal.aborted && !session.signal.aborted)
        setNotice("查询未完成，请稍后再试。");
    } finally {
      pending.current = undefined;
      setBusy(false);
    }
  }

  return (
    <section className="clue-panel" aria-label="无条码补查">
      <button
        className="clue-toggle"
        type="button"
        disabled={disabled}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {answer ? "调整线索或照片" : "没条码？输线索/拍照查"}
        <span aria-hidden="true">{expanded ? "−" : "＋"}</span>
      </button>
      {expanded && (
        <fieldset disabled={busy || disabled}>
          <label>
            商品线索
            <input
              type="text"
              value={text}
              maxLength={maxClueLength}
              placeholder="套装号、型号或作品名和特征"
              onChange={(event) => {
                clear();
                setText(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.preventDefault();
              }}
            />
          </label>
          {clue && !valid && <p>请只填简短商品线索。标准条码请用扫码，勿填网址或个人信息。</p>}
          <input
            hidden
            ref={picker}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
            aria-label="选择一张实拍图"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void pick(file);
            }}
          />
          <div className="clue-photo">
            {photo && <img src={photo.preview} alt="待核对的压缩图" />}
            <button type="button" onClick={() => picker.current?.click()}>
              {photo ? "换图" : "拍照或选一张图"}
            </button>
            {photo && (
              <button type="button" onClick={discard}>
                移除照片
              </button>
            )}
          </div>
          {photo && (
            <>
              <label className="media-check">
                <input
                  type="checkbox"
                  checked={attach}
                  onChange={(event) => {
                    clear();
                    setAttach(event.target.checked);
                  }}
                />
                附图查询 · 最长边 {photo.edge} px
              </label>
              <label className="media-check">
                <input
                  type="checkbox"
                  checked={!!cover}
                  onChange={(event) => setCover(event.target.checked ? photo.file : undefined)}
                />
                同时存为封面 · 仅自己可见
              </label>
            </>
          )}
          <p>只将线索和勾选的压缩图发给 Gemini 联网查询。请避开防伪码、签名和个人信息。</p>
          <button
            className="clue-submit"
            type="button"
            disabled={!valid}
            onClick={() => void consult()}
          >
            {hasImage ? "附图查询" : "仅查文字"} · 可能收费
          </button>
        </fieldset>
      )}
      {!expanded && cover && <p>保存时会同时存为私密封面。</p>}
      {notice && <p role="status">{notice}</p>}
      <SearchEntry result={answer} />
    </section>
  );
}
