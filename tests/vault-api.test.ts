import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test } from "node:test";
import { app } from "../src/server/app.ts";
import { books } from "../src/server/books.ts";
import { signatures } from "../src/server/signatures.ts";

let db: DatabaseSync;
beforeEach(() => {
  db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
  for (const file of readdirSync("migrations")
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    db.exec(readFileSync(`migrations/${file}`, "utf8"));
  }
});
afterEach(() => db.close());

// Execute the same prepared SQL and ordered transactions as the D1 binding.
const DB = {
  prepare(sql: string) {
    const stmt = db.prepare(sql);
    let args: (string | number | null)[] = [];
    return {
      bind(...values: typeof args) {
        args = values;
        return this;
      },
      async all() {
        return { results: stmt.all(...args) };
      },
    };
  },
  async batch(statements: { all(): Promise<{ results: unknown[] }> }[]) {
    db.exec("BEGIN");
    try {
      const result = [];
      for (const statement of statements) result.push(await statement.all());
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  },
};

async function request(method: string, path: string, body?: unknown, status = 200) {
  const response = await books.request(
    path,
    { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    { DB },
  );
  assert.equal(response.status, status, `${method} ${path}`);
  return response;
}

const base = "/items/x";
const path = `${base}/grants`;
beforeEach(() => {
  db.exec(`
    INSERT INTO items(id,media_type,title,visibility,extra_metadata) VALUES
      ('x','book','海岸','public','{"imported":"private-data"}'),
      ('y','book','灯塔','private','{}');
    INSERT INTO item_images(id,item_id,image_type,caption,r2_key,thumb_r2_key,sort_order) VALUES
      ('front','x','cover','private-cover','front.webp','front-t.webp',0),
      ('photo','x','signature','private-note','photo.webp','photo-t.webp',2),
      ('detail','x','detail','private-caption','detail.webp','detail-t.webp',1),
      ('orphan','x','signature',NULL,'orphan.webp','orphan-t.webp',3),
      ('wrong','x','spine',NULL,'wrong.webp','wrong-t.webp',4),
      ('foreign','y','detail',NULL,'foreign.webp','foreign-t.webp',0);
    INSERT INTO signatures(id,item_id,signer_name,image_id,signed_date,signed_location,inscription,story_note) VALUES
      ('record-a','x','甲','photo','2000-01-01','港口','题词','故事'),
      ('record-b','x','乙','photo',NULL,NULL,NULL,NULL),
      ('invalid','x','丙','wrong',NULL,NULL,NULL,NULL),
      ('other','y','丁',NULL,NULL,NULL,NULL,NULL);
  `);
});

function selection(revision: number, image_ids: string[] = [], signature_ids: string[] = []) {
  return { revision, confirm_public: true, image_ids, signature_ids };
}
const all = selection(1, ["front", "detail", "photo"], ["record-a", "record-b"]);
async function visitor(url = base, status = 200) {
  const res = await app.request(`/api/public${url}`, {}, { DB });
  assert.equal(res.status, status);
  const text = await res.text();
  assert.doesNotMatch(text, /private-|record-|webp|r2_key|caption|vault_v1/);
  return JSON.parse(text);
}
async function photo(id: string, status: number) {
  for (const size of ["full", "thumb"]) {
    const keys: string[] = [];
    const PHOTOS = {
      async get(key: string) {
        keys.push(key);
        return {
          body: new ReadableStream({
            start(controller) {
              controller.close();
            },
          }),
        };
      },
    };
    const res = await app.request(`/api/public/images/${id}?size=${size}`, {}, { DB, PHOTOS });
    assert.equal(res.status, status, id);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(keys, status === 200 ? [`${id}${size === "thumb" ? "-t" : ""}.webp`] : []);
  }
}

test("only the owner can review public records, and only public items support grant replacement", async () => {
  for (const method of ["GET", "PATCH"]) {
    assert.equal((await app.request(`/api/admin${path}`, { method }, { DB })).status, 403);
    await request(method, "/items/y/grants", method === "GET" ? undefined : all, 409);
    await request(method, "/items/missing/grants", method === "GET" ? undefined : all, 404);
  }
  const preview = await signatures.request(`${base}/signatures`, {}, { DB });
  assert.equal(preview.status, 200);
  assert.equal((await preview.json()).signatures[0].story_note, "故事");
  assert.deepEqual(await (await request("GET", path)).json(), {
    revision: 1,
    image_ids: [],
    signature_ids: [],
  });
  for (const body of [
    { ...all, revision: 0 },
    { ...all, revision: 1.1 },
    { ...all, confirm_public: false },
    { ...all, extra: true },
    { ...all, image_ids: undefined },
    { ...all, image_ids: ["detail", "detail"] },
    { ...all, image_ids: [null] },
    { ...all, signature_ids: ["record-a", "record-a"] },
    { ...all, signature_ids: [" "] },
    { ...all, signature_ids: "record-a" },
  ])
    await request("PATCH", path, body, 400);
});

test("a grant conflict leaves revision, text and photos untouched even for mixed selections", async () => {
  const response = await request("PATCH", path, all);
  const { item } = await response.json();
  assert.equal(item.revision, 2);
  assert.equal(item.visibility, "public");
  assert.equal(item.metadata, undefined);
  const before = await (await request("GET", path)).json();
  assert.deepEqual(before.image_ids.sort(), ["detail", "front", "photo"]);
  assert.deepEqual(before.signature_ids.sort(), ["record-a", "record-b"]);
  for (const invalid of [
    selection(1),
    selection(2, ["foreign"]),
    selection(2, [], ["other"]),
    selection(2, ["detail", "missing"]),
    selection(2, ["wrong"], ["invalid"]),
    selection(2, ["orphan"]),
    selection(2, ["photo"], ["record-b"]),
  ])
    await request("PATCH", path, invalid, 409);
  const after = await (await request("GET", path)).json();
  assert.deepEqual(after.image_ids.sort(), before.image_ids);
  assert.deepEqual(after.signature_ids.sort(), before.signature_ids);
  assert.equal(after.revision, 2);
  assert.equal(
    db.prepare("SELECT extra_metadata->>'$.imported' x FROM items WHERE id='x'").get()?.x,
    "private-data",
  );
});

test("a shared photo needs all signatures and separate consent, with immediate per-image revocation", async () => {
  await request("PATCH", path, all);
  const first = {
    signer_name: "甲",
    signed_date: "2000-01-01",
    signed_location: "港口",
    inscription: "题词",
    story_note: "故事",
  };
  const { item } = await visitor();
  assert.equal(item.cover_id, "front");
  assert.deepEqual(item.images, [
    { id: "detail", image_type: "detail" },
    { id: "photo", image_type: "signature" },
  ]);
  assert.deepEqual(item.signatures, [
    { ...first, image_id: "photo" },
    { signer_name: "乙", image_id: "photo" },
  ]);
  for (const url of ["/index", "/items"])
    assert.doesNotMatch(JSON.stringify(await visitor(url)), /故事|甲|题词|images|photo/);
  for (const id of all.image_ids) await photo(id, 200);
  await request("PATCH", path, selection(2, ["detail"], all.signature_ids));
  assert.deepEqual((await visitor()).item.signatures, [first, { signer_name: "乙" }]);
  await photo("photo", 404);
  await photo("front", 404);
  await photo("detail", 200);
  await request("PATCH", path, selection(3, [], ["record-a"]));
  const partial = (await visitor()).item;
  assert.equal(partial.images, undefined);
  assert.deepEqual(partial.signatures, [first]);
  await photo("detail", 404);
  await request("PATCH", path, selection(4));
  assert.equal((await visitor()).item.has_signed, false);
  assert.deepEqual((await visitor()).item.signatures, []);
});

test("legacy flags never imply full consent and visibility changes cannot revive old grants", async () => {
  db.exec(
    "UPDATE signatures SET is_public=1 WHERE item_id='x'; UPDATE item_images SET is_public=1 WHERE item_id='x'",
  );
  const legacy = (await visitor()).item;
  assert.deepEqual(legacy.signatures, [
    { signer_name: "甲" },
    { signer_name: "乙" },
    { signer_name: "丙" },
  ]);
  assert.equal(legacy.images, undefined);
  for (const id of ["photo", "wrong", "orphan", "detail"]) await photo(id, 404);
  assert.deepEqual(await (await request("GET", path)).json(), {
    revision: 1,
    image_ids: ["front"],
    signature_ids: [],
  });
  await request("PATCH", path, all);
  await request("PATCH", base, { revision: 2, visibility: "private" });
  await visitor(base, 404);
  await photo("photo", 404);
  await request("PATCH", base, {
    revision: 3,
    visibility: "public",
    confirm_public: true,
    publish_signer: false,
  });
  assert.deepEqual((await visitor()).item.signatures, []);
  await request("PATCH", path, { ...all, revision: 4 });
  await request(
    "PATCH",
    "/batch",
    { items: [{ id: "x", revision: 5 }], visibility: "private" },
    204,
  );
  await request(
    "PATCH",
    "/batch",
    { items: [{ id: "x", revision: 6 }], visibility: "public", confirm_public: true },
    204,
  );
  assert.deepEqual((await visitor()).item.signatures, []);
  assert.equal((await visitor()).item.images, undefined);
  await photo("photo", 404);
  assert.equal(
    db.prepare("SELECT extra_metadata text FROM items WHERE id='x'").get()?.text,
    '{"imported":"private-data"}',
  );
});

test("a hidden co-signer or a newly attached legacy record blocks the previously shared image", async () => {
  await request("PATCH", path, all);
  db.exec(
    "UPDATE signatures SET is_public=0 WHERE id='record-b'; UPDATE item_images SET is_public=1 WHERE id='photo'",
  );
  await photo("photo", 404);
  assert.equal((await visitor()).item.signatures[0].image_id, undefined);
  db.exec(`UPDATE signatures SET is_public=1 WHERE id='record-b';
    INSERT INTO signatures(id,item_id,signer_name,story_note,image_id,is_public)
      VALUES('new','x','新人','private-new','photo',1)`);
  await photo("photo", 404);
  assert.equal((await visitor()).item.images.length, 1);
  assert.equal((await visitor()).item.signatures[0].image_id, undefined);
  const read = await request("GET", path);
  assert.deepEqual((await read.json()).image_ids.sort(), ["detail", "front"]);
});

test("owner-only state changes never expose stale consent or smuggle edits to published fields", async () => {
  await request("PATCH", path, all);
  const before = await visitor();
  const loan = { revision: 2, status: "lent", lifecycle: { borrower: "private-person" } };
  for (const extra of [
    { title: "覆盖" },
    { tags: ["外部标签"] },
    { creator: "替换" },
    { signer_name: null },
    { aliases: "别名" },
    { notes: "覆盖备注" },
  ]) {
    await request("PATCH", base, { ...loan, ...extra }, 409);
  }
  await request("PATCH", base, { ...loan, visibility: "private" }, 400);
  await request("PATCH", base, { ...loan, lifecycle: { title: "覆盖" } }, 400);
  assert.deepEqual(await visitor(), before);
  // A future revision in a stale import must not activate on the next loan.
  db.exec(
    "UPDATE items SET extra_metadata=json_set(extra_metadata,'$._colophon_vault_v1.revision',3) WHERE id='x'",
  );
  await photo("photo", 404);
  await request("PATCH", base, loan);
  await photo("photo", 404);
  await photo("detail", 404);
  await photo("front", 200);
  assert.doesNotMatch(
    JSON.stringify(await visitor()),
    /故事|春日|题词|borrower|lent|private-person/,
  );
  await request("PATCH", base, {
    revision: 3,
    status: "gifted",
    lifecycle: { recipient: "private-person" },
  });
  await visitor(base, 404);
  for (const id of all.image_ids) await photo(id, 404);
});
