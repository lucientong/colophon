import type { Context } from "hono";
import { record } from "../shared/media.ts";
import type { BookEnv } from "./books.ts";

// Legacy flags authorize only a name or an independent cover. A full replacement
// records the exact selection in a reserved, non-editable part of the archive.
// Invalidate this consent on every visibility transition, including batch edits.
const key = "$._colophon_vault_v1";
export const withoutConsent = `CASE WHEN json_type(extra_metadata,'${key}') IS NULL
  THEN extra_metadata ELSE json_remove(extra_metadata,'${key}') END`;
export const clearConsent = `extra_metadata=${withoutConsent}`;
const current = `json_extract(a.extra_metadata,'${key}.item_id')=a.id
  AND json_extract(a.extra_metadata,'${key}.revision')=a.revision
  AND json_type(a.extra_metadata,'${key}.signature_ids')='array'
  AND json_type(a.extra_metadata,'${key}.image_ids')='array'`;
// Private additions, loans/returns and shelf moves leave the public selection unchanged.
// Clear any stale consent rather than letting the next revision reactivate it.
export const consentArchive = `CASE
  WHEN json_type(a.extra_metadata,'${key}') IS NULL THEN a.extra_metadata
  WHEN a.visibility='public' AND ${current}
    THEN json_set(a.extra_metadata,'${key}.revision',a.revision+1)
  ELSE json_remove(a.extra_metadata,'${key}') END`;
export const keepCurrentConsent = `extra_metadata=${consentArchive}`;
const signers = `SELECT value FROM json_each(a.extra_metadata,'${key}.signature_ids') WHERE type='text'`;
export const fullSignature = `(${current} AND s.id IN (${signers}))`;
const independent = "NOT EXISTS (SELECT 1 FROM signatures linked WHERE linked.image_id=p.id)";
export const cover = `(p.image_type='cover' AND ${independent})`;

// Use with public_images p and items a. Reject orphan signature photos,
// shared photos with any unapproved link and incorrectly typed imports.
function validLinks(selected: string) {
  return `((p.image_type='signature'
    AND EXISTS (SELECT 1 FROM signatures linked WHERE linked.image_id=p.id AND linked.item_id=p.item_id)
    AND NOT EXISTS (SELECT 1 FROM signatures linked WHERE linked.image_id=p.id AND
      (linked.item_id<>p.item_id OR linked.id NOT IN (${selected}))))
    OR (p.image_type<>'signature' AND ${independent}))`;
}
export const vaultImage = `(p.image_type<>'cover' AND ${current}
  AND p.id IN (SELECT value FROM json_each(a.extra_metadata,'${key}.image_ids'))
  AND ${validLinks(signers)})`;

export async function getGrants(c: Context<BookEnv, "/items/:id/grants">) {
  const { results } = await c.env.DB.prepare(`SELECT a.revision,a.visibility,
    (SELECT json_group_array(p.id) FROM public_images p
      WHERE p.item_id=a.id AND (${cover} OR ${vaultImage})) image_ids,
    (SELECT json_group_array(s.id) FROM signatures s WHERE s.item_id=a.id AND s.is_public=1
      AND (${fullSignature} OR (s.signed_date IS NULL AND s.signed_location IS NULL
        AND s.inscription IS NULL AND s.story_note IS NULL AND s.image_id IS NULL))) signature_ids
    FROM items a WHERE a.id=?`)
    .bind(c.req.param("id"))
    .all();
  const row = results[0] as
    | { revision: number; visibility: string; image_ids: string; signature_ids: string }
    | undefined;
  if (!row) return c.json({ error: "not_found" }, 404);
  if (row.visibility !== "public") return c.json({ error: "private_item" }, 409);
  return c.json({
    revision: row.revision,
    image_ids: JSON.parse(row.image_ids),
    signature_ids: JSON.parse(row.signature_ids),
  });
}

function ids(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((id) => typeof id === "string" && id && id.trim() === id && !id.includes("\0")) &&
    new Set(value).size === value.length
  );
}

export async function grantInput(c: Context<BookEnv>) {
  if (!/^application\/json(?:;|$)/i.test(c.req.header("Content-Type") ?? "")) return;
  const body = await c.req.json<unknown>().catch(() => null);
  if (!record(body) || Object.keys(body).length !== 4 || body.confirm_public !== true) return;
  const { revision, image_ids, signature_ids } = body;
  if (
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    !ids(image_ids) ||
    !ids(signature_ids)
  )
    return;
  return { revision, image_ids, signature_ids };
}

type Selection = NonNullable<Awaited<ReturnType<typeof grantInput>>>;
export function grantUpdates(db: BookEnv["Bindings"]["DB"], id: string, selection: Selection) {
  const { revision, image_ids, signature_ids } = selection;
  const images = JSON.stringify(image_ids);
  const signatures = JSON.stringify(signature_ids);
  const selected = "SELECT value FROM json_each(?)";
  // Repeat the same guard before every mutation. It depends only on ownership,
  // links and revision, never on flags changed by preceding writes or triggers.
  const targets = `SELECT a.id FROM items a WHERE a.id=? AND a.visibility='public' AND a.revision=?
    AND NOT EXISTS (SELECT 1 FROM json_each(?) j WHERE NOT EXISTS
      (SELECT 1 FROM signatures s WHERE s.id=j.value AND s.item_id=a.id))
    AND NOT EXISTS (SELECT 1 FROM json_each(?) j WHERE NOT EXISTS
      (SELECT 1 FROM item_images p WHERE p.id=j.value AND p.item_id=a.id AND ${validLinks(selected)}))`;
  const args = [id, revision, signatures, images, signatures];
  const consent = JSON.stringify({ item_id: id, revision: revision + 1, signature_ids, image_ids });
  return [
    db
      .prepare(`UPDATE signatures SET is_public=id IN (${selected}) WHERE item_id IN (${targets})`)
      .bind(signatures, ...args),
    db
      .prepare(`UPDATE item_images SET is_public=id IN (${selected}) WHERE item_id IN (${targets})`)
      .bind(images, ...args),
    db
      .prepare(`UPDATE items SET extra_metadata=json_set(extra_metadata,'${key}',json(?)),
      revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id IN (${targets}) RETURNING id`)
      .bind(consent, ...args),
  ];
}
