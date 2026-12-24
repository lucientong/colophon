import { useCallback, useEffect, useState } from "react";
import type { LookupCandidate } from "../shared/lookup.ts";
import type { PendingScan } from "./barcodes.ts";
import type { Session } from "./books.ts";
import { requestLookup } from "./lookup.tsx";

export const providers = { book: "Open Library", vinyl: "MusicBrainz" };
export type Mode = keyof typeof providers;
export function suggestion(media: Mode, candidate: LookupCandidate) {
  return {
    media_type: media,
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
          if (result.candidate)
            patch = { draft: suggestion(mode, result.candidate), source: providers[mode] };
          else if ("choices" in result)
            patch = { choices: result.choices, source: providers[mode] };
          else patch = { note: "未查到同码版本，可手填或载入清单。" };
        } catch {
          failed = true;
          patch = { note: "查询服务暂不可用，已暂停自动查询。可在登记时重试。" };
        }
        if (signal.aborted || session.signal.aborted) return;
        setQueue((items) =>
          items.map((item) =>
            item.scanId === first.scanId && !item.draft ? { ...item, ...patch } : item,
          ),
        );
        setNext(Date.now() + 1100);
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
