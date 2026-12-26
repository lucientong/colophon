import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { record } from "../shared/media.ts";
import { batchBytes, batchUuid, emptyDefaults, parseScanBatch } from "../shared/scan-batches.ts";
import type { BookEnv } from "./books.ts";

export const scanBatches = new Hono<BookEnv>();
const route = "/scan/batch";
// The application has a single owner. Keep one bounded working set with a
// changing revision, including a tombstone when cleared (no stale resurrection).
const id = "private:scan-batch:v1";

scanBatches.get(route, async (c) => {
  const { results } = await c.env.DB.prepare(`SELECT batch_id, parsed_payload,
    (SELECT json_group_array(json_extract(e.value,'$.scanId'))
     FROM json_each(d.parsed_payload,'$.entries') e
     JOIN items i ON i.source_ref='scan:' || json_extract(e.value,'$.scanId')) AS completed
    FROM ingestion_drafts d WHERE d.id=? AND status='pending'`)
    .bind(id)
    .all();
  const data = results[0] as
    | { batch_id: string; parsed_payload: string; completed: string }
    | undefined;
  if (!data) return c.json({ version: "", batch: { defaults: emptyDefaults, entries: [] } });
  const batch = parseScanBatch(JSON.parse(data.parsed_payload));
  if (!batch) throw new Error("Invalid stored scan batch");
  // The item write can succeed just before a phone goes offline.
  const saved = new Set<string>(JSON.parse(data.completed));
  batch.entries = batch.entries.filter((e) => !saved.has(e.scanId));
  return c.json({ version: data.batch_id, batch });
});

scanBatches.put(
  route,
  bodyLimit({ maxSize: batchBytes, onError: (c) => c.json({ error: "too_large" }, 413) }),
  async (c) => {
    const body = /^application\/json(?:;|$)/i.test(c.req.header("Content-Type") ?? "")
      ? await c.req.json<unknown>().catch(() => null)
      : null;
    if (
      !record(body) ||
      Object.keys(body).length !== 2 ||
      typeof body.version !== "string" ||
      (body.version !== "" && !batchUuid.test(body.version))
    )
      return c.json({ error: "invalid_input" }, 400);
    const batch = parseScanBatch(body.batch);
    if (!batch) return c.json({ error: "invalid_input" }, 400);
    if (!batch.entries.length) batch.defaults = emptyDefaults;
    const version = crypto.randomUUID();
    const payload = JSON.stringify(batch);
    const write = body.version
      ? c.env.DB.prepare(
          "UPDATE ingestion_drafts SET batch_id=?,parsed_payload=?,created_at=CURRENT_TIMESTAMP WHERE id=? AND batch_id=? AND status='pending' RETURNING id",
        ).bind(version, payload, id, body.version)
      : c.env.DB.prepare(
          "INSERT INTO ingestion_drafts(id,batch_id,source_type,parsed_payload) VALUES(?,?,'barcode',?) ON CONFLICT(id) DO NOTHING RETURNING id",
        ).bind(id, version, payload);
    const { results } = await write.all();
    return results.length ? c.json({ version }) : c.json({ error: "stale" }, 409);
  },
);
