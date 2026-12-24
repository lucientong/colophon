import type { Context } from "hono";
import { bookTextLimits } from "../shared/books.ts";
import { record, validTags } from "../shared/media.ts";
import type { BookEnv } from "./books.ts";
import { clearConsent } from "./grants.ts";
import { activeItem } from "./lifecycle.ts";

type Store = BookEnv["Bindings"]["DB"];
export function replaceTags(
  db: Store,
  tags: string[],
  targets: string,
  params: (string | number)[],
) {
  const names = JSON.stringify(tags);
  return [
    db.prepare(`DELETE FROM item_tags WHERE item_id IN (${targets})`).bind(...params),
    db
      .prepare(`INSERT INTO tags(id,name) SELECT lower(hex(randomblob(16))),value FROM json_each(?)
 WHERE EXISTS (${targets}) ON CONFLICT(name) DO NOTHING`)
      .bind(names, ...params),
    db
      .prepare(`INSERT INTO item_tags(item_id,tag_id) SELECT selected.id,t.id FROM (${targets}) selected CROSS JOIN tags t
 WHERE t.name IN (SELECT value FROM json_each(?))`)
      .bind(...params, names),
  ];
}

// Replace every old grant before making an item visible. Both queries must
// use targets independent of is_public, including on conflicts.
export function replaceGrants(
  db: Store,
  targets: string,
  params: (string | number)[],
  publishSigner = false,
  coverId?: string,
) {
  return [
    db
      .prepare(`UPDATE signatures SET is_public=? WHERE item_id IN (${targets})`)
      .bind(Number(publishSigner), ...params),
    db
      .prepare(`UPDATE item_images SET is_public=CASE WHEN id=? THEN 1 ELSE 0 END
      WHERE item_id IN (${targets})`)
      .bind(coverId ?? null, ...params),
  ];
}

export async function editBatch(c: Context<BookEnv>) {
  const invalid = () => c.json({ error: "invalid_input" }, 400);
  if (!/^application\/json(?:;|$)/i.test(c.req.header("Content-Type") ?? "")) return invalid();
  const body = await c.req.json<unknown>().catch(() => null);
  if (!record(body)) return invalid();
  const { items, shelf_location, tags, visibility } = body;
  if (!Array.isArray(items) || !items.length || items.length > 100) return invalid();
  const keys = Object.keys(body);
  if (visibility === "public") {
    if (keys.length !== 3 || body.confirm_public !== true) return invalid();
  } else if (visibility === "private") {
    if (keys.length !== 2) return invalid();
  } else if (
    visibility !== undefined ||
    keys.some((key) => !["items", "shelf_location", "tags"].includes(key)) ||
    (tags === undefined && shelf_location === undefined)
  )
    return invalid();
  const ids = new Set<string>();
  for (const item of items) {
    if (
      !record(item) ||
      Object.keys(item).length !== 2 ||
      typeof item.id !== "string" ||
      !item.id.trim() ||
      item.id.includes("\0") ||
      ids.has(item.id) ||
      typeof item.revision !== "number" ||
      !Number.isSafeInteger(item.revision) ||
      item.revision < 1
    )
      return invalid();
    ids.add(item.id);
  }
  if (tags !== undefined && !validTags(tags)) return invalid();
  if (
    shelf_location != null &&
    (typeof shelf_location !== "string" ||
      shelf_location.length > bookTextLimits.shelf_location ||
      shelf_location.includes("\0"))
  )
    return invalid();
  const db = c.env.DB;
  const json = JSON.stringify(items);
  // Within the transaction every mutation requires the complete set to be editable.
  // Advance revisions last, using a non-correlated target set.
  const expected = visibility === "private" ? "public" : "private";
  const conflicts = `SELECT j.value->>'$.id' AS id FROM json_each(?) j
 LEFT JOIN items i ON i.id=j.value->>'$.id' AND i.revision=j.value->>'$.revision' AND i.visibility=?
 ${visibility === "public" ? `AND ${activeItem}` : ""}
 WHERE i.id IS NULL`;
  const targets = `SELECT value->>'$.id' AS id FROM json_each(?) WHERE NOT EXISTS (${conflicts})`;
  const params = [json, json, expected];
  const batch = [db.prepare(conflicts).bind(json, expected)];
  if (visibility === "public") batch.push(...replaceGrants(db, targets, params));
  if (tags) batch.push(...replaceTags(db, tags, targets, params));
  const field = visibility ? "visibility" : shelf_location !== undefined ? "shelf_location" : null;
  const value = visibility ?? (shelf_location?.trim() || null);
  batch.push(
    db
      .prepare(
        `UPDATE items SET ${visibility ? `${clearConsent},` : ""}${field ? `${field}=?,` : ""}revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id IN (${targets})`,
      )
      .bind(...(field ? [value] : []), ...params),
  );
  const result = await db.batch(batch);
  const stale = result[0]?.results;
  return stale?.length
    ? c.json({ error: "revision_conflict", conflicts: stale }, 409)
    : c.body(null, 204);
}
