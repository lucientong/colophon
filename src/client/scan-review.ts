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

export function interrupted(entry: PendingScan) {
  if (!entry.lookupMode) return [];
  return (
    entry.lookupSources?.filter(
      (source) => !entry.lookup?.attempts?.some((a) => a.source === source),
    ) ?? []
  );
}

// A retry must never authorize a new external source or a second paid lookup.
export function retrySources(entry: PendingScan) {
  const failed = [...failedSources(entry.lookup), ...interrupted(entry)];
  return (
    entry.lookupSources?.filter((source) => source !== "Gemini" && failed.includes(source)) ?? []
  );
}

// Replace a source's whole response, not individual fields from different releases.
export function mergeRetry(previous: LookupResult | undefined, next: LookupResult): LookupResult {
  if (!previous?.attempts || !next.attempts) return next;
  const replaced = new Set(next.attempts.map((a) => a.source));
  const attempts = [...previous.attempts.filter((a) => !replaced.has(a.source)), ...next.attempts];
  const guidance = replaced.has("Gemini") ? next.guidance : previous.guidance;
  const keep = lookupRows(previous).filter((row) => !replaced.has(row.source));
  const incoming = lookupRows(next);
  const choices = [...keep, ...incoming];
  const [one] = choices;
  if (!one) return { attempts, candidate: null, guidance };
  // One candidate in choices can be a truncated/ambiguous lookup.
  if (choices.length > 1 || one.weak || (keep.length ? "choices" in previous : "choices" in next))
    return { attempts, candidate: null, source: one.source, choices, guidance };
  return { attempts, candidate: one, source: one.source, guidance };
}

export function batchReady(entry: PendingScan) {
  if (
    !entry.medium ||
    !entry.lookup ||
    !entry.draft?.title ||
    entry.writeWarning ||
    possibleRecording(entry.key) ||
    interrupted(entry).length
  )
    return false;
  return reviewLookup(entry.medium, entry.lookup).batchSafe;
}

export function failedResult(sources: readonly LookupSource[], error?: unknown): LookupResult {
  return {
    candidate: null,
    attempts: sources.map((source) => ({
      source,
      status: error instanceof Error && error.name === "TimeoutError" ? "timeout" : "unavailable",
    })),
  };
}
