import { useCallback, useEffect, useRef, useState } from "react";
import type { LookupCandidate, LookupResult, LookupSource } from "../shared/lookup.ts";
import type { Media } from "../shared/media.ts";
import type { PendingScan } from "./barcodes.ts";
import type { Session } from "./books.ts";
import { lookupNote, type Mode, networks, requestLookup } from "./lookup.tsx";
import { reviewLookup } from "./review-lookup.ts";
import { failedResult, failedSources, mergeRetry } from "./scan-review.ts";

export type { Mode };
export function medium(mode: Mode) {
  if (mode === "records") return "vinyl";
  if (mode === "books" || mode === "booksGoogle") return "book";
  return mode === "product" ? "other" : mode;
}

// Only for a release explicitly selected by its owner.
export function suggestion(media: Media, candidate: LookupCandidate) {
  return {
    media_type: media,
    ...(media === "vinyl" && candidate.artist_id
      ? { metadata: { artist_id: candidate.artist_id } }
      : {}),
    title: candidate.title,
    creator: candidate.creator,
    release_year: candidate.release_year,
    publisher_or_label: candidate.publisher_or_label,
    region: candidate.region,
    edition_note: candidate.edition_note,
  };
}

function patchFor(entry: PendingScan, result: LookupResult): Partial<PendingScan> {
  const lookup = mergeRetry(entry.lookup, result);
  const { rows, draft } = reviewLookup(entry.medium ?? "other", lookup);
  // A matched product title provides no evidence of its category.
  if (!entry.medium) delete draft.media_type;
  const failed = failedSources(lookup);
  const note = [
    lookupNote(lookup),
    !rows.length && !failed.length ? "未查到同码版本，可手填或载入清单。" : "",
  ]
    .filter(Boolean)
    .join("。");
  return { lookup, note, draft: rows.length ? draft : undefined, source: rows[0]?.source };
}

export function useScanLookup(
  session: Session,
  onExpire: () => void,
  setMode: (mode: Mode | "") => void,
  setQueue: React.Dispatch<React.SetStateAction<PendingScan[]>>,
) {
  const [jobs, setJobs] = useState<PendingScan[]>([]);
  const running = useRef(new Map<string, AbortController>());
  const nextStart = useRef(0);
  const stop = useCallback(() => {
    for (const controller of running.current.values()) controller.abort();
    running.current.clear();
  }, []);
  useEffect(() => stop, [stop]);

  // Stagger starts to respect provider quotas, but a slow response need not
  // block the next item. Only a user action can queue a new or failed scan.
  useEffect(() => {
    const active = running.current;
    const first = jobs.find((j) => !active.has(j.scanId));
    const target = first?.lookupMode;
    if (!first || !target || active.size >= 2 || session.signal.aborted) return;
    const timer = window.setTimeout(
      async () => {
        const controller = new AbortController();
        const { signal } = controller;
        active.set(first.scanId, controller);
        nextStart.current = Date.now() + (target === "product" ? 1600 : 1200);
        setJobs((list) => [...list]);
        const failed = failedSources(first.lookup);
        let result: LookupResult;
        try {
          result = await requestLookup(
            target,
            first.key,
            session,
            signal,
            onExpire,
            failed.length ? failed : undefined,
          );
        } catch {
          result = failedResult(failed.length ? failed : networks[target]);
        }
        if (signal.aborted || session.signal.aborted) return;
        const patch = patchFor(first, result);
        setQueue((list) =>
          list.map((item) => (item.scanId === first.scanId ? { ...item, ...patch } : item)),
        );
        active.delete(first.scanId);
        setJobs((list) => list.filter((job) => job.scanId !== first.scanId));
      },
      Math.max(0, nextStart.current - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [jobs, session, onExpire, setQueue]);

  return {
    jobs,
    change: (value: Mode | "") => {
      stop();
      setJobs([]);
      setMode(value);
    },
    remove: (id: string) => {
      running.current.get(id)?.abort();
      running.current.delete(id);
      setJobs((list) => list.filter((j) => j.scanId !== id));
    },
    enqueue: useCallback((entry: PendingScan) => setJobs((list) => [...list, entry]), []),
    retry: (entries: PendingScan[]) => {
      const sources = new Set(
        entries.flatMap((e): readonly LookupSource[] =>
          e.lookupMode && !e.lookup ? networks[e.lookupMode] : failedSources(e.lookup),
        ),
      );
      if (
        !entries.length ||
        !window.confirm(
          `仅重试 ${entries.length} 条失败或中断的来源，按原查询发送对应号码到 ${[...sources].join("、")}。继续？`,
        )
      )
        return;
      setJobs((list) => [
        ...list,
        ...entries.filter((e) => !list.some((j) => j.scanId === e.scanId)),
      ]);
    },
  };
}
