import { useEffect, useRef, useState } from "react";
import type { Book } from "../shared/books.ts";
import {
  type ImageList,
  type ImageType,
  imageTypes,
  type PrivateImage,
} from "../shared/private-images.ts";
import type { Session } from "./books.ts";
import { CoverLookup, Credit, imageNote, withCredit } from "./cover-lookup.tsx";
import { checkImages, ImageError, imageForm, imageUrl, requestImages } from "./private-images.ts";
import "./image-manager.css";

const names = { cover: "封面", spine: "侧脊", signature: "亲签", obi: "侧标", detail: "实拍" };
type Access = { session: Session; item: string; onExpire: () => void };
type Props = Access & {
  book: Book;
  books?: Book[];
  revision: number;
  title: string;
  stale: boolean;
  setStale: (value: boolean) => void;
  busy: boolean;
  setBusy: (value: boolean) => void;
  onChange: (list: ImageList) => void;
  onBack: () => void;
  onReviewGrants?: () => void;
  onRefresh: () => void;
};

function Photo({
  access: { session, item, onExpire },
  image,
  size,
}: {
  access: Access;
  image: PrivateImage;
  size: "thumb" | "full";
}) {
  const [src, setSrc] = useState("");
  const [failed, setFailed] = useState(false);

  const id = image.id;
  useEffect(() => {
    if (failed) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([session.signal, controller.signal]);
    requestImages(session, item, signal, onExpire, { id, size })
      .then((response) => imageUrl(response, signal))
      .then((url) => {
        if (!signal.aborted) setSrc(url);
      })
      .catch(() => {
        if (!signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [session, item, onExpire, id, size, failed]);
  if (failed)
    return (
      <button
        type="button"
        onClick={() => {
          setFailed(false);
          setSrc("");
        }}
      >
        重新加载
      </button>
    );
  if (!src) return <span>读取中…</span>;
  return (
    <img src={src} alt={image.caption || names[image.image_type]} onError={() => setFailed(true)} />
  );
}

export function Gallery({
  access,
  images,
  start,
  close,
}: {
  access: Access;
  images: PrivateImage[];
  start: number;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(start);
  const [zoom, setZoom] = useState(1);
  const image = images[index];
  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => modal?.close();
  }, []);
  function turn(step: number) {
    setIndex((index + step + images.length) % images.length);
    setZoom(1);
  }
  if (!image) return null;
  return (
    <dialog
      className="image-viewer"
      aria-label="高清画廊"
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
      onKeyDown={(event) => {
        if (zoom === 1 && event.key === "ArrowLeft") turn(-1);
        if (zoom === 1 && event.key === "ArrowRight") turn(1);
      }}
    >
      <div className="editor-nav">
        <span aria-live="polite">
          {names[image.image_type]} · {index + 1} / {images.length}
        </span>
        <button type="button" onClick={close}>
          关闭
        </button>
      </div>
      <div className="photo-pan" key={image.id}>
        <div style={{ width: `${zoom * 100}%`, height: `${zoom * 100}%` }}>
          <Photo access={access} image={image} size="full" />
        </div>
      </div>
      <div className="photo-controls">
        <button type="button" disabled={images.length < 2} onClick={() => turn(-1)}>
          上一张
        </button>
        <button
          type="button"
          aria-label="缩小"
          disabled={zoom <= 1}
          onClick={() => setZoom(zoom - 1)}
        >
          −
        </button>
        <button type="button" aria-label="还原大小" onClick={() => setZoom(1)}>
          {zoom}×
        </button>
        <button
          type="button"
          aria-label="放大"
          disabled={zoom >= 6}
          onClick={() => setZoom(zoom + 1)}
        >
          ＋
        </button>
        <button type="button" disabled={images.length < 2} onClick={() => turn(1)}>
          下一张
        </button>
      </div>
    </dialog>
  );
}

export function ImageManager(props: Props) {
  const { item, session, onExpire, onBack, onRefresh, onChange, busy, setBusy, revision } = props;
  const [images, setImages] = useState<PrivateImage[]>();
  const [replaced, setReplaced] = useState<Record<string, number>>({});
  const [type, setType] = useState<ImageType>("cover");
  const [caption, setCaption] = useState("");
  const [active, setActive] = useState<number>();
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const { stale, setStale, onReviewGrants } = props;
  const [initial] = useState(revision);
  const pending = useRef<AbortController | null>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const hasCover = images?.some((image) => image.image_type === "cover");

  useEffect(() => {
    back.current?.focus();
    const controller = new AbortController();
    pending.current = controller;
    const signal = AbortSignal.any([session.signal, controller.signal]);
    requestImages(session, item, signal, onExpire)
      .then((response) => response.json())
      .then((data) => {
        if (signal.aborted) return;
        const list = checkImages(data, initial).images;
        setType(list.some((image) => image.image_type === "cover") ? "detail" : "cover");
        setImages(list);
      })
      .catch(() => {
        if (!signal.aborted) {
          setStale(true);
          setError("图片列表不可用或藏品已更新，请刷新收藏。");
        }
      });
    return () => controller.abort();
  }, [item, session, onExpire, initial, setStale]);

  async function write(files: File[], target?: PrivateImage, credit?: string) {
    const controller = pending.current;
    if (!controller || !images || busy || stale || (target && onReviewGrants)) return;
    const signal = AbortSignal.any([controller.signal, session.signal]);
    if (!files.length && (!target || !window.confirm(`永久删除这张${names[target.image_type]}？`)))
      return;
    if (
      files.length &&
      target &&
      !window.confirm(`替换这张${names[target.image_type]}？原图将无法恢复。`)
    )
      return;
    setBusy(true);
    setError("");
    let saved = 0;
    try {
      const description = target ? imageNote(target.caption) : withCredit(caption, credit);
      if (description.length > 500)
        throw new ImageError("图片说明与来源合计超过 500 字，请先缩短说明。");
      do {
        const file = files[saved];
        const version = revision + saved;
        setStatus(file ? `正在处理第 ${saved + 1} / ${files.length} 张…` : "正在删除…");
        signal.throwIfAborted();
        const operation = file
          ? await imageForm(file, target?.image_type ?? type, version, description, target?.id)
          : { id: target?.id ?? "", revision: version };
        const response = await requestImages(session, item, signal, onExpire, operation);
        const list = checkImages(await response.json(), version + 1);
        signal.throwIfAborted();
        if (target && file) setReplaced((old) => ({ ...old, [target.id]: list.revision }));
        setImages(list.images);
        onChange(list);
        saved++;
      } while (saved < files.length);
      if (!target) {
        setCaption("");
        if (type === "cover") setType("detail");
      }
      if (!files.length && target?.image_type === "cover") setType("cover");
      setStatus(
        !files.length
          ? "图片已删除"
          : target
            ? "图片已替换"
            : `已保存 ${saved} 张${onReviewGrants ? "私密" : ""}图片`,
      );
    } catch (reason) {
      if (signal.aborted) return;
      feedback.current?.scrollIntoView({ block: "center" });
      setStatus(saved ? `已保存前 ${saved} 张。` : "");
      if (reason instanceof ImageError) setError(reason.message);
      else {
        setError("无法确认操作结果，请刷新收藏后核对。");
        setStale(true);
      }
    } finally {
      setBusy(false);
    }
  }

  function picker(target?: PrivateImage) {
    const single = !!target || type === "cover";
    return (
      <label className="photo-choice">
        {target ? "换图" : single ? "选择并上传" : "选择并上传（可多选）"}
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
          multiple={!single}
          disabled={busy || stale || !images}
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
            if (files.length) void write(files, target);
          }}
        />
      </label>
    );
  }
  return (
    <div className="image-manager">
      <div className="editor-nav">
        <h2 id="editor-heading">管理图片</h2>
        <button ref={back} type="button" disabled={busy} onClick={stale ? onRefresh : onBack}>
          {stale ? "刷新收藏" : onReviewGrants ? "返回藏品" : "返回编辑"}
        </button>
      </div>
      <div className="editor-content">
        <strong>《{props.title}》</strong>
        {onReviewGrants && (
          <p>新增图片仅自己可见，已有公开内容不变。换图或删除需先将藏品转为私密。</p>
        )}
        <p>{!onReviewGrants && "图片仅自己可见。"}只上传压缩图和缩略图，请自行保存原件。</p>
        <fieldset disabled={busy || stale || !images}>
          <div className="book-pair">
            <label>
              图片类型
              <select value={type} onChange={(event) => setType(event.target.value as ImageType)}>
                {imageTypes.map((key) => (
                  <option value={key} key={key} disabled={key === "cover" && hasCover}>
                    {names[key]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              说明（选填）
              <input
                placeholder="应用于本批图片"
                value={caption}
                maxLength={500}
                onChange={(event) => setCaption(event.target.value)}
              />
            </label>
          </div>
          {type === "signature" && (
            <p>
              {onReviewGrants
                ? "亲签照需关联签名档案才能公开。请先转为私密，再关联档案。"
                : "上传亲签照后，请到签名档案中关联图片。"}
            </p>
          )}
          {picker()}
          {images && type === "cover" && !hasCover && (
            <CoverLookup
              book={props.book}
              books={props.books}
              session={session}
              onExpire={onExpire}
              onSave={(file, credit) => void write([file], undefined, credit)}
            />
          )}
        </fieldset>
        <p ref={feedback} role="status">
          {status ||
            (!images && !error ? "正在读取图片…" : images?.length === 0 ? "尚未添加图片" : "")}
        </p>
        {error && <p role="alert">{error}</p>}
        <div className="photo-grid">
          {images?.map((image, index) => (
            <div key={image.id}>
              <div className="photo-frame">
                <Photo key={replaced[image.id]} access={props} image={image} size="thumb" />
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`查看高清${names[image.image_type]}${index + 1}`}
                  onClick={() => setActive(index)}
                />
              </div>
              <p>
                {names[image.image_type]}
                {image.caption && (
                  <>
                    {" "}
                    · <Credit caption={image.caption} />
                  </>
                )}
              </p>
              {!onReviewGrants && (
                <div className="photo-controls">
                  {picker(image)}
                  <button
                    type="button"
                    className="danger"
                    disabled={busy || stale}
                    onClick={() => void write([], image)}
                  >
                    删除
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
      {onReviewGrants && (
        <div className="editor-bottom">
          <div className="book-actions">
            <button
              type="button"
              className="primary"
              disabled={busy || stale || !images}
              onClick={onReviewGrants}
            >
              管理公开内容
            </button>
          </div>
        </div>
      )}
      {active !== undefined && images && (
        <Gallery access={props} start={active} images={images} close={() => setActive(undefined)} />
      )}
    </div>
  );
}
