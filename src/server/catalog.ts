import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { catalogLimit, referenceRows } from "../shared/catalog.ts";
import { record } from "../shared/media.ts";

// A single owner-managed dictionary, independent from collection records and image cleanup.
const key = "private-catalog/v1/references.json";
type Bucket = {
  get(key: string): Promise<{ etag: string; size: number; body: ReadableStream } | null>;
  put(key: string, data: string, options: { onlyIf: Headers }): Promise<{ etag: string } | null>;
};
export const catalog = new Hono<{ Bindings: { PHOTOS: Bucket } }>();
const route = "/scan/catalog";
catalog.get(route, async (c) => {
  const object = await c.env.PHOTOS.get(key);
  if (!object) return c.json({ version: "", rows: [] });
  if (object.size > catalogLimit) return c.json({ error: "too_large" }, 413);
  const rows = referenceRows(await new Response(object.body).json());
  return c.json({ version: object.etag, rows });
});
catalog.put(
  route,
  bodyLimit({ maxSize: catalogLimit + 256, onError: (c) => c.json({ error: "too_large" }, 413) }),
  async (c) => {
    const data = /^application\/json(?:;|$)/i.test(c.req.header("content-type") ?? "")
      ? await c.req.json<unknown>().catch(() => null)
      : null;
    if (
      !record(data) ||
      Object.keys(data).length !== 2 ||
      typeof data.version !== "string" ||
      !/^(?:[a-f0-9]{32})?$/.test(data.version)
    )
      return c.json({ error: "invalid_input" }, 400);
    let rows: ReturnType<typeof referenceRows>;
    try {
      rows = referenceRows(data.rows);
    } catch {
      return c.json({ error: "invalid_input" }, 400);
    }
    const payload = JSON.stringify(rows);
    if (new TextEncoder().encode(payload).length > catalogLimit)
      return c.json({ error: "too_large" }, 413);
    const onlyIf = new Headers();
    if (data.version) onlyIf.set("If-Match", `"${data.version}"`);
    else onlyIf.set("If-None-Match", "*");
    const stored = await c.env.PHOTOS.put(key, payload, { onlyIf });
    if (!stored) return c.json({ error: "stale" }, 409);
    return c.json({ version: stored.etag, rows });
  },
);
