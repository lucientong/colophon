import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { barcode } from "../shared/barcode.ts";
import { bookTextLimits } from "../shared/books.ts";
import type { LookupAttempt, LookupCandidate, LookupResult } from "../shared/lookup.ts";
import { record } from "../shared/media.ts";
import { failureStatus, fetchCatalog, plain } from "./lookup-source.ts";

const source = "UPCitemdb";
function result(status: LookupAttempt["status"], items: LookupCandidate[] = []): LookupResult {
  const attempts: LookupAttempt[] = [{ source, status }];
  if (items.length > 1) return { source, attempts, candidate: null, choices: items };
  if (items[0]) return { source, attempts, candidate: items[0] };
  return { attempts, candidate: null };
}
export async function lookupProduct(code: string): Promise<LookupResult> {
  try {
    const data = await fetchCatalog(
      `https://api.upcitemdb.com/prod/trial/lookup?upc=${code}`,
      {
        Accept: "application/json",
        "User-Agent": "Colophon/0.1 ( https://colophon.dkbirdo.com )",
      },
      { timeout: 3500 },
    );
    if (
      !record(data) ||
      data.code !== "OK" ||
      !Array.isArray(data.items) ||
      data.total !== data.items.length ||
      data.items.length > 10
    )
      return result("unavailable");
    const titles = new Set<string>();
    for (const item of data.items) {
      if (!record(item) || item.ean !== code) continue;
      const title = plain(item.title, bookTextLimits.title);
      if (title) titles.add(title);
    }
    // The barcode doesn't identify a variant, designer or format. Never infer them from listings.
    const items = [...titles].map(
      (title) =>
        ({ title, source, creator: null, publisher_or_label: null, release_year: null }) as const,
    );
    return result(items.length ? "matched" : "missing", items);
  } catch (e) {
    return result(failureStatus(e));
  }
}
export const products = new Hono();
let nextRequest = 0;
products.post(
  "/scan/product",
  bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: "invalid_input" }, 413) }),
  async (c) => {
    const data = /^application\/json(?:;|$)/i.test(c.req.header("content-type") ?? "")
      ? await c.req.json<unknown>().catch(() => null)
      : null;
    if (
      !record(data) ||
      Object.keys(data).length !== 1 ||
      typeof data.code !== "string" ||
      !/^\d{13}$/.test(data.code) ||
      barcode(data.code)?.key !== data.code
    )
      return c.json({ error: "invalid_input" }, 400);
    if (Date.now() < nextRequest) return c.json(result("limited"));
    nextRequest = Date.now() + 1500;
    return c.json(await lookupProduct(data.code));
  },
);
