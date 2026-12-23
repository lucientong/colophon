import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { type SignatureFields, signatureLimits, validSignatureDate } from "../shared/signatures.ts";
import type { BookEnv } from "./books.ts";

export const signatures = new Hono<BookEnv>();
const limit = bodyLimit({
  maxSize: 64 * 1024,
  onError: (c) => c.json({ error: "invalid_input" }, 413),
});
const path = "/items/:id/signatures";

function input(body: unknown, remove: boolean, editing: boolean) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return;
  const fields = body as Record<string, unknown>;
  const revision = fields.revision;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) return;
  if (remove) return Object.keys(fields).length === 1 ? { revision } : undefined;
  // Complete replacement of one record. Never discard omitted archive fields.
  const keys = Object.keys(signatureLimits) as (keyof SignatureFields)[];
  const confirmations = ["replace_original_date", "replace_original_photo"].filter((key) =>
    Object.hasOwn(fields, key),
  );
  if (
    confirmations.some((key) => !editing || fields[key] !== true) ||
    Object.keys(fields).length !== keys.length + confirmations.length + 1
  )
    return;
  const clean: Record<string, string | null> = {};
  for (const key of keys) {
    const v = fields[key];
    if (
      v !== null &&
      (typeof v !== "string" || v.length > signatureLimits[key] || v.includes("\0"))
    )
      return;
    clean[key] = v?.trim() || null;
  }
  if (!clean.signer_name) return;
  const date = clean.signed_date;
  if (date && !validSignatureDate(date)) return;
  return {
    revision,
    values: clean as SignatureFields,
    replaceDate: fields.replace_original_date === true,
    replacePhoto: fields.replace_original_photo === true,
  };
}

type Store = BookEnv["Bindings"]["DB"];
function snapshot(db: Store, id: string) {
  return [
    db.prepare("SELECT revision, visibility FROM items WHERE id=?").bind(id),
    db
      .prepare(
        "SELECT id,signer_name,signed_date,signed_location,inscription,story_note,image_id FROM signatures WHERE item_id=? ORDER BY created_at,rowid",
      )
      .bind(id),
    db
      .prepare(
        "SELECT id,caption FROM item_images WHERE item_id=? AND image_type='signature' ORDER BY sort_order,created_at,rowid",
      )
      .bind(id),
  ];
}

async function archive(c: Context<BookEnv>, id: string, recordId?: string) {
  const db = c.env.DB;
  const read = snapshot(db, id);
  const batch: ReturnType<Store["prepare"]>[] = [];
  const write = c.req.method !== "GET" && c.req.method !== "HEAD";
  if (write) {
    const remove = c.req.method === "DELETE";
    const data =
      /^application\/json(?:;|$)/i.test(c.req.header("Content-Type") ?? "") &&
      input(await c.req.json().catch(() => null), remove, !!recordId);
    if (!data) return c.json({ error: "invalid_input" }, 400);
    const guard = "EXISTS (SELECT 1 FROM items WHERE id=? AND revision=? AND visibility='private')";
    const args = [id, data.revision] as const;
    if (!data.values) {
      if (!recordId || !remove) return c.json({ error: "invalid_input" }, 400);
      batch.push(
        db
          .prepare(`DELETE FROM signatures WHERE item_id=? AND id=? AND ${guard}`)
          .bind(id, recordId, ...args),
      );
    } else {
      const { signer_name, signed_date, signed_location, inscription, story_note, image_id } =
        data.values;
      const values = [signer_name, signed_date, signed_location, inscription, story_note, image_id];
      const allowed = `${guard} AND (? IS NULL OR EXISTS (SELECT 1 FROM item_images WHERE item_id=? AND id=? AND image_type='signature'))`;
      const check = [...args, image_id, id, image_id];
      if (recordId) {
        // The date picker and the signature-only photo list cannot represent
        // every imported value. Preserve each independently unless confirmed.
        const prior = (
          await db
            .prepare(`SELECT s.signed_date,s.image_id,
          EXISTS(SELECT 1 FROM item_images p WHERE p.id=s.image_id AND p.item_id=s.item_id AND p.image_type='signature') AS selectable
          FROM signatures s WHERE s.item_id=? AND s.id=? AND ${guard}`)
            .bind(id, recordId, ...args)
            .all()
        ).results[0] as
          | { signed_date: string | null; image_id: string | null; selectable: number }
          | undefined;
        if (!prior) return c.json({ error: "archive_conflict" }, 409);
        const keepDate =
          prior.signed_date !== null && !validSignatureDate(prior.signed_date) && !data.replaceDate;
        const keepPhoto = prior.image_id !== null && !prior.selectable && !data.replacePhoto;
        if ((keepDate && signed_date !== null) || (keepPhoto && image_id !== null))
          return c.json({ error: "archive_conflict" }, 409);
        batch.push(
          db
            .prepare(`UPDATE signatures SET signer_name=?,signed_date=?,signed_location=?,inscription=?,story_note=?,image_id=?,is_public=0
          WHERE item_id=? AND id=? AND signed_date IS ? AND image_id IS ? AND ${allowed}`)
            .bind(
              signer_name,
              keepDate ? prior.signed_date : signed_date,
              signed_location,
              inscription,
              story_note,
              keepPhoto ? prior.image_id : image_id,
              id,
              recordId,
              prior.signed_date,
              prior.image_id,
              ...check,
            ),
        );
      } else {
        batch.push(
          db
            .prepare(
              `INSERT INTO signatures(id,item_id,signer_name,signed_date,signed_location,inscription,story_note,image_id) SELECT ?,?,?,?,?,?,?,? WHERE ${allowed}`,
            )
            .bind(crypto.randomUUID(), id, ...values, ...check),
        );
      }
    }
    // changes() belongs to the immediately preceding statement within this atomic batch.
    batch.push(
      db
        .prepare(
          "UPDATE items SET revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND revision=? AND visibility='private' AND changes()=1 RETURNING id",
        )
        .bind(...args),
    );
  }
  const result = await db.batch([...batch, ...read]);
  const item = result[batch.length]?.results[0] as
    | { revision: number; visibility: string }
    | undefined;
  if (!item) return c.json({ error: "not_found" }, 404);
  if (write && item.visibility !== "private") return c.json({ error: "public_item" }, 409);
  if (write && !result[1]?.results.length) return c.json({ error: "archive_conflict" }, 409);
  return c.json({
    revision: item.revision,
    signatures: result.at(-2)?.results,
    photos: result.at(-1)?.results,
  });
}

signatures.get(path, (c) => archive(c, c.req.param("id")));
signatures.post(path, limit, (c) => archive(c, c.req.param("id")));
signatures.patch(`${path}/:record`, limit, (c) =>
  archive(c, c.req.param("id"), c.req.param("record")),
);
signatures.delete(`${path}/:record`, limit, (c) =>
  archive(c, c.req.param("id"), c.req.param("record")),
);
