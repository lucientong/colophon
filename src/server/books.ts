import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { barcode } from "../shared/barcode.ts";
import {
  type Book,
  type BookStatus,
  bookStatuses,
  bookTextLimits,
  isFormer,
  parseIdentifier,
} from "../shared/books.ts";
import {
  incompatibleKeys,
  isMedia,
  type Media,
  type Metadata,
  metadataFor,
  validTags,
} from "../shared/media.ts";
import { type Purchase, validPurchase } from "../shared/purchase.ts";
import { editBatch, replaceGrants, replaceTags } from "./batch.ts";
import {
  clearConsent,
  consentArchive,
  getGrants,
  grantInput,
  grantUpdates,
  withoutConsent,
} from "./grants.ts";
import { activeItem, lifecycleFor, lifecycleKey, readState, storedState } from "./lifecycle.ts";
import { registerExport } from "./owner-export.ts";
import {
  type PurchaseRow,
  purchaseColumns,
  purchaseData,
  purchaseExtra,
  purchaseKey,
} from "./purchase.ts";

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
export type BookEnv = { Bindings: { DB: Store } };

export const books = new Hono<BookEnv>();
const limit = bodyLimit({
  maxSize: 64 * 1024,
  onError: (c) => c.json({ error: "invalid_input" }, 413),
});

books.patch("/batch", limit, editBatch);
async function input(c: Context<BookEnv>) {
  if (!/^application\/json(?:;|$)/i.test(c.req.header("Content-Type") ?? "")) return;
  const body = await c.req.json<unknown>().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return;
  if (c.req.method === "PATCH" && "visibility" in body) {
    const { revision, visibility, confirm_public, publish_signer, cover_id } = body as Record<
      string,
      unknown
    >;
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) return;
    const count = Object.keys(body).length;
    if (visibility === "private" && count === 2)
      return { revision, visibility, publish: false } as const;
    if (
      visibility === "public" &&
      count === (cover_id === undefined ? 4 : 5) &&
      (cover_id === undefined ||
        (typeof cover_id === "string" && cover_id.trim() && !cover_id.includes("\0"))) &&
      confirm_public === true &&
      typeof publish_signer === "boolean"
    ) {
      return { revision, visibility, publish: publish_signer, cover_id } as const;
    }
    return;
  }
  const values: Record<string, Value> = {};
  let revision: number | undefined;
  let signer: string | null | undefined;
  let aliases: string | null | undefined;
  const method = c.req.method;
  let media: Media = "book";
  let tags: string[] | undefined;
  let metadata: unknown;
  let status: BookStatus | undefined;
  let lifecycleInput: unknown;
  let purchase: Purchase | undefined;

  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    if (key === "revision" && method !== "POST") {
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) return;
      revision = value;
    } else if (method === "DELETE") return;
    else if (key === "media_type" && method === "POST") {
      if (!isMedia(value)) return;
      media = value;
    } else if (key === "tags") {
      if (!validTags(value)) return;
      tags = value;
    } else if (key === "purchase") {
      if (!validPurchase(value)) return;
      purchase = value;
      values.acquired_date = value.date ?? null;
      values.acquired_price_minor = value.price_minor ?? null;
      values.acquired_currency = value.currency;
    } else if (key === "metadata") {
      metadata = value;
    } else if (key === "lifecycle") {
      lifecycleInput = value;
    } else if (key === "status") {
      status = bookStatuses.find((candidate) => candidate === value);
      if (!status) return;
      values.status = isFormer(status) || status === "lent" ? "owned" : status;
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
      else if (key === "aliases") aliases = text;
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
  if (
    method === "PATCH" &&
    signer === undefined &&
    aliases === undefined &&
    tags === undefined &&
    metadata === undefined &&
    !Object.keys(values).length
  )
    return;
  const lifecycle =
    status && lifecycleInput !== undefined ? lifecycleFor(status, lifecycleInput) : undefined;
  if (lifecycleInput !== undefined && !lifecycle) return;
  const stateOnly =
    status && Object.keys(body).every((key) => ["status", "lifecycle", "revision"].includes(key));
  return {
    values,
    revision,
    purchase,
    signer,
    aliases,
    media,
    tags,
    metadata,
    status,
    lifecycle,
    stateOnly,
  };
}

// The quick editor owns only its single, private M1 signature. Never rewrite a
// richer archive, an imported record, or a set of signatures in this form.
const simpleSignature = `NOT EXISTS (
  SELECT 1 FROM signatures s WHERE s.item_id = i.id AND (
    s.id <> 'manual:' || i.id OR s.image_id IS NOT NULL OR
    s.signed_date IS NOT NULL OR s.signed_location IS NOT NULL OR
    s.inscription IS NOT NULL OR s.story_note IS NOT NULL
  )
)`;
const editable = `(${simpleSignature} AND NOT EXISTS (
  SELECT 1 FROM signatures s WHERE s.item_id=i.id AND s.is_public=1
))`;
const hasImages = "EXISTS (SELECT 1 FROM item_images p WHERE p.item_id = i.id)";
const inscriptionColumn = `(SELECT json_group_array(s.inscription) FROM signatures s
  WHERE s.item_id=i.id AND s.inscription IS NOT NULL AND trim(s.inscription) <> '') AS inscriptions_json,
  (SELECT p.id FROM item_images p WHERE i.media_type='book' AND p.item_id=i.id AND p.image_type='spine'
    AND NOT EXISTS(SELECT 1 FROM signatures WHERE image_id=p.id)
    ORDER BY p.sort_order,p.rowid LIMIT 1) AS spine_id,`;

function select(index = false, forExport = false) {
  return `SELECT i.id, i.media_type, i.visibility, i.revision, i.title, i.original_title,
  CASE WHEN json_type(i.extra_metadata, '$.aliases')='text'
    THEN json_extract(i.extra_metadata, '$.aliases') END AS alias_text,
  ${index ? inscriptionColumn : ""}
  ${forExport ? `${purchaseColumns},` : ""}
  i.extra_metadata AS archive,
  (SELECT json_group_array(t.name) FROM tags t JOIN item_tags it ON it.tag_id=t.id WHERE it.item_id=i.id ORDER BY t.name) AS tag_names,
  i.creator, i.publisher_or_label, i.region, i.language, i.release_year, i.edition_note,
  i.identifier_value, i.identifier_norm, i.identifier_type, i.notes, i.shelf_location,
  i.shelf_slot_id, slot.code AS shelf_slot_code, slot.name AS shelf_slot_name,
  i.status, i.created_at, i.updated_at, ${hasImages} AS has_images,
  (i.visibility='private' AND ${editable}) AS signer_editable,
  (SELECT json_group_array(s.signer_name) FROM signatures s WHERE s.item_id=i.id) AS names
  FROM items i LEFT JOIN shelf_slots slot ON slot.id=i.shelf_slot_id`;
}

function detail(db: Store, id: string) {
  return db.prepare(`${select()} WHERE i.id=?`).bind(id);
}

type Row = Omit<
  Book,
  "signer_editable" | "signer_name" | "signer_names" | "aliases" | "inscriptions" | "has_images"
> & {
  archive: string;
  tag_names: string;
  alias_text: string | null;
  inscriptions_json?: string;
  names: string;
  signer_editable: number;
  has_images: number;
};

function book(row: unknown): Book {
  const {
    archive,
    tag_names,
    names,
    signer_editable,
    has_images,
    alias_text,
    inscriptions_json,
    spine_id,
    ...fields
  } = row as Row;
  const privateData = JSON.parse(archive);
  const metadata = metadataFor(fields.media_type, privateData, true);
  const tags: string[] = JSON.parse(tag_names);
  const inscriptions: string[] = inscriptions_json ? JSON.parse(inscriptions_json) : [];
  const signer_names: string[] = JSON.parse(names);
  return {
    ...fields,
    ...readState(privateData),
    ...(metadata && Object.keys(metadata).length ? { metadata } : {}),
    ...(tags.length ? { tags } : {}),
    ...(spine_id ? { spine_id } : {}),
    ...(has_images ? { has_images: true } : {}),
    ...(alias_text && { aliases: alias_text }),
    ...(inscriptions.length > 0 && { inscriptions }),
    signer_editable: !!signer_editable,
    signer_names,
    signer_name: signer_names[0] ?? null,
  };
}

async function list(c: Context<BookEnv>, index = false) {
  const { results } = await c.env.DB.prepare(
    `${select(index)} ORDER BY i.created_at DESC, i.rowid DESC`,
  ).all();
  return c.json({ items: results.map(book) });
}

registerExport(books, select(false, true), book);
books.get("/items", (c) => list(c));
books.get("/index", (c) => list(c, true));
books.get("/items/:id", async (c) => {
  const row = (await detail(c.env.DB, c.req.param("id")).all()).results[0];
  return row ? c.json({ item: book(row) }) : c.json({ error: "not_found" }, 404);
});

function hasKitProgress(metadata: Metadata) {
  return metadata.build_status != null || !!metadata.techniques?.length;
}

const scanKey = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Short UPC-A and EAN-8 were stored without padding. Compare their exact
// aliases only: casting to numbers would also match invalid, shorter codes.
function equivalentCodes(code: string) {
  const codes = [code];
  if (code.startsWith("0")) codes.push(code.slice(1));
  if (code.startsWith("00000")) codes.push(code.slice(5));
  return codes;
}

// Legacy JAN metadata can contain full-width digits or separators. Only
// interpolate fixed SQL expressions here; identifiers always use bindings.
function compactDigits(expression: string) {
  for (const ch of "０１２３４５６７８９ -‐‑‒–—―－　") {
    const digit = ch.normalize("NFKC");
    expression = `replace(${expression},'${ch}','${/^[0-9]$/.test(digit) ? digit : ""}')`;
  }
  return expression;
}

const scanGuard = `WHERE NOT EXISTS (
  SELECT 1 FROM items WHERE identifier_norm IN (SELECT value FROM json_each(?))
) AND NOT EXISTS (
  SELECT 1 FROM items WHERE identifier_type IS NULL AND identifier_value IS NOT NULL
    AND ${compactDigits("identifier_value")} IN (SELECT value FROM json_each(?))
) AND NOT EXISTS (
  SELECT 1 FROM items WHERE media_type='figure'
    AND ${compactDigits("json_extract(extra_metadata,'$.jan_code')")} IN (SELECT value FROM json_each(?))
)`;

books.post("/items", limit, async (c) => {
  const key = c.req.header("Idempotency-Key");
  if (key !== undefined && !scanKey.test(key)) return c.json({ error: "invalid_input" }, 400);
  const data = await input(c);
  if (!data?.values) return c.json({ error: "invalid_input" }, 400);
  const db = c.env.DB;
  const id = crypto.randomUUID();
  const metadata = metadataFor(data.media, data.metadata === undefined ? {} : data.metadata);
  if (
    !metadata ||
    incompatibleKeys(data.media, metadata).some((key) => Object.hasOwn(metadata, key)) ||
    (data.metadata !== undefined && !Object.keys(metadata).length) ||
    (data.media === "model_kit" &&
      (data.values.status ?? "owned") !== "owned" &&
      hasKitProgress(metadata))
  )
    return c.json({ error: "invalid_input" }, 400);
  if (metadata.build_status === null) delete metadata.build_status;
  data.values.extra_metadata = JSON.stringify({
    ...metadata,
    aliases: data.aliases ?? undefined,
    [purchaseKey]: data.purchase && purchaseExtra(data.purchase),
    [lifecycleKey]: data.status && storedState(data.status, data.lifecycle),
  });
  data.values.media_type = data.media;
  const slot = c.req.header("X-Scan-Slot");
  if (slot !== undefined) {
    if (!key || !scanKey.test(slot) || (data.status ?? "owned") !== "owned")
      return c.json({ error: "invalid_input" }, 400);
    data.values.shelf_slot_id = slot;
  }
  if (key) data.values.source_ref = `scan:${key.toLowerCase()}`;
  // A replay inserts no row. Scope all dependent writes to the fresh server ID,
  // never the existing item that owns the key.
  const conflict = key ? "ON CONFLICT(source_ref) DO NOTHING RETURNING id" : "";
  const keys = Object.keys(data.values);
  // A batch has no per-copy confirmation. Close the race with another device
  // after the index refresh without restricting intentional individual copies.
  const onlyNew = c.req.header("X-Scan-If-New");
  const args = [id, ...Object.values(data.values)];
  const columns = args.map(() => "?").join(",");
  let insert = `VALUES (${columns})`;
  if (onlyNew !== undefined) {
    const raw = data.values.identifier_value;
    const code = typeof raw === "string" && barcode(raw);
    if (
      onlyNew !== "1" ||
      !key ||
      !code ||
      (metadata.jan_code && barcode(metadata.jan_code)?.key !== code.key)
    )
      return c.json({ error: "invalid_input" }, 400);
    const aliases = JSON.stringify(equivalentCodes(code.key));
    args.push(aliases, aliases, aliases);
    insert = `SELECT ${columns} ${scanGuard}`;
  }
  if (slot !== undefined) {
    insert =
      (onlyNew === undefined ? `SELECT ${columns} WHERE` : `${insert} AND`) +
      " EXISTS (SELECT 1 FROM shelf_slots WHERE id=?)";
    args.push(slot);
  }
  const batch = [
    db.prepare(`INSERT INTO items (id,${keys.join(",")}) ${insert} ${conflict}`).bind(...args),
  ];
  if (data.tags) batch.push(...replaceTags(db, data.tags, "SELECT id FROM items WHERE id=?", [id]));
  if (data.signer)
    batch.push(
      db
        .prepare(
          "INSERT INTO signatures (id,item_id,signer_name) SELECT ?,id,? FROM items WHERE id=?",
        )
        .bind(`manual:${id}`, data.signer, id),
    );
  if (slot !== undefined)
    batch.push(db.prepare("SELECT id FROM shelf_slots WHERE id=?").bind(slot));
  batch.push(detail(db, id));
  const result = await db.batch(batch);
  if (slot !== undefined && !result.at(-2)?.results.length)
    return c.json({ error: "slot_missing" }, 409);
  if (key && result[0]?.results.length === 0) return c.json({ error: "scan_replayed" }, 409);
  return c.json({ item: book(result.at(-1)?.results[0]) }, 201);
});

// Deliberately separate from both the search index and ordinary item payloads.
books.get("/items/:id/purchase", async (c) => {
  const row = (
    await c.env.DB.prepare(`SELECT i.revision,${purchaseColumns} FROM items i WHERE i.id=?`)
      .bind(c.req.param("id"))
      .all()
  ).results[0] as (PurchaseRow & { revision: number }) | undefined;
  if (!row) return c.json({ error: "not_found" }, 404);
  const purchase = purchaseData(row);
  if (!purchase) return c.json({ error: "metadata_conflict" }, 409);
  return c.json({ revision: row.revision, purchase });
});

books.get("/items/:id/grants", getGrants);
books.patch("/items/:id/grants", limit, async (c) => {
  const data = await grantInput(c);
  if (!data) return c.json({ error: "invalid_input" }, 400);
  const db = c.env.DB;
  const id = c.req.param("id");
  const result = await db.batch([...grantUpdates(db, id, data), detail(db, id)]);
  const row = result.at(-1)?.results[0] as Row | undefined;
  if (!row) return c.json({ error: "not_found" }, 404);
  if (result.at(-2)?.results.length) return c.json({ item: book(row) });
  if (row.visibility !== "public") return c.json({ error: "private_item" }, 409);
  if (row.revision !== data.revision) return c.json({ error: "revision_conflict" }, 409);
  return c.json({ error: "grant_conflict" }, 409);
});

type ItemContext = Context<BookEnv, "/items/:id">;

async function changeVisibility(
  c: ItemContext,
  revision: number,
  visibility: "public" | "private",
  publishSigner: boolean,
  coverId?: string,
) {
  const db = c.env.DB;
  const id = c.req.param("id");
  const batch: Statement[] = [];
  const params: (string | number)[] = [id, revision];
  let guard = "i.id=? AND i.revision=?";
  if (visibility === "public") {
    guard += ` AND i.visibility='private' AND ${activeItem}`;
    if (publishSigner)
      guard += ` AND ${simpleSignature} AND EXISTS (SELECT 1 FROM signatures s WHERE s.item_id=i.id)`;
    if (coverId) {
      guard += ` AND EXISTS (SELECT 1 FROM item_images p
        WHERE p.item_id=i.id AND p.id=? AND p.image_type='cover'
        AND NOT EXISTS (SELECT 1 FROM signatures s WHERE s.image_id=p.id))`;
      params.push(coverId);
    }
    batch.push(
      ...replaceGrants(
        db,
        `SELECT i.id FROM items i WHERE ${guard}`,
        params,
        publishSigner,
        coverId,
      ),
    );
  } else {
    // The revoke_item_grants trigger clears all image and signature grants.
    guard += " AND i.visibility='public'";
  }
  batch.push(
    db
      .prepare(`UPDATE items AS i SET visibility=?, ${clearConsent}, revision=revision+1, updated_at=CURRENT_TIMESTAMP
    WHERE ${guard} RETURNING id`)
      .bind(visibility, ...params),
    detail(db, id),
  );
  const result = await db.batch(batch);
  const row = result.at(-1)?.results[0] as Row | undefined;
  if (!row) return c.json({ error: "not_found" }, 404);
  if (result.at(-2)?.results.length) return c.json({ item: book(row) });
  if (row.revision !== revision) return c.json({ error: "revision_conflict" }, 409);
  if (row.visibility === visibility) return c.json({ error: "visibility_conflict" }, 409);
  if (isFormer(book(row).status)) return c.json({ error: "status_conflict" }, 409);
  const signerConflict = publishSigner && (!row.signer_editable || !JSON.parse(row.names).length);
  return c.json({ error: signerConflict ? "signature_conflict" : "image_conflict" }, 409);
}

async function edit(c: ItemContext) {
  const data = await input(c);
  if (!data?.revision) return c.json({ error: "invalid_input" }, 400);
  if (data.visibility)
    return changeVisibility(c, data.revision, data.visibility, data.publish, data.cover_id);
  const db = c.env.DB;
  const id = c.req.param("id");
  const { signer, values, revision, aliases } = data;
  const remove = c.req.method === "DELETE";
  const batch: Statement[] = [];
  // Only claim a missing or text-valued key. Imported structured aliases belong
  // to the source archive, including when the quick editor sends a blank field.
  const canSetAliases = "COALESCE(json_type(i.extra_metadata, '$.aliases'),'text')='text'";
  let patch: string | undefined;
  let state: ReturnType<typeof storedState>;
  if (data.metadata !== undefined || values.status !== undefined) {
    const row = (await detail(db, id).all()).results[0] as Row | undefined;
    if (!row) return c.json({ error: "not_found" }, 404);
    const metadata = data.metadata === undefined ? {} : metadataFor(row.media_type, data.metadata);
    if (!metadata || (data.metadata !== undefined && !Object.keys(metadata).length))
      return c.json({ error: "invalid_input" }, 400);
    const archive = JSON.parse(row.archive);
    const known = metadataFor(row.media_type, archive, true);
    if (
      Object.keys(metadata).some(
        (key) => Object.hasOwn(archive, key) && !Object.hasOwn(known ?? {}, key),
      )
    )
      return c.json({ error: "metadata_conflict" }, 409);
    const updated = { ...known, ...metadata };
    if (data.metadata !== undefined) {
      const changes: Record<string, unknown> = { ...metadata };
      for (const key of incompatibleKeys(row.media_type, updated)) {
        if (Object.hasOwn(metadata, key)) return c.json({ error: "invalid_input" }, 400);
        if (known && Object.hasOwn(known, key)) changes[key] = null;
        delete updated[key];
      }
      patch = JSON.stringify(changes);
    }
    if (
      row.media_type === "model_kit" &&
      (values.status ?? row.status) !== "owned" &&
      hasKitProgress(updated)
    )
      return c.json({ error: "invalid_input" }, 400);
    if (data.status) {
      const previous = readState(archive);
      state = storedState(
        data.status,
        data.lifecycle ?? (data.status === previous?.status ? previous.lifecycle : undefined),
      );
      if (row.visibility === "public" && data.stateOnly && data.values.status === "owned") {
        // Public items only accept this narrow change. Loan details never
        // enter display metadata. Disposal also triggers grant revocation.
        const former = isFormer(data.status);
        const base = former ? withoutConsent : consentArchive;
        const result = await db.batch([
          db
            .prepare(`UPDATE items AS a SET status='owned',
            ${former ? "visibility='private',shelf_slot_id=NULL," : ""}
            extra_metadata=${state ? `json_set(${base},'$.${lifecycleKey}',json(?))` : `json_remove(${base},'$.${lifecycleKey}')`},
            revision=revision+1, updated_at=CURRENT_TIMESTAMP
            WHERE id=? AND revision=? AND visibility='public' RETURNING id`)
            .bind(...(state ? [JSON.stringify(state)] : []), id, revision),
          detail(db, id),
        ]);
        if (!result[0]?.results.length) return c.json({ error: "revision_conflict" }, 409);
        return c.json({ item: book(result[1]?.results[0]) });
      }
    }
  }
  if (data.purchase) {
    const old = (
      await db.prepare(`SELECT ${purchaseColumns} FROM items i WHERE i.id=?`).bind(id).all()
    ).results[0] as PurchaseRow | undefined;
    if (old && !purchaseData(old)) return c.json({ error: "metadata_conflict" }, 409);
  }
  const guard = `i.id = ? AND i.visibility='private' AND i.revision=?
    ${aliases ? `AND ${canSetAliases}` : ""}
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
    if (data.tags)
      batch.push(
        ...replaceTags(db, data.tags, `SELECT i.id FROM items i WHERE ${guard}`, [id, revision]),
      );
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
    const args = Object.values(values);
    let archive = "extra_metadata";
    if (aliases) {
      archive = "json_set(extra_metadata, '$.aliases', ?)";
      args.push(aliases);
    } else if (aliases === null) {
      archive = `CASE WHEN json_type(extra_metadata,'$.aliases')='text'
        THEN json_remove(extra_metadata,'$.aliases') ELSE extra_metadata END`;
    }
    if (data.status) {
      archive = `json_remove(${archive},'$.${lifecycleKey}')`;
      if (state) {
        archive = `json_set(${archive},'$.${lifecycleKey}',json(?))`;
        args.push(JSON.stringify(state));
      }
      if (isFormer(data.status)) assignments.push("shelf_slot_id=NULL");
    }
    if (data.purchase) {
      const extra = purchaseExtra(data.purchase);
      if (extra) {
        archive = `json_set(${archive},'$.${purchaseKey}',json(?))`;
        args.push(JSON.stringify(extra));
      } else archive = `json_remove(${archive},'$.${purchaseKey}')`;
    }
    if (patch) {
      archive = `json_patch(${archive},?)`;
      args.push(patch);
    }
    if (archive !== "extra_metadata") assignments.push(`extra_metadata=${archive}`);
    assignments.push("revision=revision+1", "updated_at=CURRENT_TIMESTAMP");
    batch.push(
      db
        .prepare(`UPDATE items AS i SET ${assignments.join(",")} WHERE ${guard} RETURNING id`)
        .bind(...args, id, revision),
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
  if (aliases && (signer === undefined || row.signer_editable))
    return c.json({ error: "metadata_conflict" }, 409);
  return c.json({ error: row.has_images && remove ? "image_conflict" : "signature_conflict" }, 409);
}

books.patch("/items/:id", limit, edit);
books.delete("/items/:id", limit, edit);
