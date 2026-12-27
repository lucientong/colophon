import { useEffect, useRef, useState } from "react";
import type { LookupCandidate, LookupResult, LookupSource } from "../shared/lookup.ts";
import type { Media, RecordFormat } from "../shared/media.ts";
import { networks } from "../shared/scan-batches.ts";
import { barcode } from "./barcodes.ts";
import type { Session } from "./books.ts";
import { JapanVinyl } from "./japan-vinyl.tsx";
import { type Completion, fieldName } from "./lookup-fields.tsx";
import { mergeRetry } from "./scan-review.ts";
import { SearchEntry } from "./search-entry.tsx";

export { networks };
export type Mode = keyof typeof networks;
export function sourcesFor(
  mode: Mode,
  session: Session,
  recordFormat?: RecordFormat,
): readonly LookupSource[] {
  if (mode === "records" && recordFormat === "cd")
    return session.discogs ? ["MusicBrainz", "Discogs"] : networks.vinyl;
  return mode === "records" && session.discogs ? [...networks.records, "Discogs"] : networks[mode];
}

export function lookupNote(result: LookupResult) {
  const labels = {
    weak: "无同码证据",
    matched: "同码",
    missing: "无匹配",
    timeout: "超时",
    limited: "限流",
    unavailable: "暂不可用",
  };
  return (
    result.attempts
      ?.map((a) =>
        a.source === "Gemini" && a.status === "weak"
          ? "Gemini 仅供参考"
          : `${a.source} ${labels[a.status]}`,
      )
      .join(" · ") ?? ""
  );
}
export async function requestLookup(
  media: Mode,
  isbn: string,
  session: Session,
  signal: AbortSignal,
  onExpire: () => void,
  retrySources?: LookupSource[],
  recordFormat?: RecordFormat,
): Promise<LookupResult> {
  const vinyl = media === "vinyl" || media === "records";
  const product = media === "product";
  const multi = media === "booksGoogle" || media === "books" || media === "records";
  const sources = sourcesFor(media, session, recordFormat);
  const allowed = multi && retrySources ? retrySources : sources;
  if (
    !allowed.length ||
    allowed.some((name) => !sources.includes(name)) ||
    (allowed.includes("Google Books") && !session.googleBooks)
  )
    throw new Error("unexpected source");
  const body = product
    ? { code: isbn }
    : {
        [vinyl ? (recordFormat ?? "vinyl") : "isbn"]: isbn,
        ...(multi
          ? {
              multi: true,
              ...(retrySources || allowed.includes("Discogs")
                ? { sources: allowed }
                : media === "booksGoogle"
                  ? { google: true }
                  : {}),
            }
          : {}),
      };
  return query(product ? "product" : "lookup", body, allowed, session, signal, onExpire);
}

export async function requestGemini(
  code: string,
  media: Media,
  session: Session,
  signal: AbortSignal,
  onExpire: () => void,
  recordFormat?: RecordFormat,
) {
  if (!session.gemini) throw new Error("not configured");
  return query(
    "gemini",
    {
      code,
      media,
      ...(media === "vinyl" && recordFormat === "cd" ? { format: recordFormat } : {}),
    },
    ["Gemini"],
    session,
    signal,
    onExpire,
  );
}

async function query(
  endpoint: "gemini" | "product" | "lookup" | "discogs",
  body: object,
  allowed: readonly LookupSource[],
  session: Session,
  signal: AbortSignal,
  onExpire: () => void,
): Promise<LookupResult> {
  const abort = AbortSignal.any([session.signal, signal, AbortSignal.timeout(10000)]);
  const response = await fetch(`/api/admin/scan/${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": session.csrfToken },
    cache: "no-store",
    redirect: "error",
    signal: abort,
    body: JSON.stringify(body),
  });
  abort.throwIfAborted();
  if (response.status === 401 || response.status === 403) onExpire();
  if (!response.ok) throw new Error("unavailable");
  const result: LookupResult = await response.json();
  abort.throwIfAborted();
  if (
    (result.candidate?.source && !allowed.includes(result.candidate.source)) ||
    ("source" in result && !allowed.includes(result.source)) ||
    result.attempts?.some((a) => !allowed.includes(a.source)) ||
    ("choices" in result && result.choices.some((c) => c.source && !allowed.includes(c.source))) ||
    (endpoint === "gemini"
      ? !!result.candidate || "choices" in result || result.attempts?.length !== 1
      : !!result.guidance)
  )
    throw new Error("unexpected source");
  return result;
}

export function DiscogsLink({ code, recordFormat }: { code: string; recordFormat?: RecordFormat }) {
  if (!/^\d{13}$/.test(code)) return null;
  return (
    <a
      className="discogs-lookup"
      target="_blank"
      rel="noreferrer noopener"
      href={`https://www.discogs.com/search/?type=release&barcode=${code}${recordFormat === "cd" ? "&format=CD" : ""}`}
    >
      在 Discogs 核对发行版 ↗
    </a>
  );
}

export function sourceLink(source: LookupSource, url: string | undefined, isbn: string) {
  if (source === "Open Library") return `https://openlibrary.org/isbn/${isbn}`;
  if (!url) return;
  if (source === "Discogs" && /^https:\/\/www\.discogs\.com\/release\/[1-9]\d*$/.test(url))
    return url;
  if (source === "MusicBrainz" && /^https:\/\/musicbrainz\.org\/release\/[0-9a-f-]{36}$/i.test(url))
    return url;
  if (source === "Wikidata" && /^https:\/\/www\.wikidata\.org\/wiki\/Q\d+$/.test(url)) return url;
  if (source === "Google Books" && /^https:\/\/books\.google\.com\/books\?id=[\w-]+$/.test(url))
    return url;
}

function CatalogLookup({
  recordFormat,
  session,
  onExpire,
  completion,
  disabled,
}: {
  session: Session;
  onExpire: () => void;
  completion: Completion;
  recordFormat?: RecordFormat;
  disabled: boolean;
}) {
  const [catalog, setCatalog] = useState("");
  const [fallback, setFallback] = useState("");
  const [message, setMessage] = useState("");
  const [rows, setRows] = useState<LookupCandidate[]>([]);
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);
  const exact =
    completion.rows?.some((row) => !row.weak) ||
    Object.values(completion.applied).some((field) => !field.weak);
  const borrowed = Object.values(completion.applied).some((field) => field.weak);

  function clear() {
    request.current?.abort();
    setRows([]);
    setFallback("");
    setPending(false);
    setMessage("");
  }

  async function search() {
    if (disabled || pending || session.signal.aborted) return;
    const value = catalog.normalize("NFKC").trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9 ./_-]{1,63}$/.test(value) || !/\d/.test(value))
      return setMessage("请核对唱片编号，须含数字，可用英文、空格和 . / - _");
    clear();
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    try {
      const data = await query(
        "discogs",
        { catalog: value, ...(recordFormat === "cd" ? { format: recordFormat } : {}) },
        ["Discogs"],
        session,
        controller.signal,
        onExpire,
      );
      if (controller.signal.aborted || session.signal.aborted) return;
      const choices = "choices" in data ? data.choices.filter((row) => row.weak) : [];
      setRows(choices);
      if (!choices.length) {
        setFallback(value);
        switch (data.attempts?.[0]?.status) {
          case "missing":
            setMessage("未找到盘号和介质都相符的版本，请核对侧标或封套。");
            break;
          case "limited":
            setMessage("Discogs 查询过于频繁，请稍后再查。");
            break;
          case "timeout":
            setMessage("Discogs 查询超时，可重试或到站内核对。");
            break;
          default:
            setMessage("Discogs 暂不可用，可稍后重试或到站内核对。");
        }
      }
    } catch (error) {
      if (!controller.signal.aborted && !session.signal.aborted) {
        setFallback(value);
        setMessage(
          error instanceof Error && error.name === "TimeoutError"
            ? "盘号请求超时，请重试。"
            : "盘号请求未完成，请检查网络或稍后重试。",
        );
      }
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return (
    <details
      className="lookup-catalog"
      onToggle={(e) => {
        if (!e.currentTarget.open) clear();
      }}
    >
      <summary>按唱片编号查 Discogs</summary>
      <p>仅向 Discogs 发送盘号和介质，必要时核对发行详情。不同版次可能共用盘号，请对照封套核对。</p>
      <div className="lookup-catalog-entry">
        <input
          type="text"
          aria-label="唱片编号"
          maxLength={64}
          value={catalog}
          disabled={disabled}
          placeholder="如 ABCD-012"
          autoCapitalize="characters"
          onChange={(e) => {
            e.stopPropagation();
            clear();
            setCatalog(e.currentTarget.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void search();
            }
          }}
        />
        <button
          type="button"
          disabled={pending || disabled || !catalog.trim()}
          onClick={() => void search()}
        >
          {pending ? "查询中…" : "查盘号"}
        </button>
      </div>
      <p role="status">
        {message ||
          (!!rows.length &&
            (exact
              ? "已有同码资料，以下版本仅供对照。"
              : borrowed
                ? "已借用资料。如需换版，请先撤销补全。"
                : "无同码证据，仅可借用名称、艺人和厂牌的空白项。"))}
      </p>
      {fallback && (
        <a
          className="discogs-lookup"
          target="_blank"
          rel="noopener noreferrer"
          href={`https://www.discogs.com/search/?type=release&catno=${encodeURIComponent(fallback)}&format=${recordFormat === "cd" ? "CD" : "Vinyl"}`}
        >
          在 Discogs 按盘号核对 ↗
        </a>
      )}
      {rows.map((row) => {
        const link = sourceLink("Discogs", row.sourceUrl, "");
        return (
          <div className="catalog-edition" key={JSON.stringify(row)}>
            <strong>{row.title}</strong>
            <p>{[row.creator, row.publisher_or_label].filter(Boolean).join(" · ")}</p>
            <p>{[row.release_year, row.region, row.edition_note].filter(Boolean).join(" · ")}</p>
            <div className="lookup-actions">
              {link && (
                <a href={link} target="_blank" rel="noreferrer noopener">
                  发行详情 ↗
                </a>
              )}
              {!exact && !borrowed && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={(e) => {
                    const form = e.currentTarget.form;
                    if (form)
                      setMessage(
                        completion.borrow(form, row) ? "" : "已保留现有填写，没有可借用的空白项。",
                      );
                  }}
                >
                  借用资料
                </button>
              )}
            </div>
          </div>
        );
      })}
    </details>
  );
}

function BookChoices({
  completion,
  disabled,
  apply,
}: {
  completion: Completion;
  disabled: boolean;
  apply: (form: HTMLFormElement, row: NonNullable<Completion["recommendation"]>) => void;
}) {
  const { recommendation, rows, applied } = completion;
  if (!recommendation || !rows?.length) return null;
  const choices = [recommendation, ...rows.filter((row) => row !== recommendation)];
  const buttons = choices.map((row, index) => {
    const active =
      applied.title?.sources.includes(row.source) &&
      applied.title.value === row.title &&
      applied.title.weak === !!row.weak;
    return (
      <button
        key={JSON.stringify([row, index])}
        type="button"
        disabled={disabled}
        data-active={!!active}
        onClick={(event) => {
          const form = event.currentTarget.form;
          if (form) apply(form, row);
        }}
      >
        <strong>{row.title}</strong>
        <span>
          {[row.creator, row.publisher_or_label, row.release_year].filter(Boolean).join(" · ")}
        </span>
        <span className="choice-action">
          {active ? "已选" : row.weak ? "未返回 ISBN · 核对后采用" : "采用"} {row.source}
        </span>
      </button>
    );
  });
  const selected =
    applied.title &&
    !completion.saved &&
    rows.some(
      (row) => row.title === applied.title?.value && applied.title.sources.includes(row.source),
    );
  if (selected && buttons.length === 1) return null;
  const content = (
    <section className="lookup-books">
      <p>点选整份资料，保留手填内容{completion.saved && "，替换已存字段前会确认"}</p>
      {buttons.slice(0, 3)}
      {buttons.length > 3 && (
        <details>
          <summary>其他书目（{buttons.length - 3}）</summary>
          {buttons.slice(3)}
        </details>
      )}
    </section>
  );
  return selected ? (
    <details className="lookup-switch">
      <summary>更换书目来源 · 保留手填内容</summary>
      {content}
    </details>
  ) : (
    content
  );
}

export function Lookup({
  recordFormat,
  isbn,
  session,
  onExpire,
  completion,
  disabled,
  canQuery,
}: {
  isbn: string;
  session: Session;
  onExpire: () => void;
  completion: Completion;
  recordFormat?: RecordFormat;
  disabled: boolean;
  canQuery: boolean;
}) {
  const { media, rows, result, open, applied, undo, choose } = completion;
  const count = Object.keys(applied).length;
  const vinyl = media === "vinyl";
  const borrowed = vinyl && Object.values(applied).some((field) => field.weak);
  const [multi, setMulti] = useState(false);
  const [bookSelection, setBookSelection] = useState<LookupSource[]>(["Open Library"]);
  const bookProviders = session.googleBooks ? networks.booksGoogle : networks.books;
  const selected = bookProviders.filter((source) => bookSelection.includes(source));
  const mode: Mode = vinyl
    ? multi
      ? "records"
      : "vinyl"
    : selected.includes("Google Books")
      ? "booksGoogle"
      : selected.includes("Wikidata")
        ? "books"
        : "book";
  const providers = vinyl ? sourcesFor(mode, session, recordFormat) : selected;
  const [message, setMessage] = useState("");
  const [hideQuery, setHideQuery] = useState(!!rows?.length);
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  const latest = useRef(completion.receive);
  useEffect(() => {
    latest.current = completion.receive;
  });
  useEffect(() => () => request.current?.abort(), []);
  const report =
    result &&
    (!result.guidance || result.attempts?.some((attempt) => attempt.source !== "Gemini")) &&
    lookupNote(result);

  function matches(form: HTMLFormElement) {
    const field = form.elements.namedItem("identifier_value");
    return field instanceof HTMLInputElement && barcode(field.value)?.key === isbn;
  }

  async function lookup(form: HTMLFormElement | null) {
    if (!form || loading || disabled || borrowed || !providers.length || session.signal.aborted)
      return;
    if (!matches(form)) return setMessage("条码已更改，请重新扫码查询。");
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setMessage("");
    try {
      const next = await requestLookup(
        mode,
        isbn,
        session,
        controller.signal,
        onExpire,
        vinyl || mode === "book" ? undefined : selected,
        recordFormat,
      );
      if (controller.signal.aborted || session.signal.aborted) return;
      if (!matches(form)) return setMessage("条码已更改，未填入资料。");
      if (mode === "book" && !next.attempts)
        next.attempts = [
          { source: "Open Library", status: next.candidate ? "matched" : "missing" },
        ];
      const added = latest.current(form, vinyl ? next : mergeRetry(result, next));
      if ("source" in next) {
        if (!added && !completion.saved) setMessage("已保留现有填写，请核对候选资料。");
      } else
        setMessage(
          next.attempts?.some((a) => a.status !== "missing")
            ? "部分来源未能完成查询，可重试或手填。"
            : vinyl
              ? recordFormat === "cd"
                ? "未查到同码 CD，可手动填写。"
                : "未查到同码黑胶，可手动填写。"
              : "未查到书目，请手动填写。",
        );
    } catch {
      if (!controller.signal.aborted && !session.signal.aborted)
        setMessage("暂时无法查询，请稍后重试或手动填写。");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  return (
    <div className="scan-lookup">
      {canQuery && borrowed && <p>撤销借用的资料后，可重新查询条码。</p>}
      {canQuery && !borrowed && !hideQuery && (
        <div className="lookup-query">
          <p>
            {providers.length
              ? `查询会将${vinyl ? "条码" : " ISBN"} ${isbn} 发送给 ${providers.join("、")}，${completion.saved ? "仅预览候选书目" : "仅填入空白项"}。`
              : "请至少选择一个书目来源。"}
          </p>
          <div className="lookup-actions">
            {vinyl && (recordFormat !== "cd" || session.discogs) && (
              <label className="media-check">
                <input
                  type="checkbox"
                  checked={multi}
                  disabled={loading || disabled}
                  onChange={(e) => {
                    setMulti(e.target.checked);
                  }}
                />
                同时查 {sourcesFor("records", session, recordFormat).slice(1).join("、")}
              </label>
            )}
            <button
              type="button"
              disabled={loading || disabled || !providers.length}
              onClick={(e) => void lookup(e.currentTarget.form)}
            >
              {loading
                ? "查询中…"
                : vinyl
                  ? recordFormat === "cd"
                    ? "查询 CD"
                    : "查询黑胶"
                  : "查询书目"}
            </button>
            {!vinyl && (
              <details className="lookup-providers">
                <summary>选择书目来源</summary>
                {bookProviders.map((source) => (
                  <label key={source} className="media-check">
                    <input
                      type="checkbox"
                      checked={bookSelection.includes(source)}
                      disabled={loading || disabled}
                      onChange={(event) => {
                        event.stopPropagation();
                        setBookSelection(
                          event.currentTarget.checked
                            ? [...bookSelection, source]
                            : bookSelection.filter((s) => s !== source),
                        );
                      }}
                    />
                    {source}
                  </label>
                ))}
              </details>
            )}
          </div>
        </div>
      )}
      {message && <p role="status">{message}</p>}
      {vinyl && !session.discogs && <DiscogsLink recordFormat={recordFormat} code={isbn} />}
      {vinyl && session.discogs && (
        <CatalogLookup
          recordFormat={recordFormat}
          session={session}
          onExpire={onExpire}
          completion={completion}
          disabled={loading || disabled}
        />
      )}
      {vinyl && recordFormat !== "cd" && isbn && (
        <JapanVinyl key={isbn} code={isbn} completion={completion} disabled={disabled || loading} />
      )}
      {media === "book" && (
        <BookChoices
          completion={completion}
          disabled={loading || disabled}
          apply={(form, row) => {
            if (!matches(form)) return setMessage("条码已更改，未填入资料。");
            setMessage(completion.adoptBook(form, row) ?? "");
          }}
        />
      )}
      {result?.guidance && <SearchEntry result={result} />}
      {count > 0 && (
        <div className="lookup-applied">
          <span role="status">
            来源 · {[...new Set(Object.values(applied).flatMap((item) => item.sources))].join("、")}{" "}
            · 已补全 {count} 项
            {media === "book" &&
              Object.values(applied).some((field) => field.weak) &&
              " · 来源未返回 ISBN，请核对版本"}
          </span>
          <button
            type="button"
            disabled={loading || disabled}
            onClick={(e) => {
              undo(e.currentTarget.form);
              setMessage("");
            }}
          >
            撤销补全
          </button>
        </div>
      )}
      {open.length > 0 && (
        <section className="lookup-options">
          <strong>待核对 · 对照实物点选</strong>
          {open.map(([key, options]) => (
            <div key={key}>
              <p>{fieldName(media, key)}</p>
              <div className="lookup-actions">
                {options.map((option) => (
                  <button
                    type="button"
                    key={JSON.stringify(option)}
                    disabled={loading || disabled}
                    onClick={(e) => choose(e.currentTarget.form, key, option)}
                  >
                    {option.value} · {option.sources.join("、")}
                    {option.weak ? "（无同码证据）" : ""}
                  </button>
                ))}
                <button
                  type="button"
                  disabled={loading || disabled}
                  onClick={(e) => choose(e.currentTarget.form, key)}
                >
                  {key === "title" ? "手填" : "暂留空"}
                </button>
              </div>
            </div>
          ))}
        </section>
      )}
      {canQuery && !borrowed && hideQuery && (
        <button className="lookup-more" type="button" onClick={() => setHideQuery(false)}>
          重新查询
        </button>
      )}
      {(!!rows?.length || report) && (
        <details className="lookup-sources">
          <summary>查看原始来源与站外链接 ↗</summary>
          {report && <p>{report}</p>}
          {rows?.map((row) => {
            const url = sourceLink(row.source, row.sourceUrl, isbn);
            return (
              <div key={JSON.stringify(row)}>
                {row.source}
                {row.weak && " · 未返回对应条码"}
                <p>
                  {[
                    row.title,
                    row.creator,
                    row.publisher_or_label,
                    row.release_year,
                    row.region,
                    row.edition_note,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {url && (
                  <a href={url} target="_blank" rel="noreferrer noopener">
                    在 {row.source} 打开原页 ↗
                  </a>
                )}
              </div>
            );
          })}
        </details>
      )}
    </div>
  );
}

import "./lookup-fields.css";
