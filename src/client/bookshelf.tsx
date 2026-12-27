import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type Book, type BookStatus, isFormer } from "../shared/books.ts";
import {
  isKitBacklog,
  kitStatuses,
  kitTechniques,
  kitTypes,
  type Media,
  mediaLabel,
  mediaNames,
  progress,
  recordFormats,
} from "../shared/media.ts";
import { createBookSearch } from "../shared/search.ts";
import type { PendingScan } from "./barcodes.ts";
import { BatchEditor } from "./batch-editor.tsx";
import {
  canPublishBook,
  createShelfNotice,
  groupMatches,
  indexBooks,
  matchesKitProgress,
  requestBooks,
  type Session,
  statusNames,
} from "./books.ts";
import { BookEditor, type Selection } from "./editor.tsx";
import { statusSummary } from "./lifecycle.tsx";
import { OwnerExport } from "./owner-export.tsx";
import { readOwnerView, readScanMode, remember } from "./preferences.ts";
import { PrivateThumbnail } from "./private-thumbnail.tsx";
import { MediaShell } from "./public-media-display.tsx";
import type { Library } from "./scan-catalog.tsx";
import type { ScanMode } from "./scan-policy.ts";
import { restore, snapshot, useScanSync } from "./scan-sync.ts";
import { Scanner } from "./scanner.tsx";
import { ShelfSlots, type SlotStart } from "./shelf-slots.tsx";
import study from "./study.svg";
import { emptyTags, matchesTags, TagFilter } from "./tag-filter.tsx";
import "./books.css";

const OwnerShowcase = lazy(() => import("./owner-showcase.tsx"));
const batchSize = 40;
type Filter = BookStatus | "all" | "former";
function inFilter(book: Book, filter: Filter, searching: boolean) {
  if (filter === "all") return searching || !isFormer(book.status);
  return filter === "former" ? isFormer(book.status) : book.status === filter;
}
type Index = {
  books: Book[];
  regions: string[];
  tags: string[];
  search: ReturnType<typeof createBookSearch>;
};

type EntryProps = {
  byTag: (tag: string) => void;
  book: Book;
  select: (selection: Selection) => void;
  returnLoan: (book: Book) => Promise<void>;
};

function BookSpine({
  book,
  active,
  pick,
  session,
  onExpire,
}: {
  book: Book;
  active: boolean;
  pick: () => void;
  session: Session;
  onExpire: () => void;
}) {
  const characters = Array.from(book.title);
  const label = [
    book.title,
    book.creator,
    statusNames[book.status],
    book.visibility === "public" ? "公开" : "私密",
    `#${book.id.slice(-6)}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <li
      data-former={isFormer(book.status)}
      data-wide={book.media_type === "book" && characters.length > 16}
    >
      <button
        type="button"
        className={book.media_type === "book" ? "owner-spine" : "owner-object"}
        title={label}
        aria-label={`查看 · ${label}`}
        aria-current={active}
        onClick={pick}
      >
        {book.media_type === "book" ? (
          <strong data-long={characters.length > 7}>
            {characters.length > 32 ? `${characters.slice(0, 31).join("")}…` : book.title}
          </strong>
        ) : (
          <span className="public-art" data-media={book.media_type}>
            <MediaShell book={book} />
          </span>
        )}
        {book.spine_id && (
          <PrivateThumbnail
            silent
            key={book.spine_id}
            book={book}
            id={book.spine_id}
            session={session}
            onExpire={onExpire}
            alt="书脊"
          />
        )}
        <small>{statusNames[book.status]}</small>
      </button>
    </li>
  );
}

function BookRow({ book, select, returnLoan, byTag }: EntryProps) {
  const [returning, setReturning] = useState(false);
  const canReceive = book.status === "preorder" || book.status === "wishlist";
  const former = isFormer(book.status);
  return (
    <li data-former={former}>
      <button type="button" className="book-entry" onClick={() => select({ mode: "edit", book })}>
        <span
          className="binding"
          data-media={book.media_type}
          aria-hidden="true"
          data-shade={book.title.charCodeAt(0) % 4}
        >
          {book.media_type === "model_kit"
            ? book.metadata?.kit_type === "lego"
              ? "积木"
              : book.metadata?.grade || "KIT"
            : Array.from(book.title).slice(0, 4).join("")}
        </span>
        <span className="book-info">
          <strong>{book.title}</strong>
          <span className="loan-summary">{statusSummary(book)}</span>
          {book.media_type === "model_kit" && (
            <>
              <span>
                {[
                  book.metadata?.set_number && `#${book.metadata.set_number}`,
                  book.metadata?.series,
                  book.metadata?.piece_count && `${book.metadata.piece_count} 粒`,
                  book.metadata?.subject,
                  book.metadata?.manufacturer,
                  book.metadata?.grade,
                  book.metadata?.scale,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              {!canReceive && (
                <span className="collection-progress">
                  {[
                    book.metadata?.build_status
                      ? kitStatuses[book.metadata.build_status]
                      : "进度未记录",
                    ...(book.metadata?.techniques ?? []).map((key) => kitTechniques[key]),
                  ].join(" · ")}
                </span>
              )}
            </>
          )}
          {book.metadata?.variants && (
            <>
              <span className="collection-progress">
                {progress(book.metadata.variants, book.metadata.partial_album)}
              </span>
              <span>
                {book.metadata.variants
                  .map(
                    (row) =>
                      (row.secret ? "✦ " : "") +
                      row.name +
                      " " +
                      (row.qty ? `×${row.qty}` : "未收"),
                  )
                  .join(" · ")}
              </span>
            </>
          )}
          <span>
            {[
              mediaLabel(book.media_type, book.metadata),
              book.metadata?.packaging,
              book.metadata?.platform,
              book.metadata?.character,
              book.creator,
              book.publisher_or_label,
              book.release_year,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          <span>
            {[
              book.region,
              book.edition_note,
              book.shelf_location && `手填 · ${book.shelf_location}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          {book.shelf_slot_id && (
            <span>
              格位 · {book.shelf_slot_code}　{book.shelf_slot_name}
            </span>
          )}
          {book.identifier_value && <span className="book-code">{book.identifier_value}</span>}
          <span className="copy-label">
            <span>#{book.id.slice(-6)}</span>
            {book.signer_names.length > 0 && (
              <span className="signed">亲签　{book.signer_names.join("、")}</span>
            )}
            {book.visibility === "public" && <span>公开</span>}
          </span>
        </span>
        <span className="book-state" data-state={book.status}>
          {statusNames[book.status]}
        </span>
      </button>
      {book.tags?.length ? (
        <div className="book-tags">
          {book.tags.map((name) => (
            <button
              key={name}
              type="button"
              aria-label={`筛选标签 · ${name}`}
              onClick={() => byTag(name)}
            >
              #{name}
            </button>
          ))}
        </div>
      ) : null}
      {book.status === "lent" && (
        <button
          type="button"
          className="receive"
          disabled={returning}
          aria-label={`归还《${book.title}》#${book.id.slice(-6)}`}
          onClick={async () => {
            setReturning(true);
            try {
              await returnLoan(book);
            } finally {
              setReturning(false);
            }
          }}
        >
          归还
        </button>
      )}
      {canReceive && (
        <button
          className="receive"
          type="button"
          aria-label={`将《${book.title}》#${book.id.slice(-6)} 标为已拥有`}
          onClick={() => select({ mode: "edit", book, receive: true })}
        >
          标为已拥有
        </button>
      )}
    </li>
  );
}

export default function Bookshelf({
  resume,
  session,
  onExpire,
  signOut,
}: {
  resume: React.RefObject<import("./admin.tsx").ScanResume | undefined>;
  session: Session;
  onExpire: () => void;
  signOut: () => void;
}) {
  const [view, setView] = useState(readOwnerView);
  const [active, setActive] = useState<string>();
  const desk = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState<Index>();
  const [failed, setFailed] = useState(false);
  const [offline, setOffline] = useState(!navigator.onLine);
  const [batch, setBatch] = useState<{ books: Book[]; visibility?: Book["visibility"] }>();
  const [media, setMedia] = useState("");
  const [subtype, setSubtype] = useState("");
  const [kitFilter, setKitFilter] = useState("");
  const [region, setRegion] = useState("");
  const [signed, setSigned] = useState("");
  const [tags, setTags] = useState(emptyTags);
  const [query, setQuery] = useState("");
  const searchField = useRef<HTMLInputElement>(null);
  const [limit, setLimit] = useState(batchSize);
  const [filter, setFilter] = useState<Filter>("all");
  const scanOpener = useRef<HTMLButtonElement>(null);
  const recovered = resume.current;
  const [scanning, setScanning] = useState(
    () => recovered?.open || /^\/admin\/scan\/?$/.test(window.location.pathname),
  );
  const [library, setLibrary] = useState<Library>();
  const [scanLock, setScanLock] = useState<Media | "cd" | "">(recovered?.lock ?? "");
  const [scanSmart, setScanSmart] = useState(false);
  const [scanMode, setScanMode] = useState<ScanMode>(() => recovered?.mode ?? readScanMode());
  const [scanReport, setScanReport] = useState(
    recovered?.sync && !recovered.version
      ? "清单已保留，云端暂存状态不明。请在「批次与暂存」核对。"
      : "",
  );
  const [pending, setPending] = useState<PendingScan[]>(
    () => recovered?.batch.entries.map(restore) ?? [],
  );
  const scanSync = useScanSync(
    session,
    onExpire,
    pending,
    setPending,
    recovered?.batch.defaults,
    recovered?.version,
  );
  useLayoutEffect(() => {
    function stash() {
      if (!document.hidden || !pending.length || session.signal.aborted) return;
      resume.current = {
        proof: session.csrfToken,
        batch: { entries: pending.map(snapshot), defaults: scanSync.defaults },
        mode: scanMode,
        lock: scanLock,
        sync: scanSync.enabled,
        version: scanSync.syncedVersion,
        open: scanning,
        until: Date.now() + 300_000,
      };
    }
    resume.current = undefined;
    document.addEventListener("visibilitychange", stash, true);
    return () => document.removeEventListener("visibilitychange", stash, true);
  }, [
    pending,
    scanning,
    session,
    resume,
    scanMode,
    scanLock,
    scanSync.defaults,
    scanSync.enabled,
    scanSync.syncedVersion,
  ]);
  const [slots, setSlots] = useState<SlotStart>();
  const [selection, select] = useState<Selection>();
  const [message, setMessage] = useState("");
  const [{ announce, cancel }] = useState(() => createShelfNotice(setMessage));
  useEffect(() => cancel, [cancel]);

  useEffect(() => {
    function connectionChanged() {
      setOffline(!navigator.onLine);
      setIndex(undefined);
      setFailed(false);
    }
    window.addEventListener("offline", connectionChanged);
    window.addEventListener("online", connectionChanged);
    return () => {
      window.removeEventListener("offline", connectionChanged);
      window.removeEventListener("online", connectionChanged);
    };
  }, []);

  useEffect(() => {
    if (index || failed || offline) return;
    let ignore = false;
    async function load() {
      try {
        const response = await requestBooks(session);
        if (ignore) return;
        if (response.status === 403 || response.status === 401) return onExpire();
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (!ignore) {
          const books = indexBooks(result.items);
          setIndex({
            books,
            search: createBookSearch(books),
            regions: [
              ...new Set(books.flatMap((book) => (book.region ? [book.region] : []))),
            ].sort(),
            tags: [...new Set(books.flatMap((book) => book.tags ?? []))].sort(),
          });
        }
      } catch {
        if (!ignore && !session.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [session, onExpire, index, failed, offline]);

  function refresh() {
    setMedia("");
    setKitFilter("");
    setSubtype("");
    setSigned("");
    setRegion("");
    setTags(emptyTags);
    setBatch(undefined);
    select(undefined);
    setIndex(undefined);
    setFailed(false);
    setLimit(batchSize);
  }

  function saved(book: Book | null, visibility?: Book["visibility"], coverSaved?: boolean) {
    const scan = selection?.mode === "edit" ? selection.seriesScan : selection?.scan;
    if (book && scan) {
      const key = scan.key;
      setPending((items) => items.filter((item) => item.key !== key));
    }
    setFilter(book && isFormer(book.status) ? "former" : "all");
    if (!book) announce("已删除这件藏品");
    else if (visibility === "public") announce(`已公开《${book.title}》`);
    else if (visibility === "private") announce(`已将《${book.title}》转为私密`);
    else {
      const summary =
        coverSaved === false
          ? "收藏已保存，封面未确认。请在「管理图片」中核对。"
          : coverSaved
            ? "已保存收藏和私密封面"
            : `已保存《${book.title}》`;
      if (scanning && selection?.mode === "new" && (!scan || coverSaved !== undefined))
        setScanReport(summary);
      announce(summary);
    }
    refresh();
    window.scrollTo(0, 0);
  }

  async function returnLoan(book: Book) {
    try {
      const response = await requestBooks(session, {
        method: "PATCH",
        id: book.id,
        body: { revision: book.revision, status: "owned", lifecycle: {} },
      });
      if (response.status === 401 || response.status === 403) return onExpire();
      if (!response.ok) throw new Error();
      const { item } = await response.json();
      if (item?.id !== book.id || item.status !== "owned") throw new Error();
      announce(
        `已归还《${book.title}》${item.shelf_slot_code ? ` · 原格位 ${item.shelf_slot_code}` : ""}`,
      );
    } catch {
      if (!session.signal.aborted) announce("未能确认归还，请核对最新记录。");
    } finally {
      if (!session.signal.aborted) {
        setIndex(undefined);
        setFailed(false);
      }
    }
  }

  function changeFilter(value: Filter) {
    setFilter(value);
    setLimit(batchSize);
    announce("");
  }

  function changeQuery(value: string) {
    setQuery(value);
    changeFilter(filter);
  }

  const matches = useMemo(() => {
    if (!index) return;
    try {
      const scoped = index
        .search(query)
        .filter(
          (book) =>
            (!media || media === book.media_type) &&
            (!subtype ||
              (media === "vinyl"
                ? (book.metadata?.format ?? "vinyl")
                : (book.metadata?.kit_type ?? "plastic_model")) === subtype) &&
            (!region || book.region === region) &&
            matchesTags(tags, book.tags) &&
            (!signed || (signed === "yes") === book.signer_names.length > 0),
        );
      const results = kitFilter
        ? scoped.filter((book) => matchesKitProgress(book, kitFilter))
        : scoped;
      const backlog = media === "model_kit" ? scoped.filter(isKitBacklog).length : 0;
      return { results, groups: groupMatches(results, query), backlog };
    } catch {
      return;
    }
  }, [index, query, media, region, tags, signed, kitFilter, subtype]);
  const results = matches?.results;
  const searching = !!query.trim();
  const filtered = results?.filter((book) => inFilter(book, filter, searching)) ?? [];
  const editable = filtered.filter((book) => book.visibility === "private");
  const publishable = editable.filter(canPublishBook);
  const published = filtered.filter((book) => book.visibility === "public");
  const unavailable = failed || (index && !results);
  const count = (books: Book[], value: Filter) =>
    books.filter((book) => inFilter(book, value, searching)).length;
  const total = results && count(results, filter);
  let remaining = limit;
  const groups = matches?.groups.map(({ heading, books }) => {
    const visible = books.filter((book) => inFilter(book, filter, searching));
    const page = visible.slice(0, remaining);
    remaining -= page.length;
    return { heading, page, visible, owned: count(books, "owned") + count(books, "lent") };
  });

  const objects = view === "study" ? (groups?.flatMap((g) => g.visible) ?? []) : [];
  const chosen = Math.max(
    0,
    objects.findIndex((b) => b.id === active),
  );
  const focus = objects[chosen];
  return (
    <section className="bookshelf">
      <div className="owner">
        <span>
          <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            aria-hidden="true"
          >
            <rect x="3" y="7" width="10" height="8" rx="1.5" />
            <path d="M5 7V5a3 3 0 0 1 6 0v2" />
          </svg>
          仅自己可见
        </span>
        <fieldset className="owner-view" aria-label="我的书房">
          {(["catalog", "study"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={view === mode}
              onClick={() => {
                setView(mode);
                remember("colophon.owner.view", mode);
              }}
            >
              {mode === "catalog" ? "目录" : "书房"}
            </button>
          ))}
          <button type="button" disabled={!results} onClick={() => setSlots({ page: "list" })}>
            格位
          </button>
        </fieldset>
        <button type="button" onClick={signOut}>
          退出登录
        </button>
      </div>
      <div className="book-title">
        <h1>我的收藏</h1>
        <button
          ref={scanOpener}
          className="scan-open"
          type="button"
          disabled={!results}
          onClick={() => setScanning(true)}
        >
          <svg
            aria-hidden="true"
            width="19"
            height="19"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <path d="M1 6V2h4m10 0h4v4M1 14v4h4m10 0h4v-4M5 6v8m3-8v8m4-8v8m3-8v8" />
          </svg>
          扫码{pending.length ? ` (${pending.length})` : ""}
        </button>
        <button
          type="button"
          disabled={!results}
          className="primary"
          onClick={() => select({ mode: "new" })}
        >
          <span aria-hidden="true">＋</span> 添加收藏
        </button>
      </div>
      <search className="book-search">
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          aria-hidden="true"
        >
          <circle cx="10" cy="10" r="7" />
          <path d="m15 15 6 6" />
        </svg>
        <input
          ref={searchField}
          type="search"
          autoComplete="off"
          spellCheck={false}
          aria-label="查找藏品"
          placeholder={
            media === "model_kit"
              ? "查重 · 条码、套装编号、机体或等级"
              : "查重 · ISBN、名称、款式、签名人"
          }
          value={query}
          onChange={(event) => changeQuery(event.target.value)}
        />
        {query && (
          <button
            type="button"
            aria-label="清除搜索"
            onClick={() => {
              changeQuery("");
              searchField.current?.focus();
            }}
          >
            ×
          </button>
        )}
      </search>
      <div className="media-filters">
        <select
          disabled={!results}
          aria-label="媒介"
          value={media}
          onChange={(e) => {
            setMedia(e.target.value);
            setKitFilter("");
            setSubtype("");
            changeFilter(filter);
          }}
        >
          <option value="">全部媒介</option>
          {Object.entries(mediaNames).map(([key, label]) => (
            <option value={key} key={key}>
              {label}
            </option>
          ))}
        </select>
        <select
          disabled={!results}
          aria-label="地区"
          value={region}
          onChange={(e) => {
            setRegion(e.target.value);
            changeFilter(filter);
          }}
        >
          <option value="">全部地区</option>
          {index?.regions.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
        <select
          disabled={!results}
          aria-label="亲签"
          value={signed}
          onChange={(e) => {
            setSigned(e.target.value);
            changeFilter(filter);
          }}
        >
          <option value="">全部签名</option>
          <option value="yes">有亲签</option>
          <option value="no">无亲签</option>
        </select>
        <TagFilter
          value={tags}
          options={index?.tags}
          disabled={!results}
          change={(next) => {
            setTags(next);
            changeFilter(filter);
          }}
        />
        {(media === "model_kit" || media === "vinyl") && (
          <div className="kit-filters">
            <select
              disabled={!results}
              aria-label={media === "vinyl" ? "筛选唱片介质" : "筛选模型类型"}
              value={subtype}
              onChange={(event) => {
                setSubtype(event.target.value);
                changeFilter(filter);
              }}
            >
              <option value="">{media === "vinyl" ? "全部介质" : "全部模型类型"}</option>
              {Object.entries(media === "vinyl" ? recordFormats : kitTypes).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        )}
        {media === "model_kit" && (
          <div className="kit-filters">
            <select
              disabled={!results}
              aria-label="筛选拼装进度"
              value={kitFilter}
              onChange={(event) => {
                setKitFilter(event.target.value);
                changeFilter("all");
              }}
            >
              <option value="">全部进度</option>
              <option value="backlog">仅看堆积</option>
              {Object.entries(kitStatuses).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
              <option value="unset">进度未记录</option>
            </select>
            <span>堆积 {matches?.backlog ?? "—"} 盒</span>
          </div>
        )}
      </div>
      <div className="book-tabs">
        {(["all", "owned", "lent", "preorder", "wishlist", "former"] as const).map((value) => (
          <button
            type="button"
            key={value}
            disabled={!results}
            aria-pressed={
              filter === value || (value === "former" && (filter === "sold" || filter === "gifted"))
            }
            onClick={() => changeFilter(value)}
          >
            {value === "all" ? "全部" : value === "former" ? "曾拥有" : statusNames[value]}
            <small>{results ? count(results, value) : "—"}</small>
          </button>
        ))}
      </div>
      {(filter === "former" || filter === "sold" || filter === "gifted") && (
        <fieldset className="former-tabs" aria-label="曾拥有的藏品">
          {(["former", "sold", "gifted"] as const).map((value) => (
            <button
              type="button"
              key={value}
              aria-pressed={filter === value}
              disabled={!results}
              onClick={() => changeFilter(value)}
            >
              {value === "former" ? "全部记录" : statusNames[value]}
              {results && <small>{count(results, value)}</small>}
            </button>
          ))}
        </fieldset>
      )}
      <div className="batch-bar">
        <div role="status" className="shelf-notice">
          {message}
        </div>
        <button
          type="button"
          disabled={!publishable.length}
          onClick={() => setBatch({ books: publishable, visibility: "public" })}
        >
          批量公开
        </button>
        <button
          type="button"
          disabled={!published.length}
          onClick={() => setBatch({ books: published, visibility: "private" })}
        >
          批量转为私密
        </button>
        <button
          type="button"
          disabled={!editable.length}
          onClick={() => setBatch({ books: editable })}
        >
          批量修改
        </button>
        <OwnerExport session={session} onExpire={onExpire} />
      </div>
      {batch && (
        <BatchEditor
          books={batch.books}
          visibility={batch.visibility}
          session={session}
          onExpire={onExpire}
          close={() => setBatch(undefined)}
          refresh={(text) => {
            announce(text);
            refresh();
          }}
        />
      )}
      <div role="status" className="shelf-message">
        {offline ? (
          <p>网络已断开，暂时无法查重。恢复连接后将重新加载。</p>
        ) : unavailable ? (
          <p>藏品索引不可用，暂时无法查重。</p>
        ) : total === undefined ? (
          <p>正在读取藏品…</p>
        ) : (
          query.trim() && <span className="search-count">找到 {total} 条匹配记录</span>
        )}
      </div>
      {unavailable && (
        <button className="shelf-more" type="button" onClick={refresh}>
          重新加载
        </button>
      )}
      {total !== undefined &&
        (total === 0 ? (
          <div className="book-empty">
            {filter !== "all" ? (
              <>
                <h2>这一栏没有匹配记录</h2>
                <button type="button" onClick={() => changeFilter("all")}>
                  查看全部状态
                </button>
              </>
            ) : query.trim() || media || region || signed || tags.selected.length ? (
              <>
                <h2>未找到匹配记录</h2>
                <p>试试其他名称、款式或筛选条件。</p>
              </>
            ) : (
              <>
                <img className="study" src={study} alt="" width={560} height={308} />
                <h2>添加第一件收藏</h2>
                <p>新添加的收藏默认为私密，仅自己可见。</p>
              </>
            )}
          </div>
        ) : (
          <>
            {focus && (
              <div ref={desk}>
                <Suspense fallback={<p>正在布置展桌…</p>}>
                  <OwnerShowcase
                    key={`${focus.id}:${focus.revision}`}
                    book={focus}
                    position={chosen}
                    total={objects.length}
                    session={session}
                    onExpire={onExpire}
                    move={(step) =>
                      setActive(objects[(chosen + step + objects.length) % objects.length]?.id)
                    }
                    edit={() => select({ mode: "edit", book: focus })}
                  />
                </Suspense>
              </div>
            )}
            {groups?.map(({ heading, page, owned }) => {
              return (
                page.length > 0 && (
                  <div key={heading}>
                    {heading && (
                      <h2 className="match-heading">
                        {heading}
                        <small>现有 {owned} 件</small>
                      </h2>
                    )}
                    <ul className={view === "study" ? "owner-rack" : "book-list"}>
                      {page.map((book) =>
                        view === "study" ? (
                          <BookSpine
                            key={`${book.id}:${book.revision}`}
                            session={session}
                            onExpire={onExpire}
                            book={book}
                            active={focus?.id === book.id}
                            pick={() => {
                              setActive(book.id);
                              desk.current?.scrollIntoView({ block: "start" });
                            }}
                          />
                        ) : (
                          <BookRow
                            byTag={(name) => {
                              setTags({ selected: [name], all: false });
                              changeFilter(filter);
                              searchField.current?.scrollIntoView({ block: "start" });
                            }}
                            key={book.id}
                            book={book}
                            select={select}
                            returnLoan={returnLoan}
                          />
                        ),
                      )}
                    </ul>
                  </div>
                )
              );
            })}
            {total > limit && (
              <button
                type="button"
                className="shelf-more"
                onClick={() => setLimit(limit + batchSize)}
              >
                显示更多（还有 {total - limit} 件）
              </button>
            )}
          </>
        ))}
      {scanning && index && !slots && !selection && (
        <Scanner
          key={scanSync.generation}
          sync={scanSync}
          smart={scanSmart}
          setSmart={setScanSmart}
          mode={scanMode}
          setMode={setScanMode}
          lock={scanLock}
          setLock={setScanLock}
          session={session}
          onExpire={onExpire}
          books={index.books}
          library={library}
          setLibrary={setLibrary}
          finishBatch={(summary) => {
            setScanReport(summary);
            refresh();
          }}
          report={scanReport}
          pending={pending}
          setPending={setPending}
          leave={(next) => {
            setScanReport("");
            if (!next) {
              setScanSmart(false);
              setScanMode(readScanMode());
              setScanLock("");
              setScanning(false);
              requestAnimationFrame(() => scanOpener.current?.focus());
            }
            select(next);
          }}
        />
      )}
      {slots && (
        <ShelfSlots
          start={slots}
          books={index?.books}
          failed={failed}
          session={session}
          onExpire={onExpire}
          refreshBooks={() => {
            setIndex(undefined);
            setFailed(false);
          }}
          close={(book) => {
            setSlots(undefined);
            if (book) select({ mode: "edit", book });
          }}
        />
      )}
      {selection && (
        <BookEditor
          key={selection.mode}
          books={index?.books}
          selection={selection}
          session={session}
          onExpire={onExpire}
          onClose={() => select(undefined)}
          onSlots={(start) => {
            select(undefined);
            setSlots(start);
          }}
          onCopy={(book) => select({ mode: "copy", book })}
          onRefresh={refresh}
          onImages={(book) => {
            select({ mode: "edit", book });
            setIndex(undefined);
            setFailed(false);
          }}
          onSaved={saved}
        />
      )}
    </section>
  );
}
