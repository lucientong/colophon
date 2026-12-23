import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { discard, type Env, newImageKeys } from "./images.ts";
import { nextShelfRevision } from "./shelves.ts";
import { webp } from "./webp.ts";

export const shelfPhotos = new Hono<{ Bindings: Env }>();
const path = "/shelves/:id/photo";
type Photo = {
  revision: string;
  r2_key: string | null;
  thumb_r2_key: string | null;
};

async function load(env: Env, id: string) {
  const result = await env.DB.prepare(
    "SELECT updated_at AS revision, photo_r2_key AS r2_key, thumb_r2_key FROM shelf_slots WHERE id=?",
  )
    .bind(id)
    .all();
  return result.results[0] as Photo | undefined;
}

shelfPhotos.get(path, async (c) => {
  const size = c.req.query("size");
  if (size !== "thumb" && size !== "full") return c.json({ error: "invalid_input" }, 400);
  const row = await load(c.env, c.req.param("id"));
  const key = size === "full" ? row?.r2_key : row?.thumb_r2_key;
  const object = key && (await c.env.PHOTOS.get(key));
  return object
    ? c.body(object.body, 200, {
        "Content-Type": "image/webp",
        "X-Content-Type-Options": "nosniff",
      })
    : c.json({ error: "not_found" }, 404);
});

async function write(
  c: Context<{ Bindings: Env }>,
  id: string,
  revision: unknown,
  data?: { full: ArrayBuffer; thumb: ArrayBuffer },
) {
  if (
    typeof revision !== "string" ||
    !revision.trim() ||
    revision.length > 128 ||
    revision.includes("\0")
  )
    return c.json({ error: "invalid_input" }, 400);
  const old = await load(c.env, id);
  if (!old) return c.json({ error: "not_found" }, 404);
  if (old.revision !== revision) return c.json({ error: "revision_conflict" }, 409);
  if (!data && !old.r2_key && !old.thumb_r2_key) return c.json({ error: "not_found" }, 404);
  const next = data ? newImageKeys() : null;
  let reclaimCandidate = true;
  try {
    if (
      data &&
      next &&
      (!(await c.env.PHOTOS.put(next.r2_key, data.full)) ||
        !(await c.env.PHOTOS.put(next.thumb_r2_key, data.thumb)))
    )
      throw new Error("Upload failed");
    // A lost D1 reply can still mean a commit. Leave both versions for the delayed sweep.
    reclaimCandidate = false;
    const result =
      await c.env.DB.prepare(`UPDATE shelf_slots SET photo_r2_key=?, thumb_r2_key=?, updated_at=${nextShelfRevision}
      WHERE id=? AND updated_at=? RETURNING id`)
        .bind(next?.r2_key ?? null, next?.thumb_r2_key ?? null, id, revision)
        .all();
    if (!result.results.length) {
      reclaimCandidate = true;
      return c.json({ error: "revision_conflict" }, 409);
    }
    await discard(c.env, old);
    return c.body(null, 204);
  } finally {
    if (next && reclaimCandidate) await discard(c.env, next);
  }
}

const limit = (maxSize: number) =>
  bodyLimit({ maxSize, onError: (c) => c.json({ error: "invalid_input" }, 413) });

shelfPhotos.put(path, limit(5 * 1024 * 1024), async (c) => {
  const form = /^multipart\/form-data;/i.test(c.req.header("Content-Type") ?? "")
    ? await c.req.formData().catch(() => null)
    : null;
  if (!form) return c.json({ error: "invalid_input" }, 400);
  const allowed = new Set(["revision", "full", "thumb"]);
  for (const name of form.keys())
    if (!allowed.delete(name)) return c.json({ error: "invalid_input" }, 400);
  const full = await webp(form.get("full"), 4194304, 1600);
  const thumb = await webp(form.get("thumb"), 524288, 360);
  return full && thumb
    ? write(c, c.req.param("id"), form.get("revision"), { full, thumb })
    : c.json({ error: "invalid_input" }, 400);
});

shelfPhotos.delete(path, limit(1024), async (c) => {
  const body = /^application\/json(?:;|$)/i.test(c.req.header("Content-Type") ?? "")
    ? await c.req.json<{ revision: unknown }>().catch(() => null)
    : null;
  if (!body || Object.keys(body).length !== 1) return c.json({ error: "invalid_input" }, 400);
  return write(c, c.req.param("id"), body.revision);
});
