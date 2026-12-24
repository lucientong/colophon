import { bookTextLimits, parseIdentifier } from "../shared/books.ts";

export function isbn13(value: unknown) {
  if (typeof value !== "string" || value.length > bookTextLimits.identifier_value) return;
  const { type, normalized } = parseIdentifier(value);
  if (type === "ISBN10" || type === "ISBN13") return normalized;
}

// A record may carry a 978 ISBN. Match its digits independently of the selected medium.
export function vinylCode(value: unknown) {
  if (typeof value !== "string" || !/^\d{12,13}$/.test(value) || /^0+$/.test(value)) return;
  const parsed = parseIdentifier(value.padStart(13, "0"));
  return parsed.type ? parsed.normalized : undefined;
}

export function plain(value: unknown, limit: number) {
  if (
    typeof value !== "string" ||
    value.length > limit ||
    /[<>]|:\/\//.test(value) ||
    value.includes("\0")
  )
    return null;
  return value.trim() || null;
}

export class Throttled extends Error {}

export function failureStatus(error: unknown) {
  if (error instanceof Throttled) return "limited";
  if (error instanceof Error && error.name === "TimeoutError") return "timeout";
  return "unavailable";
}

export async function fetchCatalog(
  url: string,
  headers: Record<string, string>,
  { limit = 1024 * 1024, timeout = 5000 } = {},
): Promise<unknown> {
  const signal = AbortSignal.timeout(timeout);
  try {
    const response = await fetch(url, { headers, redirect: "error", signal });
    if (response.status !== 200 || response.redirected || !response.body) {
      await response.body?.cancel();
      if (response.status === 429) throw new Throttled();
      throw new Error("unavailable");
    }
    // Count actual decoded bytes even if Content-Length was missing or compressed.
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let raw = "",
      size = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) throw new Error("response too large");
        raw += decoder.decode(value, { stream: true });
      }
      return JSON.parse(raw + decoder.decode());
    } finally {
      await reader.cancel();
    }
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    throw error;
  }
}
