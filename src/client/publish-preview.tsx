import { useState } from "react";
import type { Book } from "../shared/books.ts";
import { publicBookFields } from "./books.ts";

const labels = {
  title: "书名",
  original_title: "原名",
  creator: "作者",
  publisher_or_label: "出版社",
  region: "发行地区",
  language: "语言",
  release_year: "出版年份",
  edition_note: "版次说明",
};

type Props = {
  book: Book;
  busy: boolean;
  error: string;
  stale: boolean;
  onBack: () => void;
  onConfirm: (publishSigner: boolean) => void;
  onRefresh: () => void;
};

export function PublishPreview({ book, busy, error, stale, onBack, onConfirm, onRefresh }: Props) {
  const [publishSigner, setPublishSigner] = useState(false);
  const fields = publicBookFields(book);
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
        <dl>
          {(Object.keys(fields) as (keyof typeof fields)[]).map(
            (key) =>
              fields[key] && (
                <div key={key}>
                  <dt>{labels[key]}</dt>
                  <dd>{fields[key]}</dd>
                </div>
              ),
          )}
          {publishSigner && (
            <div>
              <dt>签名人</dt>
              <dd>{book.signer_name}</dd>
            </div>
          )}
        </dl>
        {book.signer_name && (
          <label>
            <input
              type="checkbox"
              checked={publishSigner}
              disabled={busy || stale}
              onChange={(event) => setPublishSigner(event.currentTarget.checked)}
            />
            公开签名人
          </label>
        )}
        <p>转为私密后，访客将无法再次查看这本书。已保存的副本无法收回。</p>
      </div>
      <div className="editor-bottom">
        {error && <p role="alert">{error}</p>}
        <div className="book-actions">
          {stale ? (
            <button type="button" className="primary" onClick={onRefresh}>
              刷新书架
            </button>
          ) : (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => onConfirm(publishSigner)}
            >
              {busy ? "提交中…" : "确认公开"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
