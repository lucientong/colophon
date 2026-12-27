import { useEffect, useRef, useState } from "react";
import type { ExportData } from "../shared/export.ts";
import type { Session } from "./books.ts";
import {
  collectData,
  collectionCsv,
  type Download,
  downloads,
  manifestCsv,
} from "./export-data.ts";
import "./owner-export.css";

const pictureTypes: Record<string, string> = {
  cover: "封面",
  spine: "书脊 / 侧脊",
  title_page: "扉页",
  signature: "亲签照",
  obi: "侧标",
  detail: "实拍",
  shelf: "格位照片",
};
type Props = { session: Session; onExpire: () => void };
type Snapshot = { data: ExportData; files: Download[]; timestamp: string };

function save(name: string, blob: Blob) {
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 1000);
}

function ExportDialog({ session, onExpire, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const abort = useRef<AbortController | undefined>(undefined);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [count, setCount] = useState(30);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => {
      abort.current?.abort();
      element?.close();
    };
  }, []);

  async function run(file?: Download) {
    if (abort.current || session.signal.aborted) return;
    const controller = new AbortController();
    abort.current = controller;
    const signal = AbortSignal.any([session.signal, controller.signal]);
    setBusy(true);
    setNotice(file ? "正在下载图片…" : "正在整理全部收藏…");
    const request = async (path: string) => {
      const response = await fetch(path, {
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      });
      if (response.status === 401 || response.status === 403) onExpire();
      if (!response.ok) throw new Error();
      return response;
    };
    try {
      if (file) {
        const res = await request(file.path);
        const blob = await res.blob();
        signal.throwIfAborted();
        if (blob.type !== "image/webp" || !blob.size) throw new Error();
        save(file.name, blob);
        setNotice(`已请求下载 ${file.name}`);
      } else {
        setSnapshot(undefined);
        const data = await collectData(request, (n) => setNotice(`已读取 ${n} 件收藏…`));
        signal.throwIfAborted();
        setSnapshot({ data, files: downloads(data), timestamp: new Date().toISOString() });
        setNotice("");
      }
    } catch (error) {
      if (!signal.aborted)
        setNotice(
          file
            ? "图片无法下载。请重新打开导出窗口，确认图片仍存在。"
            : error instanceof Error && error.message === "changed"
              ? "整理期间收藏有变化，请重新生成。"
              : "导出未完成，请检查网络后重试。",
        );
    } finally {
      abort.current = undefined;
      setBusy(false);
    }
  }
  const matching =
    snapshot?.files.filter((file) =>
      [file.title, file.name, file.caption].some((text) =>
        text.toLowerCase().includes(query.trim().toLowerCase()),
      ),
    ) ?? [];
  function download(format: "json" | "csv" | "images") {
    if (!snapshot || session.signal.aborted) return;
    const { data, timestamp, files } = snapshot;
    const name = `colophon-${timestamp.slice(0, 10)}`;
    if (format === "json") {
      const images = files.map(({ name, type, id, owner }) => ({ name, type, id, owner }));
      save(
        `${name}.json`,
        new Blob([JSON.stringify({ schema: 1, exported_at: timestamp, ...data, files: images })], {
          type: "application/json",
        }),
      );
    } else {
      const manifest = format === "images";
      save(
        `${name}${manifest ? "-images" : ""}.csv`,
        new Blob([manifest ? manifestCsv(files) : collectionCsv(data)], {
          type: "text/csv;charset=utf-8",
        }),
      );
    }
  }

  return (
    <dialog
      className="book-editor owner-export"
      aria-labelledby="owner-export-title"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="editor-nav">
        <h2 id="owner-export-title">导出收藏</h2>
        <button type="button" onClick={close}>
          关闭
        </button>
      </div>
      <div className="editor-content">
        <p>导出全部已保存收藏，包含私密及曾拥有的条目。不受当前筛选影响，不含待整理草稿。</p>
        <p className="export-warning">
          文件未加密，可能含购买记录、备注和签名档案。请在自己的设备上保存。
        </p>
        {!snapshot && (
          <button type="button" className="primary" disabled={busy} onClick={() => void run()}>
            生成导出文件
          </button>
        )}
        {notice && <p role="status">{notice}</p>}
        {snapshot && (
          <>
            <p className="export-totals">
              {snapshot.data.items.length} 件收藏 · {snapshot.data.shelves.length} 个格位 ·{" "}
              {snapshot.files.length} 张图片
            </p>
            <div className="export-actions">
              <button type="button" className="primary" onClick={() => download("json")}>
                完整记录 JSON
              </button>
              <button type="button" onClick={() => download("csv")}>
                收藏表 CSV
              </button>
              <button type="button" onClick={() => download("images")}>
                图片清单 CSV
              </button>
            </div>
            <small>JSON 包含签名、格位和图片清单。CSV 每件收藏一行。图片文件请单独下载。</small>
            {snapshot.files.length > 0 && (
              <details>
                <summary>下载图片 · WebP</summary>
                <label>
                  筛选图片
                  <input
                    type="search"
                    placeholder="名称、说明或文件名"
                    value={query}
                    onChange={(e) => {
                      setQuery(e.currentTarget.value);
                      setCount(30);
                    }}
                  />
                </label>
                {matching.length === 0 && <p>未找到图片。</p>}
                {matching.slice(0, count).map((file) => (
                  <button
                    className="export-file"
                    type="button"
                    disabled={busy}
                    key={file.name}
                    onClick={() => void run(file)}
                  >
                    <span>
                      {file.title} · {file.caption || pictureTypes[file.type] || file.type}
                    </span>
                    <small>下载 {file.name}</small>
                  </button>
                ))}
                {matching.length > count && (
                  <button type="button" onClick={() => setCount(count + 30)}>
                    显示更多
                  </button>
                )}
              </details>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}

export function OwnerExport(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        导出
      </button>
      {open && <ExportDialog {...props} close={() => setOpen(false)} />}
    </>
  );
}
