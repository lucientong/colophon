import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  type ImageType,
  imageTypes,
  type PrivateImage,
  singleImage,
} from "../shared/private-images.ts";
import type { BookEnv } from "./books.ts";
import { consentArchive } from "./grants.ts";
import { imageRole, titlePagePath } from "./image-role.ts";
import { webp } from "./webp.ts";

type Bucket = {
  put(key: string, value: ArrayBuffer): Promise<unknown>;
  get(key: string): Promise<{ body: ReadableStream } | null>;
  delete(key: string): Promise<void>;
  list(options: { prefix: string; cursor?: string; limit: number }): Promise<{
    objects: { key: string; uploaded: Date }[];
    truncated: boolean;
    cursor?: string;
  }>;
};
export type Env = BookEnv["Bindings"] & { PHOTOS: Bucket };
type Pair = { r2_key: string; thumb_r2_key: string };
type Item = { revision: number; visibility: string; media_type: string };
export const images = new Hono<{ Bindings: Env }>();
const prefix = "item-images/v1/";
const collection = "/items/:id/images";
const member = "/items/:id/images/:imageId";

function snapshot(db: Env["DB"], id: string) {
  return [
    db.prepare("SELECT revision, visibility FROM items WHERE id=?").bind(id),
    db
      .prepare(
        `SELECT p.id,${imageRole} AS image_type,p.caption,
         EXISTS (SELECT 1 FROM signatures s WHERE s.image_id=p.id) AS linked
         FROM item_images p JOIN items a ON a.id=p.item_id WHERE p.item_id=? ORDER BY p.sort_order,p.rowid`,
      )
      .bind(id),
  ];
}
function respond(c: Context, results: { results: unknown[] }[]) {
  const item = results.at(-2)?.results[0] as Item | undefined;
  return item
    ? c.json({
        revision: item.revision,
        images: results.at(-1)?.results.map((row) => {
          const { linked, ...image } = row as Omit<PrivateImage, "linked"> & { linked: number };
          return linked ? { ...image, linked: true } : image;
        }),
      })
    : c.json({ error: "not_found" }, 404);
}
images.get(collection, async (c) =>
  respond(c, await c.env.DB.batch(snapshot(c.env.DB, c.req.param("id")))),
);
images.get(member, async (c) => {
  const size = c.req.query("size");
  if (size !== "full" && size !== "thumb") return c.json({ error: "invalid_input" }, 400);
  const { id, imageId } = c.req.param();
  const result = await c.env.DB.prepare(
    "SELECT r2_key,thumb_r2_key FROM item_images WHERE item_id=? AND id=?",
  )
    .bind(id, imageId)
    .all();
  const row = result.results[0] as Pair | undefined;
  const object = row && (await c.env.PHOTOS.get(size === "full" ? row.r2_key : row.thumb_r2_key));
  return object
    ? c.body(object.body, 200, {
        "Content-Type": "image/webp",
        "X-Content-Type-Options": "nosniff",
      })
    : c.json({ error: "not_found" }, 404);
});

// Never reuse a key. Recheck both kinds of references even on a lost batch
// acknowledgement. Only this writer's immutable objects are eligible.
async function reclaim(env: Env, key: string) {
  if (
    !key.startsWith(prefix) ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\/(full|thumb)\.webp$/.test(
      key.slice(prefix.length),
    )
  )
    return false;
  const refs = await env.DB.prepare(`SELECT 1 FROM item_images WHERE r2_key=? OR thumb_r2_key=?
 UNION ALL SELECT 1 FROM shelf_slots WHERE photo_r2_key=? OR thumb_r2_key=? LIMIT 1`)
    .bind(key, key, key, key)
    .all();
  if (refs.results.length) return false;
  await env.PHOTOS.delete(key);
  return true;
}
export async function discard(
  env: Env,
  pair: { r2_key: string | null; thumb_r2_key: string | null },
) {
  // Cleanup failures do not change commit status. Retry via the paginated sweep.
  for (const key of [pair.r2_key, pair.thumb_r2_key])
    if (key) await reclaim(env, key).catch(() => false);
}
images.post("/images/cleanup", async (c) => {
  const page = await c.env.PHOTOS.list({ prefix, limit: 20, cursor: c.req.query("cursor") });
  let deleted = 0;
  for (const object of page.objects) {
    if (Date.now() - object.uploaded.getTime() > 86400000 && (await reclaim(c.env, object.key)))
      deleted++;
  }
  return c.json({ deleted, cursor: page.truncated ? page.cursor : null });
});

export function newImageKeys() {
  const base = prefix + crypto.randomUUID();
  return { r2_key: `${base}/full.webp`, thumb_r2_key: `${base}/thumb.webp` };
}

async function parseUpload(c: Context) {
  if (!/^multipart\/form-data;/i.test(c.req.header("Content-Type") ?? "")) return;
  const form = await c.req.formData().catch(() => null);
  if (!form) return;
  const allowed = new Set(["revision", "image_type", "caption", "replace_id", "full", "thumb"]);
  for (const name of form.keys()) if (!allowed.delete(name)) return;
  const raw = form.get("revision"),
    caption = form.get("caption") ?? "",
    target = form.get("replace_id");
  const type = imageTypes.find((type) => type === form.get("image_type"));
  if (
    !type ||
    typeof raw !== "string" ||
    !/^[1-9]\d*$/.test(raw) ||
    !Number.isSafeInteger(Number(raw)) ||
    typeof caption !== "string" ||
    caption.length > 500 ||
    caption.includes("\0") ||
    (target !== null && (typeof target !== "string" || !target.trim()))
  )
    return;
  const full = await webp(form.get("full"), 4194304, type === "cover" ? 1000 : 2000);
  const thumb = await webp(form.get("thumb"), 524288, 360);
  if (full && thumb)
    return { revision: Number(raw), type, caption: caption.trim() || null, target, full, thumb };
}
type Upload = NonNullable<Awaited<ReturnType<typeof parseUpload>>>;
async function write(
  c: Context<{ Bindings: Env }>,
  id: string,
  revision: number,
  target: string | null,
  upload?: Upload,
  role?: ImageType,
) {
  const { DB: db, PHOTOS: bucket } = c.env;
  const type = role ?? upload?.type;
  const [itemResult, oldResult] = await db.batch([
    db.prepare("SELECT revision,visibility,media_type FROM items WHERE id=?").bind(id),
    db
      .prepare(`SELECT p.id,p.r2_key,p.thumb_r2_key,${imageRole} AS image_type,
 EXISTS(SELECT 1 FROM signatures WHERE image_id=p.id) AS linked
 FROM item_images p JOIN items a ON a.id=p.item_id
 WHERE p.item_id=? AND (p.id=? OR ${imageRole}=?)`)
      .bind(id, target, type && singleImage(type, true) ? type : null),
  ]);
  const item = itemResult?.results[0] as Item | undefined;
  if (!item) return c.json({ error: "not_found" }, 404);
  const publicAppend = item.visibility === "public" && !!upload && target === null;
  if (item.visibility !== "private" && !publicAppend) return c.json({ error: "public_item" }, 409);
  if (item.revision !== revision) return c.json({ error: "revision_conflict" }, 409);
  const rows = oldResult?.results as (Pair & Omit<PrivateImage, "linked"> & { linked: number })[];
  const old = rows.find((row) => row.id === target);
  if (target && !old) return c.json({ error: "not_found" }, 404);
  if (!upload && old?.linked) return c.json({ error: "signature_conflict" }, 409);
  const book = item.media_type === "book";
  if (type === "title_page" && !book) return c.json({ error: "invalid_input" }, 400);
  if (
    (upload && old && old.image_type !== type) ||
    (type && singleImage(type, book) && (!old || role) && rows.some((row) => row.id !== target))
  )
    return c.json({ error: "image_conflict" }, 409);
  const stored = type === "title_page" ? "detail" : type;
  const imageId = target ?? crypto.randomUUID();
  const next = newImageKeys();
  // Scope each write to the exact visibility and revision observed before the
  // bucket writes, even if the item changes while both renditions are in flight.
  const guard = "EXISTS (SELECT 1 FROM items WHERE id=? AND revision=? AND visibility=?)";
  const args = [id, revision, item.visibility];
  let change: ReturnType<typeof db.prepare>;
  if (role) {
    change = db
      .prepare(`UPDATE item_images SET image_type=?,is_public=0
 WHERE item_id=? AND id=? AND ${guard}
 AND NOT EXISTS (SELECT 1 FROM signatures WHERE image_id=item_images.id) RETURNING id`)
      .bind(stored ?? null, id, imageId, ...args);
  } else if (!upload) {
    change = db
      .prepare(`DELETE FROM item_images WHERE item_id=? AND id=? AND ${guard}
 AND NOT EXISTS (SELECT 1 FROM signatures WHERE image_id=item_images.id) RETURNING id`)
      .bind(id, target, ...args);
  } else if (old) {
    change = db
      .prepare(`UPDATE item_images SET r2_key=?, thumb_r2_key=?, caption=?, is_public=0
 WHERE item_id=? AND id=? AND image_type=? AND ${guard} RETURNING id`)
      .bind(next.r2_key, next.thumb_r2_key, upload.caption, id, target, stored ?? null, ...args);
  } else {
    change = db
      .prepare(`INSERT INTO item_images(id,item_id,image_type,caption,r2_key,thumb_r2_key,is_public)
 SELECT ?,?,?,?,?,?,0 WHERE ${guard} RETURNING id`)
      .bind(imageId, id, stored ?? null, upload.caption, next.r2_key, next.thumb_r2_key, ...args);
  }
  let reclaimCandidate = true;
  try {
    if (upload) {
      if (
        !(await bucket.put(next.r2_key, upload.full)) ||
        !(await bucket.put(next.thumb_r2_key, upload.thumb))
      )
        throw new Error("Upload failed");
    }
    // A stale image mutation is a no-op, not a transaction failure. Require
    // the assigned role, new key or removal before advancing the revision.
    const applied = role
      ? `EXISTS (SELECT 1 FROM item_images p WHERE p.item_id=? AND p.id=? AND p.image_type=?
          AND NOT EXISTS (SELECT 1 FROM signatures WHERE image_id=p.id))`
      : upload
        ? "EXISTS (SELECT 1 FROM item_images WHERE item_id=? AND r2_key=?)"
        : "NOT EXISTS (SELECT 1 FROM item_images WHERE item_id=? AND id=?)";
    let archive = publicAppend ? consentArchive : "a.extra_metadata";
    const metadataArgs: string[] = [];
    if (type === "title_page") {
      archive = `json_set(${archive},'${titlePagePath}',?)`;
      metadataArgs.push(imageId);
    } else if (old?.image_type === "title_page") {
      archive = `json_remove(${archive},'${titlePagePath}')`;
    }
    // If the batch times out it can still commit after our next read. Keep
    // both versions until the delayed sweep can verify references.
    reclaimCandidate = false;
    const result = await db.batch([
      change,
      db
        .prepare(`UPDATE items AS a SET extra_metadata=${archive}, revision=revision+1, updated_at=CURRENT_TIMESTAMP
 WHERE id=? AND revision=? AND visibility=? AND ${applied} RETURNING id`)
        .bind(
          ...metadataArgs,
          ...args,
          id,
          upload ? next.r2_key : imageId,
          ...(role ? [stored ?? null] : []),
        ),
      ...snapshot(db, id),
    ]);
    if (!result[0]?.results.length || !result[1]?.results.length) {
      reclaimCandidate = true;
      return c.json({ error: "revision_conflict" }, 409);
    }
    if (old && !role) await discard(c.env, old);
    return respond(c, result);
  } finally {
    if (upload && reclaimCandidate) await discard(c.env, next);
  }
}
const limit = (maxSize: number) =>
  bodyLimit({ maxSize, onError: (c) => c.json({ error: "invalid_input" }, 413) });
images.post(collection, limit(5 * 1024 * 1024), async (c) => {
  const data = await parseUpload(c);
  return data
    ? write(c, c.req.param("id"), data.revision, data.target, data)
    : c.json({ error: "invalid_input" }, 400);
});
images.on(["PATCH", "DELETE"], member, limit(1024), async (c) => {
  const patch = c.req.method === "PATCH";
  const body = /^application\/json(?:;|$)/i.test(c.req.header("Content-Type") ?? "")
    ? await c.req.json<{ revision: number; image_type?: ImageType }>().catch(() => null)
    : null;
  if (
    !body ||
    Object.keys(body).length !== (patch ? 2 : 1) ||
    (patch && (!body.image_type || !imageTypes.includes(body.image_type))) ||
    !Number.isSafeInteger(body.revision) ||
    body.revision < 1
  )
    return c.json({ error: "invalid_input" }, 400);
  return write(
    c,
    c.req.param("id"),
    body.revision,
    c.req.param("imageId"),
    undefined,
    patch ? body.image_type : undefined,
  );
});
