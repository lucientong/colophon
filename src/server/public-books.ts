import { type Context, Hono } from "hono";
import type { BookEnv } from "./books.ts";

// Keep all visitor projections separate from the owner's searchable metadata.
const fields = `i.id, i.title, i.original_title, i.creator, i.publisher_or_label,
  i.region, i.language, i.release_year, i.edition_note, i.has_signed`;
const source = "FROM public_items i WHERE i.media_type='book'";

export const publicBooks = new Hono<BookEnv>();

function summary(value: unknown) {
  const row = value as { has_signed: number };
  return { ...row, has_signed: row.has_signed === 1 };
}

async function list(c: Context<BookEnv>) {
  if (!c.env?.DB) return c.json({ error: "unavailable" }, 503);
  const rows = await c.env.DB.prepare(`SELECT ${fields} ${source} ORDER BY i.title, i.id`).all();
  return c.json({ items: rows.results.map(summary) });
}

publicBooks.get("/items", list);
publicBooks.get("/index", list);
publicBooks.get("/items/:id", async (c) => {
  if (!c.env?.DB) return c.json({ error: "unavailable" }, 503);
  // Fetch the badge and names from a single snapshot, even during withdrawal.
  const { results } = await c.env.DB.prepare(`SELECT ${fields},
    (SELECT json_group_array(s.signer_name) FROM public_signatures s
      WHERE s.item_id=i.id) AS signer_names
    ${source} AND i.id=?`)
    .bind(c.req.param("id"))
    .all();
  if (!results.length) return c.json({ error: "not_found" }, 404);
  const { signer_names, ...row } = results[0] as { signer_names: string; has_signed: number };
  const names: string[] = JSON.parse(signer_names);
  const signatures = names.map((signer_name) => ({ signer_name }));
  return c.json({ item: { ...summary(row), signatures } });
});
