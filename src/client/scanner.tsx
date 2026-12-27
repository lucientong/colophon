import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Book, isFormer } from "../shared/books.ts";
import { maxClueLength } from "../shared/clues.ts";
import { type Media, mediaLabel, mediaNames, progress, recordFormats } from "../shared/media.ts";
import { initialArtist, knownArtists } from "./artists.ts";
import { barcode, indexBarcodes, type PendingScan, scanId } from "./barcodes.ts";
import { copyStatus, type Session } from "./books.ts";
import { Camera } from "./camera.tsx";
import type { Selection } from "./editor.tsx";
import { statusSummary } from "./lifecycle.tsx";
import { DiscogsLink, networks, sourceLink, sourcesFor } from "./lookup.tsx";
import { readReferencePreference, remember } from "./preferences.ts";
import { lookupRows, needsEnrichment, reviewLookup } from "./review-lookup.ts";
import { saveScans } from "./scan-batch.ts";
import { type Library, ScanCatalog } from "./scan-catalog.tsx";
import { referenceIndex, scanDrafts } from "./scan-drafts.ts";
import {
  type Mode,
  medium,
  scanDraft,
  scanMedium,
  suggestion,
  useScanLookup,
} from "./scan-lookup.ts";
import { ScanOrganizer } from "./scan-organizer.tsx";
import { ScanPhoto } from "./scan-photo.tsx";
import { autoMode, type ScanLock, type ScanMode } from "./scan-policy.ts";
import {
  batchReady,
  failedSources,
  interrupted,
  possibleRecording,
  retrySources,
} from "./scan-review.ts";
import type { useScanSync } from "./scan-sync.ts";
import { SearchEntry } from "./search-entry.tsx";

// Desktop barcode readers act as a keyboard. Touch devices should only
// bring up the software keyboard when the owner taps the input.
function focusReader(input: HTMLInputElement | null) {
  if (!window.matchMedia("(pointer: coarse)").matches) input?.focus({ preventScroll: true });
}

function fitsReference(entry: PendingScan, draft: NonNullable<PendingScan["draft"]>) {
  if (!entry.medium) return true;
  return (
    entry.medium === draft.media_type &&
    (entry.medium !== "vinyl" ||
      (entry.recordFormat === "cd") === (draft.metadata?.format === "cd"))
  );
}

type Props = {
  sync: ReturnType<typeof useScanSync>;
  smart: boolean;
  setSmart: (enabled: boolean) => void;
  mode: ScanMode;
  setMode: (mode: ScanMode) => void;
  lock: ScanLock;
  setLock: (media: ScanLock) => void;
  finishBatch: (message: string) => void;
  report: string;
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
  sync,
  smart,
  setSmart,
  mode,
  setMode,
  lock: selection,
  setLock,
  books,
  finishBatch,
  report,
  library,
  setLibrary,
  session,
  onExpire,
  pending,
  setPending: setQueue,
  leave,
}: Props) {
  const { signal } = session;
  const lock = selection === "cd" ? "vinyl" : selection;
  const recordFormat = selection === "cd" ? "cd" : "vinyl";
  const artists = useMemo(() => knownArtists(books), [books]);
  // Use the same owner preference for the visible queue, confirmation, and save.
  const queue = useMemo(
    () =>
      pending.map((entry) => {
        const draft = entry.draft;
        if (
          !entry.lookup ||
          draft?.media_type !== "vinyl" ||
          !draft.creator ||
          !draft.metadata?.artist_id
        )
          return entry;
        const artist = initialArtist(artists, draft, true);
        return {
          ...entry,
          draft: {
            ...draft,
            creator: artist.name,
            metadata: {
              ...draft.metadata,
              artist_credit: artist.credit,
              ...(artist.aliases ? { artist_aliases: artist.aliases } : {}),
            },
          },
        };
      }),
    [pending, artists],
  );
  const {
    waiting,
    change: switchMode,
    enqueue,
    consult,
    remove,
    retry,
    stopSuggestions,
  } = useScanLookup(session, onExpire, setMode, setQueue);
  const listFile = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [seen] = useState(() => new Set(queue.map((item) => item.key)));
  const removedPayments = useRef(new Map<string, PendingScan["paidFor"]>());
  const [message, setMessage] = useState(report);
  const [organizing, setOrganizing] = useState(false);
  const [loading, setLoading] = useState(() => !library && readReferencePreference());
  const [camera, setCamera] = useState(false);
  const references = useMemo(() => referenceIndex(library?.rows ?? []), [library]);
  const matches = useMemo(() => indexBarcodes(books), [books]);

  const [selected, setSelected] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const automatic = mode === "auto";
  const explicit = mode === "google" ? "booksGoogle" : mode;
  const canEnrich =
    !!session.gemini &&
    (automatic ||
      mode === "books" ||
      mode === "booksGoogle" ||
      mode === "records" ||
      (mode === "product" && !!lock));
  const enrich = canEnrich && smart;

  function change(next: ScanMode) {
    if (
      next !== mode ||
      !next ||
      next === "book" ||
      next === "vinyl" ||
      (next === "product" && !lock)
    )
      setSmart(false);
    switchMode(next);
  }
  // Only structured sources can affect a draft. A separate read-only reference never holds a save.
  const ready = queue.filter(
    (e) =>
      !matches.has(e.key) &&
      (!waiting.has(e.scanId) || waiting.get(e.scanId)?.[0] === "Gemini") &&
      batchReady(e),
  );
  const readyIds = new Set(ready.map((e) => e.scanId));
  const checked = ready.filter((e) => selected.includes(e.scanId));
  const retryable = queue.filter(
    (e) => !matches.has(e.key) && !waiting.has(e.scanId) && e.lookupMode && retrySources(e).length,
  );
  const booksAllowed = !lock || lock === "book";
  const recordsAllowed = !lock || lock === "vinyl";

  async function confirmBatch(entries: PendingScan[]) {
    if (
      busy.current ||
      !entries.length ||
      (!(automatic && entries.length === 1 && !waiting.size && !entries[0]?.writeWarning) &&
        !window.confirm(
          `确认将以下 ${entries.length} 件加入私密收藏？${waiting.size ? "\n仍在进行的补查将停止。" : ""}\n${entries.map((e) => e.draft?.title).join("、")}`,
        ))
    )
      return;
    busy.current = true;
    if (waiting.size) switchMode(mode);
    setSaving(true);
    setCamera(false);
    let saved = 0;
    try {
      await saveScans(
        session,
        entries.map((e) => ({ ...e, defaults: sync.defaults })),
        onExpire,
        (id, warning) => {
          if (!warning) saved++;
          setQueue((items) =>
            warning
              ? items.map((e) => (e.scanId === id ? { ...e, writeWarning: warning } : e))
              : items.filter((e) => e.scanId !== id),
          );
          setMessage(`正在保存，已完成 ${saved} / ${entries.length}`);
        },
      );
      if (!signal.aborted)
        finishBatch(
          `已加入私密收藏 ${saved} 件。${saved < entries.length ? "其余条目保留，请核对后继续。" : ""}`,
        );
    } catch {
      setMessage("暂时无法复查收藏，未写入，请稍后重试。");
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  function classify(code: PendingScan, target: string) {
    const picked = target === "cd" ? "vinyl" : target;
    if (!Object.hasOwn(mediaNames, picked) || scanMedium(code) === target) return;
    remove(code.scanId);
    setSelected((ids) => ids.filter((id) => id !== code.scanId));
    const medium = picked as Media;
    const { value, kind, key, scanId, writeWarning, paidFor } = code;
    const entry: PendingScan = {
      value,
      kind,
      key,
      scanId,
      writeWarning,
      paidFor,
      medium,
      recordFormat: medium === "vinyl" ? (target === "cd" ? "cd" : "vinyl") : undefined,
    };
    const ref = references.get(key);
    const route = automatic && autoMode(code, target as ScanLock, session);
    const keepProduct =
      !code.medium &&
      code.lookupMode === "product" &&
      code.lookup &&
      medium !== "book" &&
      medium !== "vinyl";
    if (ref && fitsReference(entry, ref)) {
      entry.draft = ref;
      entry.source = "私有资料库";
    } else if (keepProduct) {
      Object.assign(entry, code, {
        medium,
        draft: code.draft && { ...code.draft, media_type: medium },
      });
    } else if (route && !matches.has(key) && !ref) {
      entry.lookupMode = route;
      entry.lookupSources = sourcesFor(route, session, entry.recordFormat);
      enqueue(entry, false);
    }
    setQueue((items) => items.map((item) => (item.scanId === scanId ? entry : item)));
    focusReader(field.current);
  }

  function activate(next?: Library) {
    change("");
    setLibrary(next);
    focusReader(field.current);
    if (!next) return setMessage("已停用私有资料库，现有草稿保留。");
    const index = referenceIndex(next.rows);
    setQueue((items) =>
      items.map((item) => {
        const draft = index.get(item.key);
        if (
          !draft ||
          item.draft ||
          (item.lookup && "choices" in item.lookup) ||
          matches.has(item.key) ||
          !fitsReference(item, draft)
        )
          return item;
        return {
          ...item,
          draft,
          source: "私有资料库",
          note: undefined,
          lookup: undefined,
          lookupMode: undefined,
          lookupSources: undefined,
        };
      }),
    );
    setMessage(
      next.rows.length
        ? "私有资料库已启用，已保留现有草稿。"
        : "资料库为空，选择「添加资料」载入 JSON。",
    );
  }

  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    focusReader(field.current);
    return () => modal?.close();
  }, []);
  const stop = useCallback((text: string) => {
    setCamera(false);
    setMessage(text);
    focusReader(field.current);
  }, []);
  const add = useCallback(
    (raw: string) => {
      if (loading) {
        setMessage("正在读取私有资料库，请稍后再扫。");
        return false;
      }
      const code = barcode(raw);
      if (!code) {
        setMessage(
          session.gemini
            ? "条码格式或校验位有误。只有型号或套装号？点「没条码？输线索/拍照查」。"
            : "条码格式或校验位有误，请核对后重试。",
        );
        return false;
      }
      if (seen.has(code.key)) {
        setMessage(`${code.value} 已在队列，已忽略重复扫码。`);
      } else {
        seen.add(code.key);
        const route = explicit === "auto" ? autoMode(code, selection, session) : explicit;
        const eligible =
          route && medium(route) === "book"
            ? code.kind.startsWith("ISBN")
            : code.key.length === 13 && code.value.length !== 8;
        const media =
          lock || (route && route !== "product" && eligible ? medium(route) : undefined);
        const entry: PendingScan = {
          ...code,
          scanId: scanId(),
          medium: media,
          paidFor: removedPayments.current.get(code.key),
          recordFormat: media === "vinyl" ? recordFormat : undefined,
        };
        const ref = references.get(code.key);
        if (!matches.has(code.key)) {
          if (ref && fitsReference(entry, ref)) {
            entry.draft = ref;
            entry.source = "私有资料库";
          } else if (ref) {
            entry.note = "资料库媒介不同，请核对后添加。";
          } else if (route && eligible) {
            entry.lookupMode = route;
            entry.lookupSources =
              mode === "google" ? ["Google Books"] : sourcesFor(route, session, entry.recordFormat);
            const target = scanMedium(entry);
            enqueue(entry, enrich && !!target && !entry.paidFor?.includes(target));
          } else if (mode && !possibleRecording(code.key))
            entry.note = "此号码不适用当前查询方式，请核对媒介。";
          else if (!media && code.kind.startsWith("ISBN") && !possibleRecording(code.key))
            entry.medium = "book";
        }
        setQueue((items) => [entry, ...items]);
        setMessage(
          mode === "auto" && entry.lookupMode
            ? ""
            : `已加入 ${code.value} · ${matches.has(code.key) ? (matches.get(code.key)?.every((b) => isFormer(b.status)) ? "曾拥有" : "已经收过") : entry.draft ? "已匹配私有资料库" : "还没收过这个条码"}`,
        );
      }
      return true;
    },
    [
      matches,
      setQueue,
      seen,
      mode,
      explicit,
      selection,
      enqueue,
      references,
      lock,
      recordFormat,
      session,
      enrich,
      loading,
    ],
  );

  async function loadDrafts(file: File) {
    if (file.size > 512 * 1024) return setMessage("清单超过 512 KB，请拆分后载入。");
    try {
      if (
        sync.enabled &&
        !window.confirm("已开启自动暂存，清单中的结构化资料也会保存到私密批次。继续？")
      )
        return;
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
          if (!draft?.draft || item.draft || !fitsReference(item, draft.draft)) return item;
          return {
            ...draft,
            value: item.value,
            kind: item.kind,
            scanId: item.scanId,
            writeWarning: item.writeWarning,
            paidFor: item.paidFor,
          };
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
      data-viewfinder={(automatic && camera) || undefined}
      aria-labelledby="scan-heading"
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy.current && !sync.loading) leave();
      }}
    >
      <div className="editor-nav">
        <h2 id="scan-heading">连续扫码</h2>
        <button
          type="button"
          className="scan-organize-toggle"
          aria-expanded={organizing}
          disabled={saving || sync.loading}
          onClick={() => setOrganizing((v) => !v)}
        >
          批次与暂存
        </button>
        <button type="button" disabled={saving || sync.loading} onClick={() => leave()}>
          关闭
        </button>
      </div>
      <div className="editor-content" inert={saving || sync.loading}>
        <div className="scan-mode">
          <label>
            扫码后
            <select
              disabled={loading}
              value={mode}
              onChange={(e) => {
                const v = e.currentTarget.value;
                if (v === "" || v === "auto") remember("colophon.owner.scan", v || "local");
                change(
                  v === "auto" || v === "google"
                    ? v
                    : Object.hasOwn(networks, v)
                      ? (v as Mode)
                      : "",
                );
                setMessage("");
                focusReader(field.current);
              }}
            >
              <option value="auto">自动联网查资料</option>
              <option value="">只查我的收藏</option>
              {booksAllowed && <option value="books">多源查书 · Open Library、Wikidata</option>}
              {booksAllowed && session.googleBooks && (
                <option value="booksGoogle">多源查书 + Google Books</option>
              )}
              {recordsAllowed && (recordFormat !== "cd" || session.discogs) && (
                <option value="records">多源查{recordFormats[recordFormat]}</option>
              )}
              {(!lock || (!booksAllowed && !recordsAllowed)) && (
                <option value="product">查商品 · UPCitemdb</option>
              )}
              {booksAllowed && session.googleBooks && (
                <option value="google">只查 Google Books</option>
              )}
              {booksAllowed && <option value="book">查书 · Open Library</option>}
              {recordsAllowed && (
                <option value="vinyl">查{recordFormats[recordFormat]} · MusicBrainz</option>
              )}
            </select>
          </label>
          {explicit === "auto" ? (
            <details className="scan-disclosure">
              <summary>只发未匹配的条码，不传照片 · 查看来源</summary>
              <p>
                书籍查{" "}
                {sourcesFor(session.googleBooks ? "booksGoogle" : "books", session).join("、")}
                。其他商品查 UPCitemdb。唱片请选媒介，查{" "}
                {sourcesFor("records", session, recordFormat).join("、")}。
              </p>
            </details>
          ) : (
            <p className="scan-disclosure">
              {mode === "google"
                ? "本轮仅发送未匹配的 ISBN 至 Google Books。"
                : explicit
                  ? `本轮仅发送未匹配的${medium(explicit) === "book" ? " ISBN" : "商品条码"}至 ${sourcesFor(explicit, session, recordsAllowed ? recordFormat : undefined).join("、")}。`
                  : "仅在本机查重。联网查询或确认补查后才会发送条码。"}
            </p>
          )}
        </div>
        {camera && <Camera signal={signal} onRead={add} stop={stop} />}
        <div className="scan-capture">
          <button
            className="primary"
            type="button"
            onClick={() => {
              if (camera) stop("相机已关闭。");
              else {
                setCamera(true);
                setMessage("将条码横放在画面中央，画面不会上传。");
              }
            }}
          >
            <svg
              aria-hidden="true"
              width="20"
              height="20"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth="1.7"
              fill="none"
              strokeLinejoin="round"
            >
              <path d="M4 6.5h3l2-3h6l2 3h3a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-10a2 2 0 0 1 2-2Z" />
              <circle cx="12" cy="13" r="4" />
            </svg>
            {camera ? "关闭相机" : "开启相机"}
          </button>
          {!camera && (
            <ScanPhoto
              key={mode + selection + enrich}
              signal={signal}
              onRead={add}
              onMessage={setMessage}
            />
          )}
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const input = field.current;
            if (!input) return;
            if (add(input.value)) {
              input.value = "";
              input.blur();
              focusReader(input);
            } else input.select();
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
            {automatic ? "查询" : "加入"}
          </button>
        </form>
        {session.gemini && (
          <button
            className="clue-entry"
            type="button"
            disabled={loading}
            onClick={() => {
              const value = field.current?.value.trim() ?? "";
              leave({
                mode: "new",
                clue: barcode(value) ? "" : value.slice(0, maxClueLength),
                medium: lock || undefined,
                format: lock === "vinyl" ? recordFormat : undefined,
              });
            }}
          >
            没条码？输线索/拍照查
          </button>
        )}
        <details key={automatic ? "auto" : "manual"} open={!automatic} className="scan-settings">
          <summary hidden={!automatic}>
            {lock ? (selection === "cd" ? "CD" : mediaNames[lock]) : "自动判断媒介"} · 切换媒介
            {session.gemini ? (enrich ? " · 已开智能补查" : " / 智能补查") : ""}
          </summary>
          <fieldset className="scan-lock" aria-label="本轮扫码媒介">
            {(["", "book", "vinyl", "game", "model_kit", "figure", "gacha", "other"] as const).map(
              (m) => (
                <button
                  type="button"
                  key={m}
                  disabled={loading}
                  aria-pressed={lock === m}
                  aria-label={m === "model_kit" ? mediaNames[m] : undefined}
                  onClick={() => {
                    if (m !== lock) {
                      if (mode === "product" && !m) {
                        stopSuggestions();
                        setSmart(false);
                      }
                      setLock(m);
                      const compatible =
                        explicit === "auto" ||
                        (mode === "product"
                          ? m !== "book" && m !== "vinyl"
                          : explicit && (!m || medium(explicit) === m));
                      if (!compatible || (mode === "records" && selection === "cd")) change("");
                      setMessage("");
                    }
                    focusReader(field.current);
                  }}
                >
                  {m === "model_kit" ? "模型积木" : m ? mediaNames[m] : "自动"}
                </button>
              ),
            )}
          </fieldset>
          {lock === "vinyl" && (
            <fieldset className="scan-lock scan-format" aria-label="本轮唱片介质">
              {(["vinyl", "cd"] as const).map((format) => (
                <button
                  type="button"
                  key={format}
                  disabled={loading}
                  aria-pressed={selection === format}
                  onClick={() => {
                    // Switching away from CD would add a network the user has
                    // not selected. Require an explicit new choice in that case.
                    if (
                      mode === "records" &&
                      format !== selection &&
                      (selection === "cd" || !session.discogs)
                    )
                      change("");
                    setLock(format);
                    focusReader(field.current);
                  }}
                >
                  {recordFormats[format]}
                </button>
              ))}
            </fieldset>
          )}
          {canEnrich && (
            <label className="scan-smart">
              <input
                type="checkbox"
                disabled={loading}
                checked={enrich}
                onChange={(event) => {
                  const checked = event.target.checked;
                  if (!checked) stopSuggestions();
                  setSmart(checked);
                  focusReader(field.current);
                }}
              />
              <span>
                本轮智能补查 · 可能收费
                <small>缺资料时发送条码和媒介给 Gemini 与 Google 搜索。</small>
              </span>
            </label>
          )}
          {!canEnrich && session.gemini && (
            <p className="scan-warning">智能补查可能收费，可逐条选择。</p>
          )}
        </details>
        <p role="status">{message}</p>
        <ScanOrganizer
          open={organizing}
          sync={sync}
          session={session}
          onExpire={onExpire}
          disabled={loading || camera}
          recover={() => {
            change("");
            setLock("");
            void sync.connect(true);
          }}
        />
        <div className="scan-line scan-actions">
          <h3>待核对 · {queue.length}</h3>
          {!!retryable.length && (
            <button type="button" disabled={loading} onClick={() => retry(retryable)}>
              重试全部失败项（{retryable.length}）
            </button>
          )}
        </div>
        {ready.length > 1 && (
          <div className="scan-line scan-actions">
            <label>
              <input
                type="checkbox"
                checked={checked.length === ready.length}
                onChange={(e) => setSelected(e.target.checked ? [...readyIds] : [])}
              />
              全选可添加项（{ready.length}）
            </label>
            <button
              type="button"
              className="primary"
              disabled={!checked.length || loading || saving}
              onClick={() => void confirmBatch(checked)}
            >
              批量添加（{checked.length}）
            </button>
          </div>
        )}
        <ol aria-label="扫码结果">
          {queue.map((code) => {
            const copies = matches.get(code.key) ?? [];
            const sources = waiting.get(code.scanId);
            const pending = !!sources;
            const stopped = !pending && !!interrupted(code).length;
            const discogs =
              code.lookup && lookupRows(code.lookup).find((row) => row.source === "Discogs");
            const releaseUrl = discogs && sourceLink(discogs.source, discogs.sourceUrl, code.key);
            const allowed = readyIds.has(code.scanId);
            const choices =
              code.lookup && "choices" in code.lookup
                ? lookupRows(code.lookup).filter((r) => !r.weak)
                : [];
            const suggested =
              (automatic || mode === "google") &&
              !allowed &&
              !pending &&
              code.medium === "book" &&
              code.lookup
                ? reviewLookup("book", code.lookup).recommendation
                : undefined;
            const failed = !!failedSources(code.lookup).length;
            const draft = code.draft;
            const needsMedia =
              !code.medium &&
              !draft?.media_type &&
              (code.lookupMode === "product" ||
                !code.kind.startsWith("ISBN") ||
                possibleRecording(code.key));
            const target = scanMedium(code);
            const manual =
              session.gemini &&
              !pending &&
              !copies.length &&
              !!code.medium &&
              target &&
              !code.paidFor?.includes(target) &&
              (code.lookup ? needsEnrichment(code.medium, code.lookup) : !code.draft) &&
              !code.lookup?.guidance &&
              code.value.length !== 8 &&
              (target !== "book" || code.kind.startsWith("ISBN"));
            const quickSave = allowed && ready.length === 1;
            const retrySave =
              code.writeWarning && !pending && batchReady({ ...code, writeWarning: undefined });
            return (
              <li key={code.key}>
                <div className="scan-line">
                  {allowed && !quickSave && (
                    <input
                      aria-label={`选择添加 ${code.value}`}
                      type="checkbox"
                      checked={selected.includes(code.scanId)}
                      onChange={(e) =>
                        setSelected(
                          e.target.checked
                            ? [...selected, code.scanId]
                            : selected.filter((id) => id !== code.scanId),
                        )
                      }
                    />
                  )}
                  <strong>{code.value}</strong>
                  <small>{code.kind}</small>
                  <button
                    type="button"
                    onClick={() => {
                      remove(code.scanId);
                      if (code.paidFor) removedPayments.current.set(code.key, code.paidFor);
                      seen.delete(code.key);
                      setQueue((items) => items.filter((item) => item.key !== code.key));
                      setMessage("已移除该条码。");
                      focusReader(field.current);
                    }}
                  >
                    移除
                  </button>
                </div>
                {sources && <p>{sources.map((source) => `${source} 查询中…`).join(" · ")}</p>}
                {stopped && !copies.length && <p className="scan-amber">查询已中断，可重试。</p>}
                {possibleRecording(code.key) && (
                  <p className="scan-amber">可能为黑胶或其他音像制品，请核对媒介。</p>
                )}
                {code.writeWarning && <p role="alert">{code.writeWarning}</p>}
                {code.note && (!automatic || !draft) && (
                  <p className={failed ? "scan-amber" : undefined}>{code.note}</p>
                )}
                {releaseUrl && (
                  <a
                    className="discogs-lookup"
                    target="_blank"
                    rel="noreferrer noopener"
                    href={releaseUrl}
                  >
                    Discogs 发行资料 ↗
                  </a>
                )}
                {!session.discogs && code.medium === "vinyl" && !copies.length && (
                  <DiscogsLink code={code.key} recordFormat={code.recordFormat} />
                )}
                {!pending &&
                  !stopped &&
                  !failed &&
                  code.lookup &&
                  !draft &&
                  !copies.length &&
                  !code.lookup.guidance && <p>未查到同码版本，可手填或载入清单。</p>}
                {suggested && !copies.length && (
                  <div className="scan-recommend" aria-live="polite">
                    <b>{suggested.title}</b>
                    <p>
                      {[suggested.creator, suggested.publisher_or_label, suggested.release_year]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    <small>
                      {suggested.source} ·{" "}
                      {suggested.weak ? "未返回 ISBN，请核对版本" : "同码候选，请核对版本"}
                    </small>
                    <button
                      type="button"
                      className="primary"
                      onClick={() =>
                        leave({
                          mode: "new",
                          scan: {
                            ...code,
                            defaults: sync.defaults,
                            chosen: true,
                            chosenWeak: !!suggested.weak,
                            draft: suggestion("book", suggested),
                            source: suggested.source,
                          },
                        })
                      }
                    >
                      用这份资料填写
                    </button>
                  </div>
                )}
                {!suggested && draft?.title && (
                  <div className="scan-found">
                    <b>{draft.title}</b>
                    <p>
                      {[
                        draft.media_type && mediaLabel(draft.media_type, draft.metadata),
                        draft.creator,
                        draft.publisher_or_label,
                        draft.release_year,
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
                {!copies.length && (
                  <label className="scan-classify">
                    {target ? "更改媒介" : "藏品类别"}
                    <select
                      value={target ?? ""}
                      disabled={loading}
                      onChange={(event) => classify(code, event.currentTarget.value)}
                    >
                      <option value="" disabled>
                        请选择媒介
                      </option>
                      {Object.entries(mediaNames).map(([key, name]) => (
                        <option key={key} value={key}>
                          {key === "vinyl" ? "唱片 · 黑胶" : name}
                        </option>
                      ))}
                      <option value="cd">唱片 · CD</option>
                    </select>
                  </label>
                )}
                {manual && (
                  <button
                    type="button"
                    className="scan-consult"
                    disabled={loading}
                    onClick={() => {
                      if (
                        window.confirm(
                          `智能补查可能收费。仅向 Gemini 和 Google 搜索发送条码 ${code.key} 和媒介（${target === "cd" || target === "vinyl" ? recordFormats[target] : mediaNames[target]}）。结果仅供参考，不会填入表单。继续？`,
                        )
                      )
                        consult(code);
                    }}
                  >
                    单条智能补查 · 可能收费
                  </button>
                )}
                {!pending &&
                  !copies.length &&
                  target &&
                  code.paidFor?.includes(target) &&
                  !code.lookup?.attempts?.some((attempt) => attempt.source === "Gemini") && (
                    <p className="scan-warning">此条码和媒介已发起过智能补查，未重复发送。</p>
                  )}
                {code.lookup?.guidance && <SearchEntry result={code.lookup} />}
                {!pending && !needsMedia && !!choices.length && (
                  <details className="scan-choices">
                    <summary>按来源选择完整版本</summary>
                    {choices.map((choice, i) => (
                      <button
                        type="button"
                        key={JSON.stringify([choice, i])}
                        onClick={() =>
                          leave({
                            mode: "new",
                            scan: {
                              ...code,
                              defaults: sync.defaults,
                              chosen: true,
                              draft: scanDraft(code, suggestion(code.medium ?? "other", choice)),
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
                  </details>
                )}
                {copies.map((book) => (
                  <div key={book.id} data-former={isFormer(book.status)}>
                    <p>
                      {book.title} · {mediaLabel(book.media_type, book.metadata)} ·{" "}
                      {copyStatus(book)} #{book.id.slice(-6)}
                    </p>
                    {statusSummary(book) && <p>{statusSummary(book)}</p>}
                    {book.media_type === "gacha" && book.status === "owned" ? (
                      <>
                        <p>
                          {progress(book.metadata?.variants ?? [], book.metadata?.partial_album)}
                        </p>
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
                        <button
                          type="button"
                          onClick={() =>
                            leave({
                              mode: "edit",
                              book,
                              receive: book.status === "preorder" || book.status === "wishlist",
                            })
                          }
                        >
                          {book.status === "preorder" || book.status === "wishlist"
                            ? "标为已拥有"
                            : isFormer(book.status)
                              ? "查看记录"
                              : "查看已有"}
                        </button>
                        <button
                          type="button"
                          className="primary"
                          onClick={() =>
                            leave({
                              mode: "copy",
                              book,
                              scan: { ...code, defaults: sync.defaults },
                            })
                          }
                        >
                          再收一件
                        </button>
                      </div>
                    )}
                  </div>
                ))}
                {!copies.length && (
                  <div className="scan-line scan-review">
                    <span className={allowed ? "scan-green" : failed || draft ? "scan-amber" : ""}>
                      {allowed
                        ? "同码 · 待确认"
                        : draft?.title
                          ? "待核对"
                          : code.lookup?.guidance
                            ? "有参考资料"
                            : failed
                              ? "查询未完成"
                              : draft
                                ? "待核对"
                                : code.medium
                                  ? code.medium === "vinyl"
                                    ? recordFormats[code.recordFormat ?? "vinyl"]
                                    : mediaNames[code.medium]
                                  : code.kind.startsWith("ISBN")
                                    ? "ISBN · 请核对载体"
                                    : "请核对媒介"}
                    </span>
                    <button
                      type="button"
                      className={quickSave || suggested ? undefined : "primary"}
                      disabled={
                        needsMedia ||
                        loading ||
                        saving ||
                        (automatic && pending && sources?.[0] !== "Gemini")
                      }
                      onClick={() =>
                        leave({ mode: "new", scan: { ...code, defaults: sync.defaults } })
                      }
                    >
                      {automatic && pending && sources?.[0] !== "Gemini"
                        ? "正在查资料…"
                        : suggested
                          ? "查看其他资料"
                          : "核对后添加"}
                    </button>
                    {retrySave && (
                      <button
                        type="button"
                        disabled={loading || saving}
                        onClick={() => void confirmBatch([{ ...code, writeWarning: undefined }])}
                      >
                        重试未确认写入
                      </button>
                    )}
                    {quickSave && (
                      <button
                        type="button"
                        className="primary"
                        disabled={loading || saving}
                        onClick={() => void confirmBatch([code])}
                      >
                        {automatic ? "加入私密收藏" : "确认添加"}
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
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
          <span>{sync.enabled ? "清单随队列暂存" : "本机 JSON · 逐件确认后保存"}</span>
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
      </div>
    </dialog>
  );
}

import "./scanner.css";
