import { useEffect, useRef, useState } from "react";
import { barcode } from "../shared/barcode.ts";
import type { Book } from "../shared/books.ts";
import type { Session } from "./books.ts";
import { CoverCrop } from "./cover-crop.tsx";
import { checkImages, requestImages } from "./private-images.ts";

type Edition = Pick<Book, "media_type" | "identifier_value" | "metadata"> & {
  id?: string;
  title?: string | null;
  creator?: string | null;
};

type Props = {
  session: Session;
  book: Edition;
  defer?: boolean;
  books?: Book[];
  onExpire: () => void;
  onSave: (file: File, credit: string) => void;
};

type Suggestion = { file: File; credit: string; label: string };

function edition(book: Edition) {
  const code = barcode(book.identifier_value);
  if (!code || code.value.length === 8) return;
  if (book.media_type === "book" && code.kind.startsWith("ISBN"))
    return { medium: "book", code: code.key };
  if (book.media_type === "vinyl" && code.value.length >= 12)
    return { medium: book.metadata?.format === "cd" ? "cd" : "vinyl", code: code.key };
}

const prefix = "封面来源 · ";
const commons = /^封面来源 · Wikimedia Commons · (CC0|公有领域) · ([1-9]\d{0,15})$/;
const own = /^封面来源 · 我的收藏 · [a-zA-Z0-9-]{1,70}$/;

const localCredit = "封面来源 · 本地选图";
const separator = " ｜ ";

function coverCredit(caption: string | null) {
  const credit = caption?.split(separator, 1)[0];
  return credit && (commons.test(credit) || own.test(credit) || credit === localCredit)
    ? credit
    : null;
}

export function imageNote(caption: string | null) {
  const credit = coverCredit(caption);
  return credit ? (caption ?? "").slice(credit.length + separator.length) : (caption ?? "");
}

export function withCredit(caption: string, credit?: string) {
  return [credit, caption.trim()].filter(Boolean).join(separator);
}

export function Credit({ caption }: { caption: string }) {
  const credit = coverCredit(caption);
  if (!credit) return <span>{caption}</span>;
  const parts = credit.match(commons);
  const note = imageNote(caption);
  return (
    <>
      {parts ? (
        <a
          href={`https://commons.wikimedia.org/?curid=${parts[2]}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          Wikimedia Commons · {parts[1]} ↗
        </a>
      ) : (
        <span>{credit === localCredit ? "本地选图" : "来自我的收藏"}</span>
      )}
      {note && ` · ${note}`}
    </>
  );
}

type Reference = { id: string; title: string };
async function online(
  session: Session,
  onExpire: () => void,
  medium: string,
  code: string,
  signal: AbortSignal,
  reference: boolean,
): Promise<Suggestion | string | Reference> {
  const res = await fetch("/api/admin/scan/cover", {
    method: "POST",
    signal,
    cache: "no-store",
    redirect: "error",
    headers: { "X-CSRF-Token": session.csrfToken, "Content-Type": "application/json" },
    body: JSON.stringify({ medium, code, ...(reference ? { reference: "openlibrary" } : {}) }),
  });
  if (res.status === 403 || res.status === 401) onExpire();
  if (!res.ok) throw Error();
  const mime = res.headers.get("content-type");
  if (mime?.startsWith("application/json")) {
    const { status, id, title, code: actual } = await res.json();
    if (reference) {
      if (status === "missing")
        return "Open Library 暂无可核对的同版封面。可按书名查图，或拍照校正。";
      if (
        status === "reference" &&
        actual === code &&
        typeof id === "string" &&
        /^[1-9]\d{0,11}$/.test(id) &&
        typeof title === "string"
      )
        return { id, title };
    }
    if (status === "missing") return "未找到唯一匹配的图片。可到原站核对版本，或上传实拍。";
    if (status === "unverified") return "无法确认图片许可或规格，未下载。可上传自己的实拍。";
    if (status === "limited") return "图片来源请求过多，请稍后再试。";
    throw Error();
  }
  if (reference) throw Error();
  const id = res.headers.get("x-cover-page");
  const license = res.headers.get("x-cover-license");
  if (
    !id ||
    !/^[1-9]\d{0,15}$/.test(id) ||
    !(license === "CC0" || license === "Public domain") ||
    !(mime === "image/jpeg" || mime === "image/png")
  )
    throw Error();
  const file = new File([await res.blob()], "cover", { type: mime });
  const credit = `${prefix}Wikimedia Commons · ${license === "CC0" ? "CC0" : "公有领域"} · ${id}`;
  return { file, credit, label: "开放许可候选图" };
}

async function local(session: Session, onExpire: () => void, source: Book, signal: AbortSignal) {
  const res = await requestImages(session, source.id, signal, onExpire);
  const pic = checkImages(await res.json(), source.revision).images.find(
    (i) => i.image_type === "cover",
  );
  if (!pic) return "这件收藏还没有封面。";
  const full = await requestImages(session, source.id, signal, onExpire, {
    id: pic.id,
    size: "full",
  });
  const blob = await full.blob();
  if (blob.type !== "image/webp") throw Error();
  // Keep machine-generated credits across copies, never another item's notes or permissions.
  return {
    file: new File([blob], "cover.webp", { type: blob.type }),
    credit: coverCredit(pic.caption) ?? `${prefix}我的收藏 · ${pic.id}`,
    label: source.title,
  };
}

export function CoverLookup({ book, books, session, onExpire, onSave, defer }: Props) {
  const [opened, setOpened] = useState(false);
  const [photo, setPhoto] = useState<File>();
  const [reference, setReference] = useState<Reference>();
  const [loaded, setLoaded] = useState(false);
  const [candidate, setCandidate] = useState<Suggestion & { url: string }>();
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  useEffect(() => {
    if (!reference || loaded) return;
    const timer = setTimeout(() => {
      setReference(undefined);
      setNotice("原站缩图读取超时，请稍后再试或拍照校正。");
    }, 8000);
    return () => clearTimeout(timer);
  }, [reference, loaded]);
  const target = edition(book);
  if (!target) return null;
  const { medium, code } = target;
  const sources =
    books?.filter((other) => {
      if (other.id === book.id || !other.has_images || other.media_type !== book.media_type)
        return false;
      const match = edition(other);
      return match?.medium === medium && match.code === code;
    }) ?? [];
  async function lookup(source?: Book | "openlibrary") {
    current.current?.abort();
    const token = new AbortController();
    current.current = token;
    const signal = AbortSignal.any([session.signal, token.signal, AbortSignal.timeout(20000)]);
    setPending(true);
    setNotice("");
    setReference(undefined);
    setLoaded(false);
    setCandidate(undefined);
    try {
      const result =
        source && source !== "openlibrary"
          ? await local(session, onExpire, source, signal)
          : await online(session, onExpire, medium, code, signal, source === "openlibrary");
      signal.throwIfAborted();
      if (typeof result === "string") return setNotice(result);
      if (!("file" in result)) return setReference(result);
      const bitmap = await createImageBitmap(result.file);
      bitmap.close();
      signal.throwIfAborted();
      const url = URL.createObjectURL(result.file);
      token.signal.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true });
      setCandidate({ ...result, url });
    } catch {
      if (!token.signal.aborted && !session.signal.aborted)
        setNotice("暂时无法读取封面，请重试或上传实拍。");
    } finally {
      if (!token.signal.aborted) setPending(false);
    }
  }
  const release = book.metadata?.discogs_id;
  const title = book.title?.trim();
  const search = (terms: string) =>
    `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(`${terms} 封面`)}`;
  const original = `https://openlibrary.org/isbn/${code}`;
  const external = { target: "_blank", rel: "noopener noreferrer" };
  return (
    <details className="cover-lookup" onToggle={(e) => setOpened(e.currentTarget.open)}>
      <summary>
        匹配封面 · 拍照校正{sources.length > 0 ? ` · ${sources.length} 件同码收藏有图` : ""}
      </summary>
      {photo ? (
        <CoverCrop
          file={photo}
          defer={defer}
          onSave={onSave}
          onCancel={() => setPhoto(undefined)}
        />
      ) : (
        <>
          {opened && (
            <label className="photo-choice">
              拍照或选图 · 四角校正
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  if (!file) return;
                  current.current?.abort();
                  setPending(false);
                  setNotice("");
                  setReference(undefined);
                  setCandidate(undefined);
                  setPhoto(file);
                }}
              />
            </label>
          )}
          {sources.length > 0 && (
            <div>
              <p>先看看同码、同介质的收藏</p>
              {sources.map((source) => (
                <button
                  key={source.id}
                  type="button"
                  disabled={pending}
                  onClick={() => void lookup(source)}
                >
                  查看《{source.title}》#{source.id.slice(-6)} 的封面
                </button>
              ))}
            </div>
          )}
          {medium === "book" && (
            <>
              <p>用 ISBN {code} 向 Open Library 查同版书封。原站缩图仅供核对。</p>
              <button type="button" disabled={pending} onClick={() => void lookup("openlibrary")}>
                查同版书封
              </button>
              <a
                {...external}
                href={`https://books.google.com/books?vid=ISBN${code}&printsec=frontcover`}
              >
                Google Books 核对 ↗
              </a>
              {reference && (
                <div>
                  <a {...external} href={original}>
                    <img
                      referrerPolicy="no-referrer"
                      alt="Open Library 参考封面"
                      style={{ display: loaded ? "block" : "none" }}
                      src={`https://covers.openlibrary.org/b/id/${reference.id}-M.jpg?default=false`}
                      onLoad={(event) => {
                        const el = event.currentTarget;
                        if (Math.min(el.naturalWidth, el.naturalHeight) >= 64) setLoaded(true);
                        else {
                          setReference(undefined);
                          setNotice("原站缩图太小，无法核对。");
                        }
                      }}
                      onError={() => {
                        setReference(undefined);
                        setNotice("原站缩图不可用，可拍照或选图。");
                      }}
                    />
                    Open Library · 《{reference.title}》 ↗
                  </a>
                  <p>{loaded ? "请与手中版本核对。此图不保存。" : "正在读取原站缩图…"}</p>
                </div>
              )}
              <div className="cover-links">
                <a {...external} href={search(code)}>
                  按 ISBN 查图 ↗
                </a>
                {title && (
                  <a
                    {...external}
                    href={search([title, book.creator?.trim()].filter(Boolean).join(" "))}
                  >
                    按书名和作者查图 ↗
                  </a>
                )}
              </div>
              <p>查图会向 Google 提交所选关键词。结果可能是其他版本，请核对并确认使用权限。</p>
            </>
          )}
          <p>向 Wikidata 发送条码和介质，查找 Wikimedia Commons 的 CC0 或公有领域图片。</p>
          <button type="button" disabled={pending} onClick={() => void lookup()}>
            联网查找开放封面
          </button>
          <a
            {...external}
            href={
              medium === "book"
                ? original
                : release && /^\d+$/.test(release)
                  ? `https://www.discogs.com/release/${release}`
                  : `https://musicbrainz.org/search?query=barcode%3A${code}&type=release&method=indexed`
            }
          >
            原站核对 ↗
          </a>
          {pending || notice ? <p role="status">{pending ? "查找封面中…" : notice}</p> : null}
          {candidate && (
            <div>
              <img src={candidate.url} alt="候选封面" />
              <p>
                {candidate.label} · <Credit caption={candidate.credit} />
              </p>
              <p>请核对版次、图面和使用权限。保存为独立私密图片，公开需另行授权。</p>
              <button
                type="button"
                className="primary"
                onClick={() => onSave(candidate.file, candidate.credit)}
              >
                {defer ? "确认选为私密封面" : "确认并保存私密封面"}
              </button>
            </div>
          )}
        </>
      )}
    </details>
  );
}
