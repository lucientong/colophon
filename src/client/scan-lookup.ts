import { useCallback, useEffect, useRef, useState } from "react";
import type { BookInput } from "../shared/books.ts";
import type { LookupCandidate, LookupResult, LookupSource } from "../shared/lookup.ts";
import type { Media } from "../shared/media.ts";
import type { PendingScan } from "./barcodes.ts";
import type { Session } from "./books.ts";
import { lookupNote, type Mode, requestGemini, requestLookup } from "./lookup.tsx";
import { needsEnrichment, reviewLookup } from "./review-lookup.ts";
import type { ScanMode } from "./scan-policy.ts";
import { failedResult, mergeRetry, retrySources } from "./scan-review.ts";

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
    ...(media === "vinyl" && !candidate.weak && (candidate.artist_id || candidate.discogs_id)
      ? {
          metadata: {
            ...(candidate.artist_id ? { artist_id: candidate.artist_id } : {}),
            ...(candidate.source === "Discogs" && candidate.discogs_id
              ? { discogs_id: candidate.discogs_id }
              : {}),
          },
        }
      : {}),
    title: candidate.title,
    creator: candidate.creator,
    release_year: candidate.release_year,
    publisher_or_label: candidate.publisher_or_label,
    region: candidate.region,
    edition_note: candidate.edition_note,
  };
}

export function scanDraft(entry: PendingScan, draft: BookInput): BookInput {
  if (entry.recordFormat !== "cd" || draft.media_type !== "vinyl") return draft;
  return { ...draft, metadata: { ...draft.metadata, format: "cd" } };
}

export function scanMedium(entry: PendingScan) {
  const type = entry.medium ?? entry.draft?.media_type;
  return type === "vinyl" && (entry.recordFormat ?? entry.draft?.metadata?.format) === "cd"
    ? "cd"
    : type;
}

export function patchFor(entry: PendingScan, lookup: LookupResult): Partial<PendingScan> {
  const { rows, draft } = reviewLookup(entry.medium ?? "other", lookup);
  if (!entry.medium) delete draft.media_type;
  const note = lookupNote(lookup);
  return {
    lookup,
    note,
    draft: rows.length ? scanDraft(entry, draft) : undefined,
    source: rows[0]?.source,
  };
}

type Job = {
  entry: PendingScan;
  sources: readonly LookupSource[];
  consent?: number;
};

export function useScanLookup(
  session: Session,
  onExpire: () => void,
  setMode: (mode: ScanMode) => void,
  setQueue: React.Dispatch<React.SetStateAction<PendingScan[]>>,
) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [suggestions, setSuggestions] = useState<PendingScan[]>([]);
  const paid = useRef<AbortController | undefined>(undefined);
  const nextPaid = useRef(0);
  const consent = useRef(0);
  const running = useRef(new Map<string, AbortController>());
  const nextStart = useRef(0);
  const stopPaid = useCallback(() => {
    consent.current++;
    paid.current?.abort();
    paid.current = undefined;
  }, []);
  const stop = useCallback(() => {
    stopPaid();
    for (const controller of running.current.values()) controller.abort();
    running.current.clear();
  }, [stopPaid]);
  useEffect(() => stop, [stop]);

  const update = useCallback(
    (entry: PendingScan, result: LookupResult) => {
      const patch = patchFor(entry, result);
      setQueue((items) =>
        items.map((item) => (item.scanId === entry.scanId ? { ...item, ...patch } : item)),
      );
    },
    [setQueue],
  );

  // Per-code requests start together. Show each response without waiting for the slowest source.
  useEffect(() => {
    const active = running.current;
    const job = jobs.find((j) => !active.has(j.entry.scanId));
    const target = job?.entry.lookupMode;
    if (!job || !target || active.size >= 2 || session.signal.aborted) return;
    const { entry, sources } = job;
    const timer = window.setTimeout(
      async () => {
        const controller = new AbortController();
        const { signal } = controller;
        active.set(entry.scanId, controller);
        nextStart.current = Date.now() + (target === "product" ? 1600 : 1200);
        setJobs((list) => [...list]);
        let combined = entry.lookup;
        await Promise.all(
          sources.map(async (source) => {
            let next: LookupResult;
            try {
              next = await requestLookup(
                target,
                entry.key,
                session,
                signal,
                onExpire,
                [source],
                entry.recordFormat,
              );
              if (!next.attempts?.length) {
                next.attempts = [
                  { source, status: next.candidate || "choices" in next ? "matched" : "missing" },
                ];
              }
            } catch (error) {
              next = failedResult([source], error);
            }
            if (signal.aborted || session.signal.aborted) return;
            combined = mergeRetry(combined, next);
            update(entry, combined);
            setJobs((list) =>
              list.map((j) =>
                j.entry.scanId === entry.scanId
                  ? { ...j, sources: j.sources.filter((s) => s !== source) }
                  : j,
              ),
            );
          }),
        );
        if (signal.aborted || session.signal.aborted) return;
        if (
          job.consent === consent.current &&
          session.gemini &&
          entry.medium &&
          combined &&
          needsEnrichment(entry.medium, combined)
        ) {
          const lookup = combined;
          setSuggestions((list) => [...list, { ...entry, lookup }]);
        }
        active.delete(entry.scanId);
        setJobs((list) => list.filter((j) => j.entry.scanId !== entry.scanId));
      },
      Math.max(0, nextStart.current - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [jobs, session, onExpire, update]);

  // A single independent paid lane keeps slow grounding calls off the free lookup queue.
  useEffect(() => {
    const entry = suggestions[0];
    const medium = entry?.medium;
    const target = entry && scanMedium(entry);
    if (!entry || !medium || !target || paid.current || !session.gemini || session.signal.aborted)
      return;
    const timer = window.setTimeout(
      async () => {
        const controller = new AbortController();
        paid.current = controller;
        setQueue((items) =>
          items.map((item) =>
            item.scanId === entry.scanId
              ? { ...item, paidFor: [...(item.paidFor ?? []), target] }
              : item,
          ),
        );
        nextPaid.current = Date.now() + 1600;
        let next: LookupResult;
        try {
          next = await requestGemini(
            entry.key,
            medium,
            session,
            controller.signal,
            onExpire,
            entry.recordFormat,
          );
        } catch (error) {
          next = failedResult(["Gemini"], error);
        }
        if (controller.signal.aborted || session.signal.aborted) return;
        update(entry, mergeRetry(entry.lookup, next));
        paid.current = undefined;
        setSuggestions((list) => list.filter((item) => item.scanId !== entry.scanId));
      },
      Math.max(0, nextPaid.current - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [suggestions, session, onExpire, update, setQueue]);

  return {
    waiting: new Map<string, readonly LookupSource[]>([
      ...jobs.map((j) => [j.entry.scanId, j.sources] as const),
      ...suggestions.map((entry) => [entry.scanId, ["Gemini"]] as const),
    ]),
    stopSuggestions: () => {
      stopPaid();
      setSuggestions([]);
    },
    change: (value: ScanMode) => {
      stop();
      setJobs([]);
      setSuggestions([]);
      setMode(value);
    },
    remove: (id: string) => {
      running.current.get(id)?.abort();
      running.current.delete(id);
      setJobs((list) => list.filter((j) => j.entry.scanId !== id));
      if (suggestions[0]?.scanId === id) {
        paid.current?.abort();
        paid.current = undefined;
      }
      setSuggestions((list) => list.filter((item) => item.scanId !== id));
    },
    enqueue: useCallback((entry: PendingScan, smart: boolean) => {
      const sources = entry.lookupSources;
      const optedIn = smart ? consent.current : undefined;
      if (sources) setJobs((list) => [...list, { entry, sources, consent: optedIn }]);
    }, []),
    consult: (entry: PendingScan) => {
      const target = scanMedium(entry);
      if (!target || !entry.medium || entry.paidFor?.includes(target)) return;
      setSuggestions((list) =>
        list.some((item) => item.scanId === entry.scanId) ? list : [...list, entry],
      );
    },
    retry: (entries: PendingScan[]) => {
      const retryJobs = entries.map((entry) => ({ entry, sources: retrySources(entry) }));
      const sources = new Set(retryJobs.flatMap((job) => job.sources));
      if (
        !sources.size ||
        !window.confirm(
          `仅重试 ${entries.length} 条失败或中断的来源，按原查询发送对应号码到 ${[...sources].join("、")}。继续？`,
        )
      )
        return;
      setJobs((list) => [
        ...list,
        ...retryJobs.filter(({ entry }) => !list.some((j) => j.entry.scanId === entry.scanId)),
      ]);
    },
  };
}
