import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Book } from "../shared/books.ts";
import { type Media, mediaNames, progress } from "../shared/media.ts";
import { barcode, indexBarcodes, type PendingScan, scanId } from "./barcodes.ts";
import { copyStatus, type Session } from "./books.ts";
import { Camera } from "./camera.tsx";
import type { Selection } from "./editor.tsx";
import { networks } from "./lookup.tsx";
import { readReferencePreference } from "./preferences.ts";
import { type Library, ScanCatalog } from "./scan-catalog.tsx";
import { referenceIndex, scanDrafts } from "./scan-drafts.ts";
import { type Mode, medium, suggestion, useScanLookup } from "./scan-lookup.ts";
import { ScanPhoto } from "./scan-photo.tsx";

type Props = {
  library?: Library;
  setLibrary: (library?: Library) => void;
  books: Book[];
  session: Session;
  onExpire: () => void;
  pending: PendingScan[];
  setPending: React.Dispatch<React.SetStateAction<PendingScan[]>>;
  leave: (selection?: Selection) => void;
};

export function Scanner({
  books,
  library,
  setLibrary,
  session,
  onExpire,
  pending: queue,
  setPending: setQueue,
  leave,
}: Props) {
  const { signal } = session;
  const { mode, jobs, change, enqueue, remove } = useScanLookup(session, onExpire, setQueue);
  const listFile = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [seen] = useState(() => new Set(queue.map((item) => item.key)));
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(() => !library && readReferencePreference());
  const [camera, setCamera] = useState(false);
  const references = useMemo(() => referenceIndex(library?.rows ?? []), [library]);
  const [product, setProduct] = useState<Media>("gacha");
  function activate(next?: Library) {
    change("");
    setLibrary(next);
    field.current?.focus();
    if (!next) return setMessage("已停用私有资料库，现有草稿保留。");
    const index = referenceIndex(next.rows);
    setQueue((items) =>
      items.map((item) => {
        const draft = index.get(item.key);
        if (!draft || item.draft || item.choices || matches.has(item.key)) return item;
        return { ...item, draft, source: "私有资料库", note: undefined };
      }),
    );
    setMessage(
      next.rows.length
        ? "私有资料库已启用，已保留现有草稿。"
        : "资料库为空，选择「添加资料」载入 JSON。",
    );
  }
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
        const eligible =
          mode && medium(mode) === "book" ? code.kind.startsWith("ISBN") : code.value.length >= 12;
        const entry: PendingScan = { ...code, scanId: scanId() };
        const ref = references.get(code.key);
        if (ref && !matches.has(code.key)) {
          entry.draft = ref;
          entry.source = "私有资料库";
        } else if (mode && eligible && !matches.has(code.key)) {
          entry.medium = mode === "product" ? product : medium(mode);
          enqueue(entry);
        }
        if (mode && !eligible && !ref && !matches.has(code.key))
          entry.note = "此号码不适用当前查询方式，请核对媒介。";
        setQueue((items) => [entry, ...items]);
        setMessage(
          `已加入 ${code.value} · ${matches.has(code.key) ? "馆内已有" : entry.draft ? "已匹配私有资料库" : "未找到同码藏品"}`,
        );
      }
      return true;
    },
    [matches, setQueue, seen, mode, enqueue, references, product],
  );

  async function loadDrafts(file: File) {
    if (file.size > 512 * 1024) return setMessage("清单超过 512 KB，请拆分后载入。");
    try {
      const entries = scanDrafts(JSON.parse(await file.text()));
      if (!dialog.current?.open || signal.aborted) return;
      change("");
      const imported = new Map(entries.map((e) => [e.key, e]));
      const added = entries.filter((e) => !seen.has(e.key));
      for (const entry of added) seen.add(entry.key);
      setQueue((items) => [
        ...added,
        ...items.map((item) => {
          const draft = imported.get(item.key);
          if (!draft || item.draft) return item;
          return { ...draft, value: item.value, kind: item.kind, scanId: item.scanId };
        }),
      ]);
      setMessage(`已载入 ${entries.length} 条，新增 ${added.length} 条待核对。`);
    } catch (e) {
      setMessage(
        e instanceof SyntaxError
          ? "请使用有效的 JSON 清单。"
          : e instanceof Error
            ? e.message
            : "无法读取清单。",
      );
    }
  }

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
        <div className="scan-mode">
          <label>
            扫码后
            <select
              disabled={loading}
              value={mode}
              onChange={(e) => {
                const v = e.currentTarget.value;
                change(Object.hasOwn(networks, v) ? (v as Mode) : "");
                setMessage("");
                field.current?.focus();
              }}
            >
              <option value="">仅查馆内</option>
              <option value="books">多源查书</option>
              <option value="records">多源查黑胶</option>
              <option value="product">查商品 · UPCitemdb</option>
              <option value="book">查书 · Open Library</option>
              <option value="vinyl">查黑胶 · MusicBrainz</option>
            </select>
          </label>
          {mode === "product" && (
            <label>
              商品类别
              <select
                value={product}
                onChange={(e) => {
                  setProduct(e.target.value as Media);
                  field.current?.focus();
                }}
              >
                {(["gacha", "model_kit", "game", "figure", "other"] as const).map((k) => (
                  <option value={k} key={k}>
                    {mediaNames[k]}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p>
            {mode
              ? `本轮新扫且未匹配的${medium(mode) === "book" ? " ISBN" : "商品条码"}会发送至 ${networks[mode].join("、")}。仅发送号码，离开扫码页停止查询。`
              : "默认不外发条码。选择联网来源后，仅查询本轮新扫号码。"}
          </p>
        </div>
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
            placeholder="扫码枪回车或手输条码"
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
          {!camera && <ScanPhoto key={mode} signal={signal} onRead={add} onMessage={setMessage} />}
        </div>
        <div className="scan-line scan-file" hidden={camera}>
          <input
            hidden
            type="file"
            ref={listFile}
            accept=".json,application/json"
            aria-label="选择清单文件"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file) void loadDrafts(file);
            }}
          />
          <button type="button" onClick={() => listFile.current?.click()}>
            载入清单
          </button>
          <span>本机 JSON · 逐件确认后保存</span>
        </div>
        <div hidden={camera}>
          <ScanCatalog
            setLoading={setLoading}
            library={library}
            session={session}
            onExpire={onExpire}
            update={activate}
          />
        </div>
        <p role="status">{message}</p>
        <p className="scan-warning">切到后台、刷新或退出会清空待核对队列。</p>
        <h3>待核对 · {queue.length}</h3>
        <ol>
          {queue.map((code) => {
            const copies = matches.get(code.key) ?? [];
            const pending = jobs.some((j) => j.scanId === code.scanId);
            const draft = code.draft;
            return (
              <li key={code.key}>
                <div className="scan-line">
                  <strong>{code.value}</strong>
                  <small>{code.kind}</small>
                  <button
                    type="button"
                    onClick={() => {
                      remove(code.scanId);
                      seen.delete(code.key);
                      setQueue((items) => items.filter((item) => item.key !== code.key));
                      setMessage("已移除该条码。");
                      field.current?.focus();
                    }}
                  >
                    移除
                  </button>
                </div>
                {pending && <p>正在查询资料…</p>}
                {code.note && <p>{code.note}</p>}
                {draft && (
                  <div className="scan-found">
                    <b>{draft.title}</b>
                    <p>
                      {[
                        draft.media_type && mediaNames[draft.media_type],
                        draft.creator,
                        draft.edition_note,
                        code.source,
                        draft.metadata?.variants?.length
                          ? `${draft.metadata.variants.length} 款`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                )}
                {code.choices && (
                  <div className="scan-choices">
                    <p>请核对来源与版本后选择</p>
                    {code.choices.map((choice, i) => (
                      <button
                        type="button"
                        key={JSON.stringify([choice, i])}
                        onClick={() =>
                          leave({
                            mode: "new",
                            scan: {
                              ...code,
                              draft: suggestion(code.medium ?? "other", choice),
                              source: choice.source ?? code.source,
                            },
                          })
                        }
                      >
                        {[
                          choice.title,
                          choice.creator,
                          choice.publisher_or_label,
                          choice.region,
                          choice.release_year,
                          choice.edition_note,
                          choice.source,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </button>
                    ))}
                  </div>
                )}
                {copies.map((book) => (
                  <div key={book.id}>
                    <p>
                      {book.title} · {mediaNames[book.media_type]} · {copyStatus(book)} #
                      {book.id.slice(-6)}
                    </p>
                    {book.media_type === "gacha" ? (
                      <>
                        <p>{progress(book.metadata?.variants ?? [])}</p>
                        <button
                          type="button"
                          className="primary"
                          onClick={() =>
                            leave({
                              mode: "edit",
                              book,
                              seriesScan: {
                                ...code,
                                draft: code.draft ?? references.get(code.key),
                              },
                            })
                          }
                        >
                          {book.visibility === "public" ? "查看系列图鉴" : "更新已收款式"}
                        </button>
                      </>
                    ) : (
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
                    )}
                  </div>
                ))}
                {!copies.length && (
                  <div className="scan-line">
                    <span>
                      {draft
                        ? "待确认"
                        : code.medium
                          ? mediaNames[code.medium]
                          : code.kind.startsWith("ISBN")
                            ? "ISBN · 请核对载体"
                            : "请核对媒介"}
                    </span>
                    <button
                      type="button"
                      className="primary"
                      disabled={pending || loading}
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
