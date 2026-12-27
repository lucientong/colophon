import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { barcode } from "../shared/barcode.ts";
import type { LookupResult } from "../shared/lookup.ts";
import {
  batchBytes,
  batchMax,
  batchUuid,
  emptyDefaults,
  parseScanBatch,
  type ScanBatch,
  type StoredScan,
} from "../shared/scan-batches.ts";
import type { PendingScan } from "./barcodes.ts";
import type { Session } from "./books.ts";
import { lookupRows } from "./review-lookup.ts";
import { patchFor } from "./scan-lookup.ts";

export function snapshot(e: PendingScan): StoredScan {
  const entry: StoredScan = {
    value: e.value,
    scanId: e.scanId,
    medium: e.medium,
    recordFormat: e.recordFormat,
    paidFor: e.paidFor,
    warning: e.writeWarning ? true : undefined,
  };
  if (e.lookupMode && e.lookupSources) {
    entry.network = {
      mode: e.lookupMode,
      sources: e.lookupSources,
      attempts: e.lookup?.attempts?.filter((a) => a.source !== "Gemini") ?? [],
      rows: e.lookup
        ? lookupRows(e.lookup).map(
            ({
              title,
              source,
              creator,
              publisher_or_label,
              release_year,
              region,
              edition_note,
              artist_id,
              discogs_id,
              ambiguous,
              weak,
              sourceUrl,
            }) => ({
              title,
              source,
              creator,
              publisher_or_label,
              release_year,
              region,
              edition_note,
              artist_id,
              discogs_id,
              ambiguous,
              weak,
              ...(source === "Discogs" && sourceUrl ? { sourceUrl } : {}),
            }),
          )
        : [],
      multiple: !!e.lookup && "choices" in e.lookup,
    };
  } else if (
    e.draft &&
    (e.source === "本地清单" || e.source === "私有资料库" || e.source === "已暂存清单")
  ) {
    entry.row = { ...e.draft, identifier_value: e.value };
  }
  return entry;
}

export function restore({ row, network, warning, ...e }: StoredScan): PendingScan {
  const code = barcode(e.value);
  if (!code) throw new Error();
  const item: PendingScan = {
    ...e,
    ...code,
    writeWarning: warning ? "上次写入结果待核对。" : undefined,
  };
  if (row) return { ...item, draft: row, source: "已暂存清单" };
  if (!network) return item;
  const { rows, mode, sources, attempts, multiple } = network;
  item.lookupMode = mode;
  item.lookupSources = sources;
  const first = rows[0];
  const reply: LookupResult = first?.source
    ? multiple
      ? { attempts, candidate: null, choices: rows, source: first.source }
      : { attempts, candidate: first, source: first.source }
    : { attempts, candidate: null };
  return { ...item, ...patchFor(item, reply) };
}

type Remote = { version: string; ack: string };
const blank: ScanBatch = { entries: [], defaults: emptyDefaults };
const path = "/api/admin/scan/batch";

export function useScanSync(
  session: Session,
  onExpire: () => void,
  queue: PendingScan[],
  setQueue: (items: PendingScan[]) => void,
  initialDefaults = emptyDefaults,
  syncedVersion?: string,
) {
  const [defaults, setDefaults] = useState(initialDefaults);
  const [remote, setRemote] = useState<Remote | undefined>(() =>
    syncedVersion
      ? {
          version: syncedVersion,
          ack: JSON.stringify({ defaults: initialDefaults, entries: queue.map(snapshot) }),
        }
      : undefined,
  );
  const [loading, setLoading] = useState(false);
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [notice, setNotice] = useState("");
  const busy = useRef(false);
  const [generation, reset] = useState(0);
  const payload = useMemo(
    () =>
      remote
        ? JSON.stringify(queue.length ? { defaults, entries: queue.map(snapshot) } : blank)
        : "",
    [queue, defaults, remote],
  );
  const dirty = !!remote && remote.ack !== payload;
  const send = useCallback(
    async (version: string, batch: string) => {
      const body = `{"version":${JSON.stringify(version)},"batch":${batch}}`;
      if (new TextEncoder().encode(body).length > batchBytes) throw new Error();
      const res = await fetch(path, {
        method: "PUT",
        headers: { "X-CSRF-Token": session.csrfToken, "Content-Type": "application/json" },
        body,
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([session.signal, AbortSignal.timeout(12000)]),
      });
      if (res.status === 403 || res.status === 401) onExpire();
      if (res.status === 409) setConflict(true);
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (!batchUuid.test(data.version)) throw new Error();
      return data.version as string;
    },
    [session, onExpire],
  );

  async function connect(recover: boolean) {
    if (busy.current) return;
    if (
      !recover &&
      !window.confirm(
        "将本轮条码、媒介、清单和结构化候选、默认设置暂存到私人书房，后续扫码自动同步。不会保存照片、智能参考或编辑页未提交的修改。继续吗？",
      )
    )
      return;
    busy.current = true;
    setLoading(true);
    setNotice("");
    try {
      const res = await fetch(path, {
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([session.signal, AbortSignal.timeout(10000)]),
      });
      if (res.status === 403 || res.status === 401) return onExpire();
      if (!res.ok) throw new Error();
      const data = await res.json();
      const batch = parseScanBatch(data.batch);
      if (!batch || !(data.version === "" || batchUuid.test(data.version))) throw new Error();
      if (session.signal.aborted) return;
      if (recover) {
        if (!batch.entries.length) {
          setNotice("没有未完成的批次。");
          if (conflict) {
            setRemote(undefined);
            setConflict(false);
            setError("");
          }
          return;
        }
        if (
          !window.confirm(
            `恢复 ${batch.entries.length} 件并继续自动暂存本轮条码、清单、结构化候选和默认设置？不会恢复照片或智能参考，也不会自动联网查询。${queue.length ? "将替换当前待核对队列。" : ""}`,
          )
        )
          return;
        const items = batch.entries.map(restore);
        setQueue(items);
        setDefaults(batch.defaults);
        setRemote({
          version: data.version,
          ack: JSON.stringify({ defaults: batch.defaults, entries: items.map(snapshot) }),
        });
        reset((n) => n + 1);
      } else {
        if (batch.entries.length) {
          setNotice("已有待整理批次，请先恢复。当前队列未上传。");
          return;
        }
        setRemote({ version: data.version, ack: JSON.stringify(blank) });
      }
      setError("");
      setConflict(false);
    } catch {
      if (!session.signal.aborted) setNotice("未能读取待整理批次，请稍后重试。");
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!remote || !dirty || busy.current || loading || writing || error || session.signal.aborted)
      return;
    if (queue.length > batchMax || new TextEncoder().encode(payload).length + 100 > batchBytes) {
      setError("本批超过 100 件或 512 KB，请先整理部分条目再重试。");
      return;
    }
    busy.current = true;
    setWriting(true);
    void send(remote.version, payload)
      .then((version) => {
        if (session.signal.aborted) return;
        setRemote({ version, ack: payload });
      })
      .catch(() => {
        if (!session.signal.aborted) setError("暂存未确认，请保留此页，稍后重试。");
      })
      .finally(() => {
        busy.current = false;
        setWriting(false);
      });
  }, [dirty, remote, payload, queue.length, session.signal, loading, writing, error, send]);
  async function clear() {
    if (
      !remote ||
      busy.current ||
      !window.confirm("清空云端暂存并停止同步？当前页面队列保留，正式收藏不受影响。")
    )
      return;
    busy.current = true;
    setLoading(true);
    try {
      await send(remote.version, JSON.stringify(blank));
      setRemote(undefined);
      setConflict(false);
      setError("");
      setNotice("已停止暂存。");
    } catch {
      setError("无法确认已清空，请重新核对。");
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }
  return {
    generation,
    defaults,
    setDefaults,
    enabled: !!remote,
    syncedVersion: !dirty && !loading && !writing && !error ? remote?.version : undefined,
    loading,
    writing,
    dirty,
    error: conflict ? "其他设备已更新批次，当前修改未同步。请核对后恢复。" : error,
    conflict,
    notice,
    clear,
    connect,
    retry: () => setError(""),
  };
}
