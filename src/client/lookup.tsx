import { useEffect, useRef, useState } from "react";
import type { LookupResult, LookupSource } from "../shared/lookup.ts";
import type { Media } from "../shared/media.ts";
import { barcode } from "./barcodes.ts";
import type { Session } from "./books.ts";
import { type Completion, fieldName } from "./lookup-fields.tsx";
import { SearchEntry } from "./search-entry.tsx";

export const networks = {
  book: ["Open Library"],
  vinyl: ["MusicBrainz"],
  booksGoogle: ["Open Library", "Wikidata", "Google Books"],
  books: ["Open Library", "Wikidata"],
  records: ["MusicBrainz", "Wikidata"],
  product: ["UPCitemdb"],
} as const;
export type Mode = keyof typeof networks;
export function sourcesFor(mode: Mode, session: Session): readonly LookupSource[] {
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
): Promise<LookupResult> {
  const vinyl = media === "vinyl" || media === "records";
  const product = media === "product";
  const multi = media === "booksGoogle" || media === "books" || media === "records";
  const sources = sourcesFor(media, session);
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
        [vinyl ? "vinyl" : "isbn"]: isbn,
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
) {
  if (!session.gemini) throw new Error("not configured");
  return query("gemini", { code, media }, ["Gemini"], session, signal, onExpire);
}

async function query(
  endpoint: "gemini" | "product" | "lookup",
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

export function DiscogsLink({ code }: { code: string }) {
  if (!/^\d{13}$/.test(code)) return null;
  return (
    <a
      className="discogs-lookup"
      target="_blank"
      rel="noreferrer noopener"
      href={`https://www.discogs.com/search/?type=release&barcode=${code}`}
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

export function Lookup({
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
  disabled: boolean;
  canQuery: boolean;
}) {
  const { media, rows, result, open, applied, undo, choose } = completion;
  const count = Object.keys(applied).length;
  const vinyl = media === "vinyl";
  const [multi, setMulti] = useState(false);
  const [google, setGoogle] = useState(false);
  const mode: Mode = vinyl
    ? multi
      ? "records"
      : "vinyl"
    : google
      ? "booksGoogle"
      : multi
        ? "books"
        : "book";
  const [message, setMessage] = useState("");
  const [hideQuery, setHideQuery] = useState(!!rows?.length);
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  const latest = useRef(completion.receive);
  useEffect(() => {
    latest.current = completion.receive;
  });
  useEffect(() => () => request.current?.abort(), []);
  const report = result && lookupNote(result);

  function matches(form: HTMLFormElement) {
    const field = form.elements.namedItem("identifier_value");
    return field instanceof HTMLInputElement && barcode(field.value)?.key === isbn;
  }

  async function lookup(form: HTMLFormElement | null) {
    if (!form || loading || disabled || session.signal.aborted) return;
    if (!matches(form)) return setMessage("条码已更改，请重新扫码查询。");
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setMessage("");
    try {
      const next = await requestLookup(mode, isbn, session, controller.signal, onExpire);
      if (controller.signal.aborted || session.signal.aborted) return;
      if (!matches(form)) return setMessage("条码已更改，未填入资料。");
      const added = latest.current(form, next);
      if ("source" in next) {
        if (!added) setMessage("已保留现有填写，请核对候选资料。");
      } else
        setMessage(
          next.attempts?.some((a) => a.status !== "missing")
            ? "部分来源未能完成查询，可重试或手填。"
            : vinyl
              ? "未查到同码黑胶，可手动填写。"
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
      {canQuery && !hideQuery && (
        <div className="lookup-query">
          <p>
            查询会将{vinyl ? "条码" : " ISBN"} {isbn} 发送给 {sourcesFor(mode, session).join("、")}
            ，仅填入空白项。
          </p>
          <div className="lookup-actions">
            <label className="media-check">
              <input
                type="checkbox"
                checked={multi}
                disabled={loading || disabled}
                onChange={(e) => {
                  setMulti(e.target.checked);
                  if (!e.target.checked) setGoogle(false);
                }}
              />
              同时查 Wikidata{vinyl && session.discogs && "、Discogs"}
            </label>
            {!vinyl && session.googleBooks && (
              <label className="media-check">
                <input
                  type="checkbox"
                  checked={google}
                  disabled={loading || disabled}
                  onChange={(e) => {
                    setGoogle(e.target.checked);
                    if (e.target.checked) setMulti(true);
                  }}
                />
                加查 Google Books
              </label>
            )}
            <button
              type="button"
              disabled={loading || disabled}
              onClick={(e) => void lookup(e.currentTarget.form)}
            >
              {loading ? "查询中…" : vinyl ? "查询黑胶" : "查询书目"}
            </button>
          </div>
          <p role="status">{message}</p>
        </div>
      )}
      {vinyl && !session.discogs && <DiscogsLink code={isbn} />}
      {result?.guidance && <SearchEntry result={result} />}
      {count > 0 && (
        <div className="lookup-applied">
          <span role="status">
            来源 · {[...new Set(Object.values(applied).flatMap((item) => item.sources))].join("、")}{" "}
            · 已补全 {count} 项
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
      {canQuery && hideQuery && (
        <button className="lookup-more" type="button" onClick={() => setHideQuery(false)}>
          重新查询
        </button>
      )}
      {(!!rows?.length || report) && (
        <details className="lookup-sources">
          <summary>查看原始来源</summary>
          {report && <p>{report}</p>}
          {rows?.map((row) => {
            const url = sourceLink(row.source, row.sourceUrl, isbn);
            return (
              <div key={JSON.stringify(row)}>
                {url ? (
                  <a href={url} target="_blank" rel="noreferrer noopener">
                    {row.source} ↗
                  </a>
                ) : (
                  row.source
                )}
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
              </div>
            );
          })}
        </details>
      )}
    </div>
  );
}

import "./lookup-fields.css";
