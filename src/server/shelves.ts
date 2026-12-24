import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { record } from "../shared/media.ts";
import type { Shelf } from "../shared/shelves.ts";
import type { BookEnv } from "./books.ts";
import { keepCurrentConsent } from "./grants.ts";
import { activeItem } from "./lifecycle.ts";

export const shelves = new Hono<BookEnv>();
const limit = bodyLimit({
  maxSize: 64 * 1024,
  onError: (c) => c.json({ error: "invalid_input" }, 413),
});

const now = "strftime('%Y-%m-%d %H:%M:%f','now')";
// The same token protects both the metadata and the private photo, even when
// several writes share a millisecond or a legacy timestamp has only seconds.
export const nextShelfRevision = `max(${now},strftime('%Y-%m-%d %H:%M:%f',updated_at,'+0.001 seconds'))`;
const hasPhoto = "(photo_r2_key IS NOT NULL OR thumb_r2_key IS NOT NULL)";
const fields = `id,code,name,room,notes,updated_at AS revision,${hasPhoto} AS has_photo`;

function shelf(row: unknown): Shelf {
  const value = row as Shelf;
  return { ...value, has_photo: !!value.has_photo };
}

async function input(c: Context<BookEnv>) {
  if (!/^application\/json(?:;|$)/i.test(c.req.header("Content-Type") ?? "")) return;
  const body = await c.req.json<unknown>().catch(() => null);
  return record(body) ? body : undefined;
}

function valid(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !value.includes("\0");
}

function details(body: Record<string, unknown> | undefined, edit = false) {
  if (!body) return;
  const { code, name, room, notes } = body;
  const allowed = ["code", "name", "room", "notes"];
  if (edit) allowed.push("revision");
  if (
    Object.keys(body).some((key) => !allowed.includes(key)) ||
    !valid(code) ||
    code.length > 40 ||
    !valid(name) ||
    name.length > 100 ||
    (room != null && (typeof room !== "string" || room.includes("\0") || room.length > 100)) ||
    (notes != null && (typeof notes !== "string" || notes.includes("\0") || notes.length > 1000))
  )
    return;
  return [code.trim(), name.trim(), room?.trim() || null, notes?.trim() || null] as const;
}

shelves.get("/shelves", async (c) => {
  const rows = await c.env.DB.prepare(`SELECT ${fields} FROM shelf_slots ORDER BY code`).all();
  return c.json({ shelves: rows.results.map(shelf) });
});

shelves.post("/shelves", limit, async (c) => {
  const values = details(await input(c));
  if (!values) return c.json({ error: "invalid_input" }, 400);
  const { results } =
    await c.env.DB.prepare(`INSERT INTO shelf_slots(id,code,name,room,notes,updated_at)
    VALUES(?,?,?,?,?,${now}) ON CONFLICT(code) DO NOTHING RETURNING ${fields}`)
      .bind(crypto.randomUUID(), ...values)
      .all();
  if (!results.length) return c.json({ error: "code_conflict" }, 409);
  return c.json({ shelf: shelf(results[0]) }, 201);
});

shelves.patch("/shelves/:id", limit, async (c) => {
  const body = await input(c);
  const values = details(body, true);
  if (!values || !valid(body?.revision)) return c.json({ error: "invalid_input" }, 400);
  const db = c.env.DB;
  const id = c.req.param("id");
  const [code, name, room, notes] = values;
  const [before, changed] = await db.batch([
    db.prepare("SELECT updated_at FROM shelf_slots WHERE id=?").bind(id),
    db
      .prepare(`UPDATE shelf_slots SET code=?,name=?,
      room=CASE WHEN ? THEN ? ELSE room END, notes=CASE WHEN ? THEN ? ELSE notes END,
      updated_at=${nextShelfRevision}
      WHERE id=? AND updated_at=? AND NOT EXISTS (
        SELECT 1 FROM shelf_slots WHERE code=? AND id<>?
      ) RETURNING ${fields}`)
      .bind(
        code,
        name,
        Number("room" in body),
        room,
        Number("notes" in body),
        notes,
        id,
        body.revision,
        code,
        id,
      ),
  ]);
  const row = before?.results[0] as { updated_at: string } | undefined;
  if (!row) return c.json({ error: "not_found" }, 404);
  if (row.updated_at !== body.revision) return c.json({ error: "revision_conflict" }, 409);
  if (!changed?.results.length) return c.json({ error: "code_conflict" }, 409);
  return c.json({ shelf: shelf(changed.results[0]) });
});

shelves.delete("/shelves/:id", limit, async (c) => {
  const body = await input(c);
  if (!valid(body?.revision) || Object.keys(body).length !== 1)
    return c.json({ error: "invalid_input" }, 400);
  const db = c.env.DB;
  const id = c.req.param("id");
  // Guard both mutations identically. ON DELETE SET NULL alone would leave
  // stale item editors with a valid revision.
  const guard = `id=? AND updated_at=? AND NOT ${hasPhoto}`;
  const [before, , removed] = await db.batch([
    db.prepare(`SELECT ${hasPhoto} AS has_photo FROM shelf_slots WHERE id=?`).bind(id),
    db
      .prepare(`UPDATE items AS a SET ${keepCurrentConsent},shelf_slot_id=NULL,revision=revision+1,updated_at=CURRENT_TIMESTAMP
      WHERE shelf_slot_id IN (SELECT id FROM shelf_slots WHERE ${guard})`)
      .bind(id, body.revision),
    db.prepare(`DELETE FROM shelf_slots WHERE ${guard} RETURNING id`).bind(id, body.revision),
  ]);
  if (removed?.results.length) return c.body(null, 204);
  const row = before?.results[0] as { has_photo: number } | undefined;
  if (!row) return c.json({ error: "not_found" }, 404);
  return c.json({ error: row.has_photo ? "photo_conflict" : "revision_conflict" }, 409);
});

shelves.post("/shelves/assign", limit, async (c) => {
  const body = await input(c);
  const invalid = () => c.json({ error: "invalid_input" }, 400);
  if (!body || Object.keys(body).length !== 2) return invalid();
  const { items, slot_id } = body;
  if (
    (slot_id !== null && !valid(slot_id)) ||
    !Array.isArray(items) ||
    !items.length ||
    items.length > 100
  )
    return invalid();
  const ids = new Set<string>();
  for (const item of items) {
    if (
      !record(item) ||
      Object.keys(item).length !== 2 ||
      !valid(item.id) ||
      ids.has(item.id) ||
      typeof item.revision !== "number" ||
      !Number.isSafeInteger(item.revision) ||
      item.revision < 1
    )
      return invalid();
    ids.add(item.id);
  }
  // Resolve the complete target set before advancing any item revision.
  const { results } = await c.env.DB.prepare(`WITH requested AS (
    SELECT value->>'$.id' AS id,value->>'$.revision' AS revision FROM json_each(?)
  )
  UPDATE items AS a SET ${keepCurrentConsent},shelf_slot_id=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP
  WHERE id IN (SELECT id FROM requested)
    AND (? IS NULL OR EXISTS(SELECT 1 FROM shelf_slots WHERE id=?))
    AND (SELECT count(*) FROM requested JOIN items i USING(id,revision) WHERE ${activeItem})=?
  RETURNING id`)
    .bind(JSON.stringify(items), slot_id, slot_id, slot_id, items.length)
    .all();
  if (!results.length) return c.json({ error: "revision_conflict" }, 409);
  return c.body(null, 204);
});
