import { useCallback, useEffect, useState } from "react";
import type { LookupCandidate } from "../shared/lookup.ts";
import type { Media } from "../shared/media.ts";
import type { PendingScan } from "./barcodes.ts";
import type { Session } from "./books.ts";
import { lookupNote, type Mode, requestLookup } from "./lookup.tsx";

export type { Mode };
export function medium(mode: Mode) {
  if (mode === "records") return "vinyl";
  if (mode === "books") return "book";
  return mode === "product" ? "other" : mode;
}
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

// Only newly scanned codes enter this short-lived list. Closing the scanner cancels permission.
export function useScanLookup(
  session: Session,
  onExpire: () => void,
  setQueue: React.Dispatch<React.SetStateAction<PendingScan[]>>,
) {
  const [mode, setMode] = useState<Mode | "">("");
  const [jobs, setJobs] = useState<PendingScan[]>([]);
  const [next, setNext] = useState(0);
  const first = jobs[0];
  useEffect(() => {
    if (!mode || !first || session.signal.aborted) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(
      async () => {
        let failed = false;
        let patch: Partial<PendingScan>;
        try {
          const result = await requestLookup(mode, first.key, session, signal, onExpire);
          const note = lookupNote(result);
          if (result.candidate)
            patch = {
              draft: suggestion(first.medium ?? medium(mode), result.candidate),
              source: result.source,
              note,
            };
          else if ("choices" in result)
            patch = { choices: result.choices, source: result.source, note };
          else {
            const partial = result.attempts?.some((a) => a.status !== "missing");
            failed = Boolean(partial && result.attempts?.every((a) => a.status !== "missing"));
            patch = {
              note: [
                note,
                failed
                  ? "已暂停自动查询，可稍后重试。"
                  : partial
                    ? "部分来源未完成，可重试或手填。"
                    : "未查到同码版本，可手填或载入清单。",
              ]
                .filter(Boolean)
                .join("。"),
            };
          }
        } catch {
          failed = true;
          patch = { note: "查询服务暂不可用，已暂停自动查询。可稍后重新查询。" };
        }
        if (signal.aborted || session.signal.aborted) return;
        setQueue((items) =>
          items.map((item) =>
            item.scanId === first.scanId && !item.draft ? { ...item, ...patch } : item,
          ),
        );
        setNext(Date.now() + (mode === "product" ? 1550 : 1100));
        if (failed) {
          setJobs([]);
          setMode("");
        } else setJobs((prev) => prev.filter((job) => job !== first));
      },
      Math.max(0, next - Date.now()),
    );
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [mode, first, session, onExpire, setQueue, next]);
  return {
    mode,
    jobs,
    change: (value: Mode | "") => {
      setJobs([]);
      setMode(value);
    },
    remove: (id: string) => setJobs((list) => list.filter((j) => j.scanId !== id)),
    enqueue: useCallback((entry: PendingScan) => setJobs((list) => [...list, entry]), []),
  };
}
