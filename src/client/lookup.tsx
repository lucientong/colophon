import { useEffect, useRef, useState } from "react";
import type { LookupCandidate, LookupResult, LookupSource } from "../shared/lookup.ts";
import { barcode } from "./barcodes.ts";
import type { Session } from "./books.ts";

export const networks = {
  book: ["Open Library"],
  vinyl: ["MusicBrainz"],
  books: ["Open Library", "Wikidata"],
  records: ["MusicBrainz", "Wikidata"],
  product: ["UPCitemdb"],
} as const;
export type Mode = keyof typeof networks;
export function lookupNote(result: LookupResult) {
  const labels = {
    matched: "同码",
    missing: "无匹配",
    timeout: "超时",
    limited: "限流",
    unavailable: "暂不可用",
  };
  return result.attempts?.map((a) => `${a.source} ${labels[a.status]}`).join(" · ") ?? "";
}
export async function requestLookup(
  media: Mode,
  isbn: string,
  session: Session,
  signal: AbortSignal,
  onExpire: () => void,
): Promise<LookupResult> {
  const vinyl = media === "vinyl" || media === "records";
  const product = media === "product";
  const multi = media === "books" || media === "records";
  const allowed: readonly LookupSource[] = networks[media];
  const abort = AbortSignal.any([session.signal, signal, AbortSignal.timeout(10000)]);
  const response = await fetch(product ? "/api/admin/scan/product" : "/api/admin/scan/lookup", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": session.csrfToken },
    cache: "no-store",
    redirect: "error",
    signal: abort,
    body: JSON.stringify(
      product
        ? { code: isbn }
        : { [vinyl ? "vinyl" : "isbn"]: isbn, ...(multi ? { multi: true } : {}) },
    ),
  });
  abort.throwIfAborted();
  if (response.status === 401 || response.status === 403) onExpire();
  if (!response.ok) throw new Error("unavailable");
  const result: LookupResult = await response.json();
  abort.throwIfAborted();
  if (
    ("source" in result && !allowed.includes(result.source)) ||
    result.attempts?.some((a) => !allowed.includes(a.source)) ||
    ("choices" in result && result.choices.some((c) => c.source && !allowed.includes(c.source)))
  )
    throw new Error("unexpected source");
  return result;
}

export function Lookup({
  isbn,
  media = "book",
  session,
  onExpire,
  changed,
  disabled,
}: {
  isbn: string;
  media?: "book" | "vinyl";
  session: Session;
  onExpire: () => void;
  changed: (artist?: LookupCandidate) => void;
  disabled: boolean;
}) {
  const vinyl = media === "vinyl";
  const source = vinyl ? "MusicBrainz" : "Open Library";
  const [multi, setMulti] = useState(false);
  const [report, setReport] = useState("");
  const [message, setMessage] = useState("");
  const [choices, setChoices] = useState<LookupCandidate[]>([]);
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);

  function matches(form: HTMLFormElement) {
    const field = form.elements.namedItem("identifier_value");
    return field instanceof HTMLInputElement && barcode(field.value)?.key === isbn;
  }

  function fill(form: HTMLFormElement | null, candidate: LookupCandidate) {
    if (!form || disabled || session.signal.aborted) return;
    if (!matches(form)) return setMessage("条码已更改，未填入资料。");
    let count = 0;
    let artist: LookupCandidate | undefined;
    for (const name of [
      "title",
      "creator",
      "publisher_or_label",
      "release_year",
      "region",
      "edition_note",
    ] as const) {
      const field = form.elements.namedItem(name);
      const value = candidate[name];
      if (
        field instanceof HTMLInputElement &&
        !field.value.trim() &&
        value != null &&
        !field.matches(":disabled")
      ) {
        field.value = String(value);
        if (vinyl && name === "creator") artist = candidate;
        count++;
      }
    }
    setChoices([]);
    if (count) changed(artist);
    setMessage(`来源 · ${candidate.source ?? source}，已填入 ${count} 项，请核对后保存。`);
  }

  async function lookup(form: HTMLFormElement | null) {
    if (!form || loading || disabled || session.signal.aborted) return;
    if (!matches(form)) return setMessage("条码已更改，请重新扫码查询。");
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setReport("");
    setMessage("");
    setChoices([]);
    try {
      const result = await requestLookup(
        multi ? (vinyl ? "records" : "books") : media,
        isbn,
        session,
        controller.signal,
        onExpire,
      );
      if (controller.signal.aborted || session.signal.aborted) return;
      if (!matches(form)) return setMessage("条码已更改，未填入资料。");
      setReport(lookupNote(result));
      if ("choices" in result) {
        setChoices(result.choices);
        return setMessage("有多个搜索结果，请核对下列同码版本，点选后填入。");
      }
      if (!result.candidate)
        return setMessage(
          result.attempts?.some((a) => a.status !== "missing")
            ? "部分来源未能完成查询，可重试或手填。"
            : vinyl
              ? "未查到同码黑胶，可手动填写。"
              : "未查到书目，请手动填写。",
        );
      fill(form, { ...result.candidate, source: result.source });
    } catch {
      if (!controller.signal.aborted && !session.signal.aborted)
        setMessage(`${source} 暂时无法查询，请稍后重试或手动填写。`);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  return (
    <div className="scan-lookup">
      <p>
        查询会将{vinyl ? "条码" : " ISBN"} {isbn} 发送给 {source}
        {multi ? " 和 Wikidata" : ""}，仅填入空白项。
      </p>
      <label className="media-check">
        <input
          type="checkbox"
          checked={multi}
          disabled={loading || disabled}
          onChange={(e) => {
            setMulti(e.target.checked);
            setReport("");
            setChoices([]);
            setMessage("");
          }}
        />
        同时查 Wikidata
      </label>
      <button
        type="button"
        disabled={loading || disabled}
        onClick={(e) => void lookup(e.currentTarget.form)}
      >
        {loading ? "查询中…" : vinyl ? "查询黑胶" : "查询书目"}
      </button>
      <p role="status">{message}</p>
      {report && <p>{report}</p>}
      {choices.map((choice, i) => (
        <div key={JSON.stringify(choice)}>
          <button
            type="button"
            disabled={loading || disabled}
            onClick={(e) => fill(e.currentTarget.form, choice)}
          >
            {i + 1}.{" "}
            {[
              choice.title,
              choice.creator,
              choice.publisher_or_label,
              choice.release_year,
              choice.region,
              choice.edition_note,
              choice.source,
            ]
              .filter(Boolean)
              .join(" · ")}
          </button>
        </div>
      ))}
    </div>
  );
}
