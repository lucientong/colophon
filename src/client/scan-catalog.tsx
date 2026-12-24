import { useEffect, useRef, useState } from "react";
import { type CatalogRow, catalogLimit, referenceRows } from "../shared/catalog.ts";
import type { Session } from "./books.ts";
import { readReferencePreference, remember } from "./preferences.ts";
import { referenceIndex } from "./scan-drafts.ts";

export type Library = { version: string; rows: CatalogRow[] };
type Props = {
  session: Session;
  library?: Library;
  onExpire: () => void;
  setLoading: (value: boolean) => void;
  update: (next?: Library) => void;
};
export function ScanCatalog({ session, library, onExpire, update, setLoading }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | undefined>(undefined);
  const file = useRef<HTMLInputElement>(null);
  const [auto] = useState(() => !library && readReferencePreference());
  const start = useRef(transfer);
  useEffect(() => {
    if (auto) void start.current();
    return () => request.current?.abort();
  }, [auto]);
  async function transfer(input?: File | "clear") {
    if (session.signal.aborted || busy) return;
    setBusy(true);
    setLoading(true);
    setError("");
    const controller = new AbortController();
    request.current = controller;
    const signal = AbortSignal.any([session.signal, controller.signal, AbortSignal.timeout(12000)]);
    try {
      let body: string | undefined;
      if (input && library) {
        let rows: CatalogRow[] = [];
        let prompt = "清空私有资料库？馆藏和待核对队列会保留。";
        if (input !== "clear") {
          if (input.size > catalogLimit) throw new Error("文件不能超过 512 KB。");
          const incoming = referenceRows(JSON.parse(await input.text()));
          if (!incoming.length) throw new Error("文件中没有条目。");
          const merged = referenceIndex(library.rows);
          const conflicts = incoming.length + merged.size;
          for (const [key, row] of referenceIndex(incoming)) merged.set(key, row);
          rows = [...merged.values()];
          if (rows.length > 100) throw new Error("合并后超过 100 条，未保存。");
          prompt = `将 ${incoming.length} 条资料保存到馆主私有云端资料库？其中 ${conflicts - rows.length} 条会替换同码资料。不会登记藏品，也不保留盒况、品相、侧标状态或款式数量。`;
        }
        if (signal.aborted || !window.confirm(prompt)) return;
        body = JSON.stringify({ version: library.version, rows });
      }
      const response = await fetch("/api/admin/scan/catalog", {
        method: body ? "PUT" : "GET",
        body,
        headers: body
          ? { "Content-Type": "application/json", "X-CSRF-Token": session.csrfToken }
          : undefined,
        signal,
        cache: "no-store",
        redirect: "error",
      });
      signal.throwIfAborted();
      if (response.status === 401 || response.status === 403) return onExpire();
      if (response.status === 409) throw new Error("资料库已变更，请重新读取后再试。");
      if (response.status === 413) throw new Error("资料库超过 512 KB，未保存。");
      if (!response.ok) throw new Error("资料库暂不可用，请重新读取。");
      const data = await response.json();
      signal.throwIfAborted();
      if (typeof data.version !== "string") throw new Error("资料库格式有误。");
      const rows = referenceRows(data.rows);
      remember("colophon.owner.references", "on");
      update({ version: data.version, rows });
    } catch (e) {
      if (!session.signal.aborted && !controller.signal.aborted)
        setError(
          e instanceof SyntaxError
            ? "请使用有效的 JSON 清单。"
            : e instanceof Error && !signal.aborted && !(e instanceof TypeError)
              ? e.message
              : "连接失败，请重新读取后核对。",
        );
    } finally {
      if (!controller.signal.aborted) {
        setBusy(false);
        setLoading(false);
      }
    }
  }
  return (
    <div className="scan-catalog">
      <div className="scan-line">
        <button type="button" disabled={busy} onClick={() => void transfer()}>
          {busy ? "处理中…" : library ? "重新读取" : "启用私有资料库"}
        </button>
        {library ? (
          <>
            <span>{library.rows.length} 条</span>
            <button type="button" disabled={busy} onClick={() => file.current?.click()}>
              添加资料
            </button>
            <input
              hidden
              type="file"
              aria-label="选择私有资料库文件"
              accept=".json,application/json"
              ref={file}
              onChange={(e) => {
                const f = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                if (f) void transfer(f);
              }}
            />
          </>
        ) : (
          <span>跨设备复用 · 仅馆主</span>
        )}
      </div>
      {library && (
        <details>
          <summary>优先按码匹配，盲盒只带入款式</summary>
          <p>使用与本地清单相同的 JSON，最多 100 条。资料保存在云端，本设备下次扫码时自动读取。</p>
          <div className="scan-line">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setError("");
                remember("colophon.owner.references", "off");
                update();
              }}
            >
              停用自动读取
            </button>
            <button
              type="button"
              disabled={busy || !library.rows.length}
              onClick={() => void transfer("clear")}
            >
              清空资料库
            </button>
          </div>
        </details>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
