import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Book } from "../shared/books.ts";
import { mediaNames } from "../shared/media.ts";
import { barcode, indexBarcodes, type PendingScan, scanId } from "./barcodes.ts";
import { statusNames } from "./books.ts";
import { Camera } from "./camera.tsx";
import type { Selection } from "./editor.tsx";

type Props = {
  books: Book[];
  signal: AbortSignal;
  pending: PendingScan[];
  setPending: React.Dispatch<React.SetStateAction<PendingScan[]>>;
  leave: (selection?: Selection) => void;
};

export function Scanner({ books, signal, pending: queue, setPending: setQueue, leave }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [seen] = useState(() => new Set(queue.map((item) => item.key)));
  const [message, setMessage] = useState("");
  const [camera, setCamera] = useState(false);
  const matches = useMemo(() => indexBarcodes(books), [books]);
  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    field.current?.focus();
    return () => modal?.close();
  }, []);
  const stop = useCallback((text: string) => {
    setCamera(false);
    setMessage(text);
    field.current?.focus();
  }, []);
  const add = useCallback(
    (raw: string) => {
      const code = barcode(raw);
      if (!code) {
        setMessage("条码格式或校验位有误，请核对后重试。");
        return false;
      }
      if (seen.has(code.key)) {
        setMessage(`${code.value} 已在队列，已忽略重复扫码。`);
      } else {
        seen.add(code.key);
        const entry = { ...code, scanId: scanId() };
        setQueue((items) => [entry, ...items]);
        setMessage(
          `已加入 ${code.value} · ${matches.has(code.key) ? "馆内已有" : "未找到同码藏品"}`,
        );
      }
      return true;
    },
    [matches, setQueue, seen],
  );

  return (
    <dialog
      className="book-editor scanner"
      aria-labelledby="scan-heading"
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        leave();
      }}
    >
      <div className="editor-nav">
        <h2 id="scan-heading">连续扫码</h2>
        <button type="button" onClick={() => leave()}>
          关闭
        </button>
      </div>
      <div className="editor-content">
        <p>扫码枪请以回车结束，也可手输。条码只在本机查重，切到后台或退出将清空队列。</p>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const input = field.current;
            if (!input) return;
            if (add(input.value)) input.value = "";
            else input.select();
            input.focus();
          }}
        >
          <input
            aria-label="扫描或输入条码"
            ref={field}
            autoComplete="off"
            spellCheck={false}
            placeholder="ISBN · EAN · JAN · UPC-A"
          />
          <button type="submit" className="primary">
            加入
          </button>
        </form>
        {camera && <Camera signal={signal} onRead={add} stop={stop} />}
        <div className="scan-line">
          <button
            type="button"
            onClick={() => {
              if (camera) stop("相机已关闭。");
              else {
                setCamera(true);
                setMessage("将条码横放在画面中央，画面不会上传。");
              }
            }}
          >
            {camera ? "关闭相机" : "开启相机"}
          </button>
          <span role="status">{message}</span>
        </div>
        <h3>待核对 · {queue.length}</h3>
        <ol>
          {queue.map((code) => {
            const copies = matches.get(code.key) ?? [];
            return (
              <li key={code.key}>
                <div className="scan-line">
                  <strong>{code.value}</strong>
                  <small>{code.kind}</small>
                  <button
                    type="button"
                    onClick={() => {
                      seen.delete(code.key);
                      setQueue(queue.filter((item) => item.key !== code.key));
                      setMessage("已移除该条码。");
                      field.current?.focus();
                    }}
                  >
                    移除
                  </button>
                </div>
                {copies.map((book) => (
                  <div key={book.id}>
                    <p>
                      {book.title} · {mediaNames[book.media_type]} · {statusNames[book.status]} #
                      {book.id.slice(-6)}
                    </p>
                    <div className="scan-line">
                      <button type="button" onClick={() => leave({ mode: "edit", book })}>
                        查看已有
                      </button>
                      <button
                        type="button"
                        className="primary"
                        onClick={() => leave({ mode: "copy", book, scan: code })}
                      >
                        再收一件
                      </button>
                    </div>
                  </div>
                ))}
                {!copies.length && (
                  <div className="scan-line">
                    <span>未找到同码藏品</span>
                    <button
                      type="button"
                      className="primary"
                      onClick={() => leave({ mode: "new", scan: code })}
                    >
                      核对登记
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </dialog>
  );
}

import "./scanner.css";
