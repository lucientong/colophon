import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { type Book, bookStatuses, bookTextLimits, parseIdentifier } from "../shared/books.ts";

type Value = string | number | null;
type Result = { results: unknown[] };
type Statement = {
  bind(...values: Value[]): Statement;
  all(): Promise<Result>;
};
type Store = {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<Result[]>;
};
type Env = { Bindings: { DB: Store } };

export const books = new Hono<Env>();
const limit = bodyLimit({
  maxSize: 64 * 1024,
  onError: (c) => c.json({ error: "invalid_input" }, 413),
});

async function input(c: Context<Env>) {
  if (!/^application\/json(?:;|$)/i.test(c.req.header("Content-Type") ?? "")) return;
  const body = await c.req.json<unknown>().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return;
  const values: Record<string, Value> = {};
  let revision: number | undefined;
  let signer: string | null | undefined;
  const method = c.req.method;

  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    if (key === "revision" && method !== "POST") {
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) return;
      revision = value;
    } else if (method === "DELETE") return;
    else if (key === "status") {
      if (typeof value !== "string" || !bookStatuses.some((status) => status === value)) return;
      values.status = value;
    } else if (key === "release_year") {
      if (
        value !== null &&
        (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 9999)
      )
        return;
      values.release_year = value;
    } else if (Object.hasOwn(bookTextLimits, key)) {
      if (
        value !== null &&
        (typeof value !== "string" ||
          value.includes("\0") ||
          value.length > bookTextLimits[key as keyof typeof bookTextLimits])
      )
        return;
      const text = value?.trim() || null;
      if (key === "title" && !text) return;
      if (key === "signer_name") signer = text;
      else values[key] = text;
      if (key === "identifier_value") {
        const code = text ? parseIdentifier(text) : null;
        values.identifier_norm = code?.normalized ?? null;
        values.identifier_type = code?.type ?? null;
      }
    } else return;
  }

  if (method === "POST" && !values.title) return;
  if (method !== "POST" && !revision) return;
  if (method === "PATCH" && signer === undefined && !Object.keys(values).length) return;
  return { values, revision, signer };
}

// The quick editor owns only its single, private M1 signature. Never rewrite a
// richer archive, an imported record, or a set of signatures in this form.
const editable = `NOT EXISTS (
  SELECT 1 FROM signatures s WHERE s.item_id = i.id AND (
    s.id <> 'manual:' || i.id OR s.is_public = 1 OR s.image_id IS NOT NULL OR
    s.signed_date IS NOT NULL OR s.signed_location IS NOT NULL OR
    s.inscription IS NOT NULL OR s.story_note IS NOT NULL
  )
)`;
const hasImages = "EXISTS (SELECT 1 FROM item_images p WHERE p.item_id = i.id)";
const select = `SELECT i.id, i.media_type, i.visibility, i.revision, i.title, i.original_title,
  i.creator, i.publisher_or_label, i.region, i.language, i.release_year, i.edition_note,
  i.identifier_value, i.identifier_norm, i.identifier_type, i.notes, i.shelf_location,
  i.status, i.created_at, i.updated_at, ${hasImages} AS has_images,
  (i.visibility='private' AND ${editable}) AS signer_editable,
  (SELECT json_group_array(s.signer_name) FROM signatures s WHERE s.item_id=i.id) AS names
  FROM items i WHERE i.media_type='book'`;

function detail(db: Store, id: string) {
  return db.prepare(`${select} AND i.id=?`).bind(id);
}

type Row = Omit<Book, "signer_editable" | "signer_name" | "signer_names"> & {
  names: string;
  signer_editable: number;
  has_images: number;
};

function book(row: unknown): Book {
  const { names, signer_editable, has_images: _hasImages, ...fields } = row as Row;
  const signer_names: string[] = JSON.parse(names);
  return {
    ...fields,
    signer_editable: !!signer_editable,
    signer_names,
    signer_name: signer_names[0] ?? null,
  };
}

async function list(c: Context<Env>) {
  const { results } = await c.env.DB.prepare(
    `${select} ORDER BY i.created_at DESC, i.rowid DESC`,
  ).all();
  return c.json({ items: results.map(book) });
}

books.get("/items", list);
books.get("/index", list);
books.get("/items/:id", async (c) => {
  const row = (await detail(c.env.DB, c.req.param("id")).all()).results[0];
  return row ? c.json({ item: book(row) }) : c.json({ error: "not_found" }, 404);
});

books.post("/items", limit, async (c) => {
  const data = await input(c);
  if (!data) return c.json({ error: "invalid_input" }, 400);
  const db = c.env.DB;
  const id = crypto.randomUUID();
  const keys = Object.keys(data.values);
  const batch = [
    db
      .prepare(`INSERT INTO items (id,media_type,${keys.join(",")})
      VALUES (?,'book',${keys.map(() => "?").join(",")})`)
      .bind(id, ...Object.values(data.values)),
  ];
  if (data.signer)
    batch.push(
      db
        .prepare("INSERT INTO signatures (id,item_id,signer_name) VALUES (?,?,?)")
        .bind(`manual:${id}`, id, data.signer),
    );
  batch.push(detail(db, id));
  const result = await db.batch(batch);
  return c.json({ item: book(result.at(-1)?.results[0]) }, 201);
});

async function edit(c: Context<Env, "/items/:id">) {
  const data = await input(c);
  if (!data?.revision) return c.json({ error: "invalid_input" }, 400);
  const db = c.env.DB;
  const id = c.req.param("id");
  const { signer, values, revision } = data;
  const remove = c.req.method === "DELETE";
  const batch: Statement[] = [];
  const guard = `i.id = ? AND i.media_type='book' AND i.visibility='private' AND i.revision=?
    ${remove || signer !== undefined ? `AND ${editable}` : ""}`;
  // In the same batch, guard every write independently. A no-op SQL statement
  // does not abort a D1 batch. Only the last write advances the item version.
  if (remove) {
    batch.push(
      db
        .prepare(`DELETE FROM items AS i WHERE ${guard} AND NOT ${hasImages} RETURNING id`)
        .bind(id, revision),
    );
  } else {
    if (signer === null) {
      batch.push(
        db
          .prepare(
            `DELETE FROM signatures WHERE item_id IN (SELECT i.id FROM items i WHERE ${guard})`,
          )
          .bind(id, revision),
      );
    } else if (signer) {
      batch.push(
        db
          .prepare(`INSERT INTO signatures (id,item_id,signer_name)
        SELECT 'manual:' || i.id, i.id, ? FROM items i WHERE ${guard}
        ON CONFLICT(id) DO UPDATE SET signer_name=excluded.signer_name WHERE signatures.item_id=excluded.item_id`)
          .bind(signer, id, revision),
      );
    }
    const assignments = Object.keys(values).map((key) => `${key}=?`);
    assignments.push("revision=revision+1", "updated_at=CURRENT_TIMESTAMP");
    batch.push(
      db
        .prepare(`UPDATE items AS i SET ${assignments.join(",")} WHERE ${guard} RETURNING id`)
        .bind(...Object.values(values), id, revision),
    );
  }
  batch.push(detail(db, id));
  const result = await db.batch(batch);
  const row = result.at(-1)?.results[0] as Row | undefined;
  if (result.at(-2)?.results.length)
    return remove ? c.body(null, 204) : c.json({ item: book(row) });
  if (!row) return c.json({ error: "not_found" }, 404);
  if (row.visibility === "public") return c.json({ error: "public_item" }, 409);
  if (row.revision !== revision) return c.json({ error: "revision_conflict" }, 409);
  return c.json({ error: row.has_images && remove ? "image_conflict" : "signature_conflict" }, 409);
}

books.patch("/items/:id", limit, edit);
books.delete("/items/:id", limit, edit);
