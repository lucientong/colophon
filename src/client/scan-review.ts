import type { LookupResult, LookupSource } from "../shared/lookup.ts";
import type { PendingScan } from "./barcodes.ts";
import { lookupRows, reviewLookup } from "./review-lookup.ts";

export function possibleRecording(key: string) {
  return /^97878[89]/.test(key);
}

export function failedSources(result?: LookupResult) {
  return (
    result?.attempts
      ?.filter(
        ({ status }) => status === "limited" || status === "timeout" || status === "unavailable",
      )
      .map((a) => a.source) ?? []
  );
}

// Replace a source's whole response, not individual fields from different releases.
export function mergeRetry(previous: LookupResult | undefined, next: LookupResult): LookupResult {
  if (!previous?.attempts || !next.attempts) return next;
  const replaced = new Set(next.attempts.map((a) => a.source));
  const attempts = [...previous.attempts.filter((a) => !replaced.has(a.source)), ...next.attempts];
  const keep = lookupRows(previous).filter((row) => !replaced.has(row.source));
  const incoming = lookupRows(next);
  const choices = [...keep, ...incoming];
  const [one] = choices;
  if (!one) return { attempts, candidate: null };
  // One candidate in choices can be a truncated/ambiguous lookup.
  if (choices.length > 1 || one.weak || (keep.length ? "choices" in previous : "choices" in next))
    return { attempts, candidate: null, source: one.source, choices };
  return { attempts, candidate: one, source: one.source };
}

export function batchReady(entry: PendingScan) {
  if (
    !entry.medium ||
    !entry.lookup ||
    !entry.draft?.title ||
    entry.writeWarning ||
    possibleRecording(entry.key) ||
    failedSources(entry.lookup).length
  )
    return false;
  return reviewLookup(entry.medium, entry.lookup).batchSafe;
}

export function failedResult(sources: readonly LookupSource[]): LookupResult {
  return {
    candidate: null,
    attempts: sources.map((source) => ({ source, status: "unavailable" })),
  };
}
