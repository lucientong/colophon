import { type BookStatus, isFormer, type Lifecycle, lifecycleLimits } from "../shared/books.ts";
import { record } from "../shared/media.ts";
import { validSignatureDate as validDate } from "../shared/signatures.ts";

// D1's original three-state column is retained. A reserved, owner-only object
// refines an acquired item's state. Neither imports nor media edits may set it.
export const lifecycleKey = "_colophon_lifecycle_v1";
export const activeItem = `COALESCE(json_extract(i.extra_metadata,'$.${lifecycleKey}.status'),'') NOT IN ('sold','gifted')`;

export function lifecycleFor(status: BookStatus, raw: unknown): Lifecycle | undefined {
  if (!record(raw)) return;
  const details: Lifecycle = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === "amount_minor" && status === "sold") {
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return;
      details.amount_minor = value;
    } else if (
      (key === "lent_date" && status === "lent") ||
      (key === "disposed_date" && isFormer(status))
    ) {
      if (typeof value !== "string" || !validDate(value)) return;
      details[key] = value;
    } else if (
      (key === "borrower" && status === "lent") ||
      ((key === "recipient" || key === "memo") && status === "gifted")
    ) {
      if (typeof value !== "string" || value.includes("\0") || value.length > lifecycleLimits[key])
        return;
      if (value.trim()) details[key] = value.trim();
    } else return;
  }
  return details;
}

export function readState(archive: Record<string, unknown>) {
  const entry = archive[lifecycleKey];
  if (!record(entry)) return;
  const { status, ...details } = entry;
  if (status !== "lent" && status !== "sold" && status !== "gifted") return;
  return { status: status as BookStatus, lifecycle: lifecycleFor(status, details) ?? {} };
}

export function storedState(status: BookStatus, details?: Lifecycle) {
  return status === "lent" || isFormer(status) ? { status, ...details } : undefined;
}
