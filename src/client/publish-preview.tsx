import { useEffect, useState } from "react";
import type { Book } from "../shared/books.ts";
import { kitDisplayStyles, mediaLabel, textFields } from "../shared/media.ts";
import { canPublishSigner, publicBookFields, type Session } from "./books.ts";
import { checkImages, imageUrl, requestImages } from "./private-images.ts";

export function PublicDetails({ book, signer = false }: { book: Book; signer?: boolean }) {
  const { media_type: media, metadata, ...fields } = publicBookFields(book);
  const metadataLabels: Record<string, string> = {
    ...textFields[media],
    has_obi: "侧标",
    packaging: "包装",
    set_number: "套装编号",
    piece_count: "颗粒数",
  };
  const labels = {
    title: "书名",
    original_title: "原名",
    creator: "作者",
    publisher_or_label: "出版社",
    region: "发行地区",
    language: "语言",
    release_year: "出版年份",
    edition_note: "版次说明",
    ...(media !== "book" && {
      title: media === "gacha" ? "系列名称" : "名称",
      creator: media === "vinyl" ? "艺人" : media === "game" ? "开发商" : "创作者",
      publisher_or_label: media === "vinyl" ? "厂牌" : "发行方",
      release_year: "发行年份",
      edition_note: "版本说明",
    }),
  };

  return (
    <dl className="public-details">
      <div>
        <dt>类别</dt>
        <dd>{mediaLabel(media, metadata)}</dd>
      </div>
      {(Object.keys(fields) as (keyof typeof fields)[]).map(
        (key) =>
          fields[key] && (
            <div key={key}>
              <dt>{labels[key]}</dt>
              <dd>{fields[key]}</dd>
            </div>
          ),
      )}
      {Object.entries(metadata).map(([key, value]) => {
        if (key === "display_style" && (value === "box" || value === "case"))
          return (
            <div key={key}>
              <dt>展示方式</dt>
              <dd>{kitDisplayStyles[value]}</dd>
            </div>
          );
        const name = metadataLabels[key];
        if (!name || value === "") return null;
        return (
          <div key={key}>
            <dt>{name}</dt>
            <dd>{typeof value === "boolean" ? (value ? "有" : "无") : String(value)}</dd>
          </div>
        );
      })}
      {signer && (
        <div>
          <dt>签名人</dt>
          <dd>{book.signer_name}</dd>
        </div>
      )}
    </dl>
  );
}

type Props = {
  session: Session;
  onExpire: () => void;
  book: Book;
  busy: boolean;
  error: string;
  stale: boolean;
  onBack: () => void;
  onConfirm: (publishSigner: boolean, coverId?: string) => void;
  onRefresh: () => void;
};

export function PublishPreview({
  session,
  onExpire,
  book,
  busy,
  error,
  stale,
  onBack,
  onConfirm,
  onRefresh,
}: Props) {
  const [publishSigner, setPublishSigner] = useState(false);
  const [publishCover, setPublishCover] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [cover, setCover] = useState<{ id: string; url: string }>();
  const [coverStatus, setCoverStatus] = useState(book.has_images ? "正在读取封面…" : "");
  const { id, revision, has_images } = book;
  useEffect(() => {
    if (!has_images) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([session.signal, controller.signal]);
    async function load() {
      try {
        const response = await requestImages(session, id, signal, onExpire);
        const list = checkImages(await response.json(), revision);
        signal.throwIfAborted();
        const image = list.images.find((image) => image.image_type === "cover");
        if (!image || image.linked) {
          setCoverStatus(image ? "封面已关联签名档案，保持私密。" : "没有可公开的封面。");
          return;
        }
        const thumb = await requestImages(session, id, signal, onExpire, {
          id: image.id,
          size: "thumb",
        });
        const url = await imageUrl(thumb, signal);
        if (!signal.aborted) {
          setCover({ id: image.id, url });
          setCoverStatus("");
        }
      } catch {
        if (!signal.aborted) setCoverStatus("封面读取失败，本次不公开图片。");
      }
    }
    void load();
    return () => controller.abort();
  }, [session, id, revision, has_images, onExpire]);
  return (
    <div className="publish-preview">
      <div className="editor-nav">
        <h2 id="editor-heading">公开预览</h2>
        <button type="button" disabled={busy} onClick={onBack}>
          返回编辑
        </button>
      </div>
      <div className="editor-content">
        <p>公开后，所有人无需登录即可查看以下内容。</p>
        <PublicDetails book={book} signer={publishSigner} />
        <p>私人备注、位置、标签和签名档案保持私密。封面和签名人仅在勾选后公开，其他图片不公开。</p>
        {coverStatus && <p role="status">{coverStatus}</p>}
        {cover && (
          <label>
            <input
              type="checkbox"
              checked={publishCover}
              disabled={busy || stale || !loaded}
              onChange={(e) => setPublishCover(e.currentTarget.checked)}
            />
            公开封面
            <img
              alt="待选封面"
              width="96"
              src={cover.url}
              onLoad={() => setLoaded(true)}
              onError={() => {
                setCover(undefined);
                setPublishCover(false);
                setCoverStatus("封面无法显示，本次不公开图片。");
              }}
            />
          </label>
        )}
        {canPublishSigner(book) && (
          <label>
            <input
              type="checkbox"
              checked={publishSigner}
              disabled={busy || stale}
              onChange={(event) => setPublishSigner(event.currentTarget.checked)}
            />
            公开签名人（{book.signer_name}）
          </label>
        )}
        <p>转为私密后，访客将无法再次查看这件藏品。已保存的副本无法收回。</p>
      </div>
      <div className="editor-bottom">
        {error && <p role="alert">{error}</p>}
        <div className="book-actions">
          {stale ? (
            <button type="button" className="primary" onClick={onRefresh}>
              刷新收藏
            </button>
          ) : (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() =>
                onConfirm(publishSigner, publishCover && loaded ? cover?.id : undefined)
              }
            >
              {busy ? "提交中…" : "确认公开"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
