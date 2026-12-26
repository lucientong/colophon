import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test } from "node:test";
import { knownArtists } from "../src/client/artists.ts";
import { copyBook, publicBookFields } from "../src/client/books.ts";
import { collectData, collectionCsv, downloads } from "../src/client/export-data.ts";
import { app } from "../src/server/app.ts";
import { books } from "../src/server/books.ts";
import { type Book, normalizeIdentifier, parseIdentifier } from "../src/shared/books.ts";
import { referenceRows } from "../src/shared/catalog.ts";
import { progress } from "../src/shared/media.ts";
import { formatAmount, minorUnits } from "../src/shared/purchase.ts";
import { createBookSearch } from "../src/shared/search.ts";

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

async function add(fields: Record<string, unknown> = {}) {
  const response = await request("POST", "/items", { title: "雾港图鉴", ...fields }, 201);
  return (await response.json()).item as Book;
}

test("book endpoints are behind Access", async () => {
  for (const path of ["/api/admin/items", "/api/admin/items/sample", "/api/admin/index"]) {
    const res = await app.request(path);
    assert.equal(res.status, 403);
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
});

test("normalize valid ISBNs without rewriting invalid or custom identifiers", () => {
  assert.equal(normalizeIdentifier("０－３０６－４０６１５－２"), "9780306406157");
  assert.equal(normalizeIdentifier("0 8044 2957 x"), "9780804429573");
  assert.equal(normalizeIdentifier("0-306-40615-3"), "0-306-40615-3");
  assert.equal(parseIdentifier("978-0-306-40615-8").type, null);
  assert.equal(normalizeIdentifier(" ab-01 "), "AB-01");
});

test("copies share a normalized key, not an identity or signature", async () => {
  const first = await add({
    identifier_value: "0-306-40615-2",
    creator: "  洛 川 ",
    status: "preorder",
    notes: "原始记录",
  });
  const second = await add({ identifier_value: "9780306406157", signer_name: "题签人" });
  assert.notEqual(first.id, second.id);
  assert.equal(first.visibility, "private");
  assert.equal(first.creator, "洛 川");
  assert.equal(first.identifier_type, "ISBN10");
  assert.equal(first.identifier_value, "0-306-40615-2");
  assert.equal(first.identifier_norm, second.identifier_norm);
  assert.equal(second.identifier_type, "ISBN13");
  assert.equal(second.status, "owned");
  assert.equal(second.signer_name, "题签人");
  assert.equal(second.signer_editable, true);
  assert.equal(second.revision, 1);
  for (const path of ["/items", "/index"]) {
    const res = await request("GET", path);
    assert.deepEqual((await res.json()).items, [second, first]);
  }
  const path = `/items/${second.id}`;
  await request("DELETE", path, { revision: 1 }, 204);
  await request("GET", path, undefined, 404);
  await request("DELETE", path, { revision: 1 }, 404);
  assert.deepEqual((await (await request("GET", `/items/${first.id}`)).json()).item, first);
  assert.equal(db.prepare("SELECT count(*) n FROM signatures").get()?.n, 0);
});

test("partial writes preserve fields and a stale edit cannot modify signatures or delete", async () => {
  const item = await add({ status: "wishlist", notes: "原备注" });
  const path = `/items/${item.id}`;
  const patch = async (body: unknown) =>
    (await (await request("PATCH", path, body)).json()).item as Book;
  const next = await patch({
    revision: 1,
    status: "preorder",
    identifier_value: "0-306-40615-2",
    signer_name: "新签名",
  });
  assert.equal(next.revision, 2);
  assert.equal(next.signer_name, "新签名");
  assert.equal(next.notes, "原备注");
  assert.equal(next.identifier_norm, "9780306406157");
  for (const signer_name of ["旧签名", null]) {
    const stale = await request("PATCH", path, { revision: 1, signer_name, title: "旧标题" }, 409);
    assert.deepEqual(await stale.json(), { error: "revision_conflict" });
  }
  await request("DELETE", path, { revision: 1 }, 409);
  assert.deepEqual((await (await request("GET", path)).json()).item, next);
  const renamed = await patch({ revision: 2, signer_name: "更新", status: "owned" });
  assert.deepEqual(renamed.signer_names, ["更新"]);
  const cleared = await patch({ revision: 3, signer_name: null, identifier_value: null });
  assert.deepEqual(cleared.signer_names, []);
  assert.equal(cleared.identifier_norm, null);
  assert.equal(cleared.identifier_type, null);
});

test("unexpected, read-only, empty or invalid fields fail before writing", async () => {
  for (const body of [
    null,
    [],
    {},
    { title: " " },
    { title: "书\0名" },
    { title: "书", status: "returned" },
    { title: "书", release_year: 2001.1 },
    { title: "书", visibility: "public" },
    { title: "书", revision: 1 },
    { title: "书", id: "forged" },
    { title: "书", media_type: "unknown" },
    { title: "书", notes: "x".repeat(5001) },
    { title: "书", author: "unexpected" },
    { title: "书", constructor: "bad" },
    { title: "书", creator: [] },
  ])
    await request("POST", "/items", body, 400);
  await request("POST", "/items", { title: "书", notes: "x".repeat(65536) }, 413);
  assert.equal((await (await request("GET", "/items")).json()).items.length, 0);
  const item = await add();
  const path = `/items/${item.id}`;
  for (const body of [
    { revision: 1 },
    { revision: 0, title: "书" },
    { revision: 1, visibility: "public" },
    { title: "书" },
  ]) {
    await request("PATCH", path, body, 400);
  }
  await request("DELETE", path, { revision: 1, title: "extra" }, 400);
  await request("DELETE", path, {}, 400);
  assert.deepEqual((await (await request("GET", path)).json()).item, item);
});

test("owner sees all media but cannot alter published content", async () => {
  db.exec(`INSERT INTO items(id,media_type,title,visibility) VALUES
    ('game','game','游戏','private'),('book','book','已发布','public')`);
  const items = (await (await request("GET", "/items")).json()).items as Book[];
  assert.equal(items.length, 2);
  assert.equal(items[0]?.signer_editable, false);
  await request("GET", "/items/game");
  for (const method of ["PATCH", "DELETE"]) {
    const body = method === "PATCH" ? { revision: 1, title: "修改" } : { revision: 1 };

    const res = await request(method, "/items/book", body, 409);
    assert.deepEqual(await res.json(), { error: "public_item" });
  }
});

test("safe edits preserve complex signatures, private photos and extended metadata", async () => {
  const item = await add({ signer_name: "初始签名" });
  const path = `/items/${item.id}`;
  db.exec(`
    UPDATE items SET extra_metadata='{"pages":123}';
    INSERT INTO item_images(id,item_id,image_type,r2_key,thumb_r2_key)
      SELECT 'image',id,'signature','original','thumb' FROM items;
    UPDATE signatures SET image_id='image';
  `);
  for (const mutate of [
    "UPDATE signatures SET is_public=1, image_id=NULL",
    "UPDATE signatures SET is_public=0, inscription='私密题词'",
    "INSERT INTO signatures(id,item_id,signer_name) SELECT 'other',id,'另一位' FROM items",
  ]) {
    const res = await request(
      "PATCH",
      path,
      { revision: 1, title: "不可写", signer_name: "覆盖" },
      409,
    );
    assert.deepEqual(await res.json(), { error: "signature_conflict" });
    db.exec(mutate);
  }
  await request("PATCH", path, { revision: 1, signer_name: null }, 409);
  await request("DELETE", path, { revision: 1 }, 409);
  const edited = (await (await request("PATCH", path, { revision: 1, notes: "补充" })).json())
    .item as Book;
  assert.equal(edited.signer_editable, false);
  assert.deepEqual(edited.signer_names.sort(), ["初始签名", "另一位"]);
  assert.equal(edited.title, item.title);
  assert.equal(
    db.prepare("SELECT extra_metadata FROM items").get()?.extra_metadata,
    '{"pages":123}',
  );
  assert.equal(db.prepare("SELECT r2_key FROM item_images").get()?.r2_key, "original");
  assert.equal(
    db.prepare("SELECT inscription FROM signatures WHERE inscription IS NOT NULL").get()
      ?.inscription,
    "私密题词",
  );
});

test("private aliases merge into metadata without losing other fields or bypassing revision checks", async () => {
  const item = await add({ aliases: "  雾港, 霧港  " });
  assert.equal(item.aliases, "雾港, 霧港");
  const path = `/items/${item.id}`;
  const metadata = () =>
    JSON.parse(String(db.prepare("SELECT extra_metadata FROM items").get()?.extra_metadata));
  assert.deepEqual(metadata(), { aliases: item.aliases });
  db.exec(
    `UPDATE items SET extra_metadata=json_set(extra_metadata,'$.pages',123,'$.tags',json('["original"]'))`,
  );
  const alias = '港，"霧"';
  const updated = await request("PATCH", path, { revision: 1, aliases: alias });
  assert.equal((await updated.json()).item.aliases, alias);
  await request("PATCH", path, { revision: 1, aliases: "stale" }, 409);
  const edited = await request("PATCH", path, { revision: 2, title: "新标题" });
  assert.equal((await edited.json()).item.aliases, alias);
  assert.deepEqual(metadata(), { aliases: alias, pages: 123, tags: ["original"] });
  const clear = await request("PATCH", path, { revision: 3, aliases: "  " });
  assert.equal("aliases" in (await clear.json()).item, false);
  assert.deepEqual(metadata(), { pages: 123, tags: ["original"] });
  await request("PATCH", path, { revision: 4, aliases: "馆主别名" });
  db.exec("UPDATE items SET visibility='public'");
  await request("PATCH", path, { revision: 5, aliases: "forbidden" }, 409);
  assert.deepEqual(metadata(), { aliases: "馆主别名", pages: 123, tags: ["original"] });
  const visitor = db.prepare("SELECT * FROM public_items").get();
  assert.ok(visitor);
  assert.equal("aliases" in visitor, false);
  assert.equal("extra_metadata" in visitor, false);
  assert.equal(JSON.stringify(visitor).includes("馆主别名"), false);
});

test("the private search index adds inscriptions without exposing other metadata or signature notes", async () => {
  const item = await add({ aliases: "異名" });
  db.exec(`
    UPDATE items SET extra_metadata=json_set(extra_metadata,'$.private','hidden');
    INSERT INTO signatures(id,item_id,signer_name,inscription,story_note)
      SELECT 'first',id,'作者','春日寄语','私密故事' FROM items;
    INSERT INTO signatures(id,item_id,signer_name,inscription)
      SELECT 'second',id,'译者','冬日寄语' FROM items;
    INSERT INTO signatures(id,item_id,signer_name) SELECT 'third',id,'助理' FROM items;
  `);
  const detail = (await (await request("GET", `/items/${item.id}`)).json()).item;
  assert.equal(detail.aliases, "異名");
  assert.equal("inscriptions" in detail, false);
  assert.equal("extra_metadata" in detail, false);
  assert.deepEqual((await (await request("GET", "/items")).json()).items, [detail]);
  const [indexed] = (await (await request("GET", "/index")).json()).items;
  assert.deepEqual(indexed.inscriptions.sort(), ["冬日寄语", "春日寄语"]);
  assert.deepEqual(indexed, { ...detail, inscriptions: indexed.inscriptions });
  assert.doesNotMatch(JSON.stringify(indexed), /hidden|私密故事/);
});

test("only validated alias text is writable, never raw metadata or inscriptions", async () => {
  const item = await add({ aliases: "名".repeat(500) });
  assert.equal(item.aliases?.length, 500);
  for (const body of [
    { aliases: "x".repeat(501) },
    { aliases: ["alias"] },
    { aliases: "bad\0text" },
    { extra_metadata: '{"aliases":"forged"}' },
    { metadata: {} },
    { inscriptions: ["题词"] },
    { inscription: "题词" },
  ]) {
    await request("POST", "/items", { title: "书", ...body }, 400);
    await request("PATCH", `/items/${item.id}`, { revision: 1, ...body }, 400);
  }
  assert.deepEqual((await (await request("GET", "/items")).json()).items, [item]);
});

test("alias edits cannot overwrite structured import fields or partially update a signer", async () => {
  const item = await add({ signer_name: "原签名" });
  const path = `/items/${item.id}`;
  let revision = item.revision;
  for (const raw of [
    '{ "aliases": ["旧译名"], "pages": 300 }',
    '{"aliases":{"ja":"原名"}}',
    '{"aliases":null}',
    '{"aliases":42}',
    '{"aliases":false}',
  ]) {
    db.prepare("UPDATE items SET extra_metadata=?").run(raw);
    const cleared = await request("PATCH", path, { revision, aliases: " ", notes: "补充" });
    const updated = (await cleared.json()).item;
    assert.equal(updated.notes, "补充");
    assert.equal(updated.aliases, undefined);
    revision++;
    for (const signer_name of [undefined, null, "替换签名"]) {
      const res = await request("PATCH", path, { revision, aliases: "新别名", signer_name }, 409);
      assert.deepEqual(await res.json(), { error: "metadata_conflict" });
    }
    assert.deepEqual((await (await request("GET", path)).json()).item, updated);
    assert.equal(db.prepare("SELECT extra_metadata FROM items").get()?.extra_metadata, raw);
  }
});

function publish(revision: number, publish_signer: boolean) {
  return { revision, visibility: "public", confirm_public: true, publish_signer };
}

async function visitor(path: string, status = 200) {
  const res = await app.request(`/api/public${path}`, {}, { DB });
  assert.equal(res.status, status, path);
  assert.equal(res.headers.get("cache-control"), "no-store");
  return res.json();
}

test("visitors see the exact book allowlist and only the explicitly shared signer", async () => {
  const item = await add({
    creator: "陆川",
    original_title: "Fog",
    publisher_or_label: "文库",
    region: "TW",
    language: "中文",
    edition_note: "初版",
    release_year: 2000,
    notes: "私密备注",
    signer_name: "甲",
    aliases: "私密别名",
    shelf_location: "秘密位置",
    identifier_value: "私有编号",
  });
  const path = `/items/${item.id}`;
  const visible = {
    id: item.id,
    media_type: "book",
    metadata: {},
    cover_id: null,
    title: item.title,
    creator: "陆川",
    original_title: "Fog",
    publisher_or_label: "文库",
    region: "TW",
    language: "中文",
    edition_note: "初版",
    release_year: 2000,
    has_signed: false,
  };
  assert.deepEqual(await visitor("/index"), { items: [] });
  assert.deepEqual(await visitor(path, 404), await visitor("/items/missing", 404));
  const shared = (await (await request("PATCH", path, publish(1, false))).json()).item;
  assert.equal(shared.visibility, "public");
  assert.equal(shared.revision, 2);
  assert.deepEqual(await visitor("/items"), { items: [visible] });
  assert.deepEqual(await visitor("/index"), { items: [visible] });
  assert.deepEqual(await visitor(path), { item: { ...visible, signatures: [] } });
  const revoked = (
    await (await request("PATCH", path, { revision: 2, visibility: "private" })).json()
  ).item;
  assert.equal(revoked.visibility, "private");
  assert.equal(revoked.revision, 3);
  assert.deepEqual(await visitor(path, 404), { error: "not_found" });
  await request("PATCH", path, publish(3, true));
  const signed = { ...visible, has_signed: true };
  assert.deepEqual(await visitor("/index"), { items: [signed] });
  assert.deepEqual(await visitor(path), {
    item: { ...signed, signatures: [{ signer_name: "甲" }] },
  });
  await request("PATCH", path, { revision: 4, visibility: "private" });
  assert.deepEqual(await visitor("/items"), { items: [] });
  assert.equal(db.prepare("SELECT is_public FROM signatures").get()?.is_public, 0);
  await request("PATCH", path, publish(5, false));
  assert.deepEqual(await visitor(path), { item: { ...visible, signatures: [] } });
});

test("visibility needs an independent, authenticated request with exact consent and current revision", async () => {
  const item = await add({ signer_name: "甲" });
  const path = `/items/${item.id}`;
  const body = publish(1, true);
  const denied = await app.request(
    `/api/admin${path}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    { DB },
  );
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("cache-control"), "no-store");
  for (const method of ["POST", "PATCH", "DELETE"]) {
    const res = await app.request(
      `/api/public${path}`,
      { method, body: JSON.stringify(body) },
      { DB },
    );
    assert.equal(res.status, 404);
  }
  for (const bad of [
    { ...body, title: "混写" },
    { ...body, confirm_public: false },
    { ...body, publish_signer: 1 },
    { ...body, publish_signer: undefined },
    { ...body, revision: 0 },
    { ...body, visibility: "private" },
    { revision: 1, visibility: "private", notes: "混写" },
  ])
    await request("PATCH", path, bad, 400);
  await request("PATCH", "/items/missing", body, 404);
  await request("PATCH", path, { revision: 1, notes: "新版" });
  const stale = await request("PATCH", path, body, 409);
  assert.deepEqual(await stale.json(), { error: "revision_conflict" });
  assert.equal(db.prepare("SELECT is_public FROM signatures").get()?.is_public, 0);
  assert.deepEqual(await visitor("/index"), { items: [] });
  await request("PATCH", path, publish(2, true));
  await request("PATCH", path, publish(3, false), 409);
  await request("PATCH", path, { revision: 2, visibility: "private" }, 409);
  assert.equal((await visitor(path)).item.has_signed, true);
});

test("legacy public signatures expose only names and withdrawal clears every grant", async () => {
  const item = await add({ signer_name: "甲" });
  const path = `/items/${item.id}`;
  db.exec(`INSERT INTO item_images(id,item_id,image_type,r2_key,thumb_r2_key)
      SELECT 'pic',id,'detail','private.webp','thumb.webp' FROM items;`);
  db.exec(`
    UPDATE items SET visibility='public', acquired_price_minor=400;
    UPDATE item_images SET is_public=1;
    UPDATE signatures SET is_public=1,inscription='秘密题词',story_note='私密故事';
    INSERT INTO signatures(id,item_id,signer_name) SELECT 'hidden',id,'保密' FROM items;
  `);
  const detail = (await visitor(path)).item;
  assert.deepEqual(detail.signatures, [{ signer_name: "甲" }]);
  assert.doesNotMatch(JSON.stringify(detail), /acquired|秘密|保密|私密|image|r2_key/);
  await request("PATCH", path, { revision: 1, visibility: "private" });
  assert.equal(db.prepare("SELECT sum(is_public) n FROM signatures").get()?.n, 0);
  assert.equal(db.prepare("SELECT is_public FROM item_images").get()?.is_public, 0);
  assert.deepEqual(await visitor(path, 404), { error: "not_found" });
});

test("anonymous clients distinguish unavailable storage from empty results", async () => {
  assert.deepEqual(await visitor("/items"), { items: [] });
  const item = await add();
  const path = `/items/${item.id}`;
  await request("PATCH", path, publish(1, true), 409);
  await request("PATCH", path, publish(1, false));
  assert.deepEqual((await visitor(path)).item.signatures, []);
  for (const endpoint of ["/api/public/items", "/api/public/index", "/api/public/items/book"]) {
    const res = await app.request(endpoint);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
});

test("six owner media use dedicated metadata and keep private fields out of public endpoints", async () => {
  for (const [media_type, metadata] of Object.entries({
    book: {},
    vinyl: { rpm: "33", has_obi: false },
    game: { platform: "Arcade" },
    figure: { character: "鲸", jan_code: "00123" },
    gacha: { variants: [{ id: "a", name: "海豚", qty: 0, secret: false }] },
    other: {},
  })) {
    const item = await add({
      media_type,
      metadata: Object.keys(metadata).length ? metadata : undefined,
      tags: ["珍藏"],
    });
    assert.equal(item.media_type, media_type);
    assert.deepEqual(item.metadata ?? {}, metadata);
    assert.deepEqual(item.tags, ["珍藏"]);
    const path = `/items/${item.id}`;
    await request("PATCH", path, { revision: 1, media_type: "book" }, 400);
    await request("PATCH", path, publish(1, false));
    const visible = (await visitor(path)).item;
    assert.equal(visible.media_type, media_type);
    assert.equal(visible.cover_id, null);
    assert.equal("tags" in visible, false);
    assert.deepEqual(
      visible.metadata,
      media_type === "figure" ? { character: "鲸" } : media_type === "gacha" ? {} : metadata,
    );
    await request("PATCH", path, { revision: 2, visibility: "private" });
    await visitor(path, 404);
    await request("DELETE", path, { revision: 3 }, 204);
  }
});

test("private series updates preserve imported metadata and reject malformed variants", async () => {
  const item = await add({ media_type: "gacha", metadata: { wave: "1" }, status: "preorder" });
  db.exec(`UPDATE items SET extra_metadata=json_set(extra_metadata,'$.archive','secret')`);
  const path = `/items/${item.id}`;
  const whale = { id: "w", name: "鲸", qty: 2, secret: false };
  for (const metadata of [
    { rpm: "45" },
    { archive: "hack" },
    { variants: [whale, whale] },
    ...[{ qty: -1 }, { qty: 1.5 }, { id: " " }, { secret: 1 }, { extra: "?" }].map((fields) => ({
      variants: [{ ...whale, ...fields }],
    })),
  ]) {
    await request("PATCH", path, { revision: 1, metadata }, 400);
  }
  const next = (
    await (
      await request("PATCH", path, {
        revision: 1,
        status: "owned",
        aliases: "海",
        metadata: { variants: [whale] },
      })
    ).json()
  ).item;
  assert.deepEqual(next.metadata, { wave: "1", variants: [whale] });
  assert.equal(next.aliases, "海");
  assert.equal(next.status, "owned");
  assert.equal(
    db.prepare("SELECT extra_metadata->>'$.archive' saved FROM items").get()?.saved,
    "secret",
  );
  await request("PATCH", path, { revision: 1, metadata: { variants: [] }, tags: ["new"] }, 409);
  assert.deepEqual((await (await request("GET", path)).json()).item, next);
});

test("batch checks owner session, each revision and visibility before changing any links", async () => {
  assert.equal((await app.request("/api/admin/batch", { method: "PATCH" })).status, 403);
  const first = await add({ tags: ["原"] });
  const second = await add({ media_type: "game" });
  const third = await add({ tags: ["原"] });
  const ids = [first, second].map(({ id, revision }) => ({ id, revision }));
  const change = { tags: ["蓝", "白"], shelf_location: "A1" };
  for (const id of [second.id, "missing"]) {
    const result = await request(
      "PATCH",
      "/batch",
      { ...change, items: [ids[0], { id, revision: 2 }] },
      409,
    );
    assert.deepEqual((await result.json()).conflicts, [{ id }]);
  }
  await request("PATCH", "/batch", { items: [ids[0], ids[0]], ...change }, 400);
  await request("PATCH", "/batch", { items: ids, ...change, title: "hack" }, 400);
  assert.deepEqual((await (await request("GET", `/items/${first.id}`)).json()).item, first);
  assert.equal(db.prepare("SELECT count(*) n FROM tags").get()?.n, 1);
  await request("PATCH", "/batch", { items: ids, ...change }, 204);
  for (const book of [first, second]) {
    const next = (await (await request("GET", `/items/${book.id}`)).json()).item;
    assert.equal(next.revision, 2);
    assert.equal(next.shelf_location, "A1");
    assert.deepEqual(next.tags.sort(), change.tags.sort());
  }
  assert.deepEqual((await (await request("GET", `/items/${third.id}`)).json()).item, third);
  db.prepare("UPDATE items SET visibility='public' WHERE id=?").run(third.id);
  await request(
    "PATCH",
    "/batch",
    {
      items: [
        { id: first.id, revision: 2 },
        { id: third.id, revision: 1 },
      ],
      tags: [],
    },
    409,
  );
  assert.equal(db.prepare("SELECT count(*) n FROM item_tags").get()?.n, 5);
});

test("only a selected, owned, unlinked cover is granted independently of the signer", async () => {
  const { id } = await add({ media_type: "vinyl", signer_name: "甲" });
  const path = `/items/${id}`;
  db.exec(`
    INSERT INTO item_images(id,item_id,image_type,r2_key,thumb_r2_key)
      SELECT 'cover',id,'cover','c','ct' FROM items;
    INSERT INTO item_images(id,item_id,image_type,r2_key,thumb_r2_key,is_public)
      SELECT 'detail',id,'detail','d','dt',1 FROM items;
    INSERT INTO items(id,media_type,title) VALUES('other','game','另一件');
    INSERT INTO item_images(id,item_id,image_type,r2_key,thumb_r2_key)
      VALUES('foreign','other','cover','f','ft');
    UPDATE signatures SET image_id='cover',inscription='保密',is_public=1;
  `);
  for (const cover_id of [null, "", false, 1, " "])
    await request("PATCH", path, { ...publish(1, false), cover_id }, 400);
  for (const cover_id of ["cover", "detail", "foreign", "missing"]) {
    const failed = await request("PATCH", path, { ...publish(1, false), cover_id }, 409);
    assert.deepEqual(await failed.json(), { error: "image_conflict" });
  }
  const failed = await request("PATCH", path, publish(1, true), 409);
  assert.deepEqual(await failed.json(), { error: "signature_conflict" });
  assert.equal(db.prepare("SELECT is_public FROM signatures").get()?.is_public, 1);
  assert.equal(
    db.prepare("SELECT is_public FROM item_images WHERE id='detail'").get()?.is_public,
    1,
  );
  await request("PATCH", path, publish(1, false));
  assert.equal(db.prepare("SELECT sum(is_public) n FROM item_images").get()?.n, 0);
  assert.equal(db.prepare("SELECT is_public FROM signatures").get()?.is_public, 0);
  await request("PATCH", path, { revision: 2, visibility: "private", cover_id: "cover" }, 400);
  await request("PATCH", path, { revision: 2, visibility: "private" });
  db.exec("UPDATE signatures SET image_id=NULL, inscription=NULL");
  await request("PATCH", path, { ...publish(3, true), cover_id: "cover" });
  assert.deepEqual(
    db
      .prepare("SELECT id FROM item_images WHERE is_public=1")
      .all()
      .map((row) => row.id),
    ["cover"],
  );
  assert.equal(db.prepare("SELECT is_public FROM signatures").get()?.is_public, 1);
  await request("PATCH", path, { revision: 4, visibility: "private" });
  assert.equal(db.prepare("SELECT sum(is_public) n FROM item_images").get()?.n, 0);
});

test("batch publication requires explicit consent and applies all revisions or none", async () => {
  const items = [
    { id: "a", revision: 1 },
    { id: "b", revision: 1 },
  ];
  db.exec(`
    INSERT INTO items(id,media_type,title) VALUES('a','vinyl','甲'),('b','game','乙'),('c','other','丙');
    INSERT INTO signatures(id,item_id,signer_name,is_public,story_note) SELECT 's'||id,id,'签名',1,'秘密' FROM items;
    INSERT INTO item_images(id,item_id,image_type,r2_key,thumb_r2_key,is_public)
      SELECT 'i'||id,id,'cover','c'||id,'t'||id,1 FROM items;
  `);
  const body = { items, visibility: "public", confirm_public: true };
  for (const bad of [
    { items, visibility: "public" },
    { ...body, confirm_public: false },
    { ...body, visibility: "private" },
    { ...body, cover_id: "ia" },
    { ...body, publish_signer: false },
    { ...body, tags: [] },
    { items, visibility: "private", shelf_location: null },
    { ...body, items: [] },
    { ...body, items: Array.from({ length: 101 }, (_, i) => ({ id: String(i), revision: 1 })) },
  ])
    await request("PATCH", "/batch", bad, 400);
  const grants = () =>
    ["signatures", "item_images"].map(
      (table) =>
        db
          .prepare(
            `SELECT group_concat(item_id ORDER BY item_id) ids FROM ${table} WHERE is_public=1`,
          )
          .get()?.ids,
    );
  const stale = await request(
    "PATCH",
    "/batch",
    { ...body, items: [items[0], { id: "b", revision: 2 }, { id: "missing", revision: 1 }] },
    409,
  );
  assert.deepEqual(await stale.json(), {
    error: "revision_conflict",
    conflicts: [{ id: "b" }, { id: "missing" }],
  });
  assert.deepEqual(grants(), ["a,b,c", "a,b,c"]);
  await request("PATCH", "/batch", body, 204);
  assert.deepEqual(grants(), ["c", "c"]);
  const published = items.map(({ id }) => ({ id, revision: 2 }));
  await request("PATCH", "/batch", { ...body, items: published }, 409);
  db.exec("UPDATE signatures SET is_public=1; UPDATE item_images SET is_public=1");
  await request(
    "PATCH",
    "/batch",
    { items: [...published, { id: "c", revision: 1 }], visibility: "private" },
    409,
  );
  assert.deepEqual(grants(), ["a,b,c", "a,b,c"]);
  await request("PATCH", "/batch", { items: published, visibility: "private" }, 204);
  assert.deepEqual(grants(), ["c", "c"]);
  assert.equal(
    db.prepare("SELECT count(*) n FROM items WHERE visibility='private' AND revision=3").get()?.n,
    2,
  );
});

test("the maximum batch publishes and withdraws all 100 items", async () => {
  const items = Array.from({ length: 100 }, (_, i) => ({ id: String(i), revision: 1 }));
  db.prepare(
    "INSERT INTO items(id,media_type,title) SELECT value->>'$.id','other','藏品' FROM json_each(?)",
  ).run(JSON.stringify(items));
  for (const visibility of ["public", "private"]) {
    const confirm_public = visibility === "public" ? true : undefined;
    await request("PATCH", "/batch", { items, visibility, confirm_public }, 204);
    for (const item of items) item.revision++;
    assert.equal(
      db
        .prepare("SELECT count(*) n FROM items WHERE visibility=? AND revision=?")
        .get(visibility, visibility === "public" ? 2 : 3)?.n,
      100,
    );
  }
});

const scanFields = {
  title: "雾港",
  identifier_value: "9780306406157",
  tags: ["雾"],
  signer_name: "甲",
};

function confirmScan(key: string, fields: Record<string, unknown> = {}) {
  return books.request(
    "/items",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify({ ...scanFields, ...fields }),
    },
    { DB },
  );
}

test("lost scan response can be retried without touching the first copy or its metadata", async () => {
  const key = crypto.randomUUID();
  assert.equal((await confirmScan(key)).status, 201);
  const before = await (await request("GET", "/items")).json();
  assert.equal(before.items.length, 1);
  assert.equal("source_ref" in before.items[0], false);
  assert.equal(db.prepare("SELECT source_ref FROM items").get()?.source_ref, `scan:${key}`);
  for (const response of [
    await confirmScan(key),
    await confirmScan(key.toUpperCase(), { title: "新名", tags: ["新标签"], signer_name: "乙" }),
  ]) {
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "scan_replayed" });
  }
  assert.deepEqual(await (await request("GET", "/items")).json(), before);
  assert.equal(db.prepare("SELECT count(*) n FROM tags").get()?.n, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM signatures").get()?.n, 1);
  assert.equal((await confirmScan(crypto.randomUUID())).status, 201);
  await add(scanFields);
  await add(scanFields);
  assert.equal(db.prepare("SELECT count(*) n FROM items").get()?.n, 4);
  assert.equal(db.prepare("SELECT count(*) n FROM items WHERE source_ref IS NULL").get()?.n, 2);
});

test("scan confirmation rejects malformed keys and client-supplied source references", async () => {
  for (const key of [
    "",
    "scan:abc",
    "00000000-0000-1000-8000-000000000000",
    "00000000-0000-4000-7000-000000000000",
    `${crypto.randomUUID()}, ${crypto.randomUUID()}`,
  ]) {
    assert.equal((await confirmScan(key)).status, 400);
  }
  assert.equal((await confirmScan(crypto.randomUUID(), { source_ref: "other" })).status, 400);
  assert.equal(db.prepare("SELECT count(*) n FROM items").get()?.n, 0);
});

test("failed dependent write rolls back the key and is never reported as a replay", async (t) => {
  const key = crypto.randomUUID();
  db.exec(
    "CREATE TRIGGER fail_signature BEFORE INSERT ON signatures BEGIN SELECT RAISE(ABORT,'test failure'); END",
  );
  t.mock.method(console, "error", () => {});
  assert.equal((await confirmScan(key)).status, 500);
  assert.equal(db.prepare("SELECT count(*) n FROM items").get()?.n, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM tags").get()?.n, 0);
  db.exec("DROP TRIGGER fail_signature");
  assert.equal((await confirmScan(key)).status, 201);
});

test("artist identifiers, credits and aliases are validated, editable vinyl metadata", async () => {
  const metadata = {
    artist_id: "discogs:42",
    artist_credit: "Night-Jar",
    artist_aliases: "夜船，墨夜",
    discogs_id: "87",
  };
  const record = await add({ media_type: "vinyl", creator: "夜舟", metadata });
  assert.deepEqual(record.metadata, metadata);
  const index = await request("GET", "/index");
  assert.deepEqual((await index.json()).items[0].metadata, metadata);
  assert.deepEqual(knownArtists([record]), [
    { name: "夜舟", id: "discogs:42", credit: "Night-Jar", aliases: "夜船，墨夜" },
  ]);
  assert.deepEqual(knownArtists([record], record.id), []);
  assert.deepEqual(publicBookFields(record).metadata, {});
  const search = createBookSearch([record]);
  for (const text of [
    "夜舟",
    "夜船",
    "墨夜",
    "NIGHT‑JAR",
    "nightjar",
    "Night Jar",
    metadata.artist_id,
  ])
    assert.deepEqual(search(text), [record]);
  for (const invalid of [
    { artist_id: "42" },
    { artist_id: "musicbrainz:42" },
    { artist_id: "wikidata:Q0" },
    { artist_id: "discogs:42\n" },
    { artist_credit: "z".repeat(301) },
    { artist_aliases: "\0" },
  ])
    await request("PATCH", `/items/${record.id}`, { revision: 1, metadata: invalid }, 400);
  await request("POST", "/items", { title: "短笛", metadata }, 400);
  for (const [i, artist_id] of [
    "wikidata:Q42",
    "musicbrainz:12345678-9abc-4000-8000-123456789abc",
    "",
  ].entries()) {
    const r = await request("PATCH", `/items/${record.id}`, {
      revision: i + 1,
      metadata: { artist_id },
    });
    assert.deepEqual((await r.json()).item.metadata, { ...metadata, artist_id });
  }
});

test("cross-brand character search and partial albums keep quantities and notes private", async () => {
  const figure = await add({
    media_type: "figure",
    metadata: {
      manufacturer: "晴天工坊",
      ip: "雾港",
      line: "精制",
      character: "小鲸",
      box_status: "已拆",
    },
  });
  const variant = { id: "first", name: "小鲸", qty: 2, secret: false, note: "一件在书桌" };
  const metadata = {
    manufacturer: "纸船",
    ip: "雾港",
    line: "海岸",
    partial_album: true,
    variants: [variant],
  };
  const series = await add({ media_type: "gacha", metadata });
  const search = createBookSearch([figure, series]);
  assert.deepEqual(search("雾港 小鲸"), [figure, series]);
  assert.deepEqual(search("纸船 海岸 小鲸"), [series]);
  assert.equal(progress(metadata.variants, metadata.partial_album), "已收 1 款（2 件）");
  assert.equal(copyBook(figure).metadata?.box_status, undefined);
  assert.deepEqual(copyBook(series).metadata?.variants, [
    { id: "first", name: "小鲸", qty: 0, secret: false },
  ]);
  assert.throws(() =>
    referenceRows([
      { media_type: "gacha", title: "海风", identifier_value: "4006381333931", metadata },
    ]),
  );
  const path = `/items/${series.id}`;
  for (const invalid of [
    { partial_album: "true" },
    { variants: [{ ...variant, note: "a".repeat(81) }] },
    { variants: [{ ...variant, note: " ", other: 2 }] },
  ]) {
    await request("PATCH", path, { revision: 1, metadata: invalid }, 400);
  }
  const full = [variant, { id: "second", name: "鲸尾", qty: 0, secret: true }];
  const updated = (
    await (
      await request("PATCH", path, {
        revision: 1,
        metadata: { variants: full, partial_album: false },
      })
    ).json()
  ).item;
  assert.deepEqual(updated.metadata, { ...metadata, variants: full, partial_album: false });
  assert.equal(progress(full, false), "常规 1/1 · 隐藏 0/1 · 合计 2 件");
  assert.deepEqual(publicBookFields(updated).metadata, { ip: "雾港" });
  await request("PATCH", path, publish(2, false));
  assert.deepEqual((await visitor(path)).item.metadata, { ip: "雾港" });
  await request("PATCH", path, { revision: 3, metadata: { variants: [] } }, 409);
});

function batchScan(
  identifier_value: string,
  key: string | null = crypto.randomUUID(),
  extra = {},
  guard = "1",
) {
  return books.request(
    "/items",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Scan-If-New": guard,
        ...(key ? { "Idempotency-Key": key } : {}),
      },
      body: JSON.stringify({ ...scanFields, identifier_value, ...extra }),
    },
    { DB },
  );
}

test("batch-only guard rejects equivalent codes across devices, without reserving a failed key", async () => {
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  const code = "036000291452";
  assert.equal((await batchScan(code, first)).status, 201);
  for (const [raw, key] of [
    [code, first],
    ["0036000291452", second],
  ] as const) {
    const conflict = await batchScan(raw, key, { tags: ["不应出现"], signer_name: "未保存" });
    assert.equal(conflict.status, 409);
    assert.deepEqual(await conflict.json(), { error: "scan_replayed" });
  }
  for (const table of ["items", "signatures", "tags", "item_tags"]) {
    assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n, 1);
  }
  // The user explicitly confirms a second copy on the individual editor.
  assert.equal((await confirmScan(second, { identifier_value: code })).status, 201);
  await add({ identifier_value: code });
  assert.equal(db.prepare("SELECT count(*) AS n FROM items").get()?.n, 3);
});

test("batch guard matches legacy UPC, padded EAN-8, ISBN-10 and JAN stored only in figure metadata", async () => {
  await add({ identifier_value: "０３６－０００ ２９１４５２" });
  assert.equal((await batchScan("0036000291452")).status, 409);
  await add({ identifier_value: "0000096385074" });
  assert.equal((await batchScan("96385074")).status, 409);
  await add({ identifier_value: "0-306-40615-2", status: "wishlist" });
  assert.equal((await batchScan("9780306406157")).status, 409);
  await add({ media_type: "figure", metadata: { jan_code: "４９０－１２３４ ５６７８９４" } });
  assert.equal((await batchScan("4901234567894")).status, 409);
  // No accidental substring or suffix match.
  await add({ identifier_value: "A-4006381333931" });
  assert.equal((await batchScan("4006381333931")).status, 201);
});

test("batch guard fails closed on malformed flags, missing scan keys and invalid or contradictory codes", async () => {
  for (const code of ["", "9780306406158", "0000000000000", "custom"]) {
    assert.equal((await batchScan(code)).status, 400);
  }
  assert.equal((await batchScan(scanFields.identifier_value, null)).status, 400);
  assert.equal(
    (await batchScan(scanFields.identifier_value, undefined, {}, "invalid")).status,
    400,
  );
  assert.equal(
    (
      await batchScan(scanFields.identifier_value, undefined, {
        media_type: "figure",
        metadata: { jan_code: "4901234567894" },
      })
    ).status,
    400,
  );
  assert.equal(db.prepare("SELECT count(*) AS n FROM items").get()?.n, 0);
});

test("owner lifecycle accepts only the details belonging to the selected state", async () => {
  const item = await add({
    status: "lent",
    lifecycle: { borrower: " 小周 ", lent_date: "2024-02-29" },
  });
  assert.deepEqual(item.lifecycle, { borrower: "小周", lent_date: "2024-02-29" });
  const path = `/items/${item.id}`;
  for (const fields of [
    { lifecycle: { borrower: "借阅人" } },
    { status: "owned", lifecycle: { borrower: "借阅人" } },
    { status: "lent", lifecycle: { lent_date: "2025-02-29" } },
    { status: "sold", lifecycle: { amount_minor: -1 } },
    { status: "sold", lifecycle: { amount_minor: 100.1 } },
    { status: "sold", lifecycle: { recipient: "赠予对象" } },
    { status: "gifted", lifecycle: { amount_minor: 0 } },
    { status: "gifted", lifecycle: { memo: "x".repeat(1001) } },
    { status: "gifted", lifecycle: { disposed_date: "2024-04-31" } },
    { status: "lent", lifecycle: null },
    { metadata: { _colophon_lifecycle_v1: { status: "lent" } } },
  ]) {
    await request("POST", "/items", { title: "无效", ...fields }, 400);
    await request("PATCH", path, { revision: 1, ...fields }, 400);
  }
  assert.deepEqual((await (await request("GET", "/items")).json()).items, [item]);
  const same = await request("PATCH", path, { revision: 1, status: "lent", title: "修改书名" });
  assert.deepEqual((await same.json()).item.lifecycle, item.lifecycle);
  const gift = { recipient: "小林", disposed_date: "2026-12-24", memo: "归乡留念" };
  const moved = (
    await (
      await request("PATCH", path, {
        revision: 2,
        status: "gifted",
        lifecycle: gift,
        aliases: "别名",
        tags: ["念"],
      })
    ).json()
  ).item;
  assert.deepEqual(moved.lifecycle, gift);
  assert.equal(moved.aliases, "别名");
  assert.equal(copyBook(moved).lifecycle, undefined);
  assert.equal(copyBook(moved).status, "owned");
  assert.equal(JSON.stringify(publicBookFields(moved)).includes("归乡留念"), false);
  const sold = (
    await (
      await request("PATCH", path, { revision: 3, status: "sold", lifecycle: { amount_minor: 0 } })
    ).json()
  ).item;
  assert.deepEqual(sold.lifecycle, { amount_minor: 0 });
  assert.doesNotMatch(
    String(db.prepare("SELECT extra_metadata FROM items").get()?.extra_metadata),
    /小林|小周|归乡留念/,
  );
});

test("loans preserve authorized photos and slot, disposal atomically revokes and detaches", async () => {
  const item = await add({ signer_name: "林风" });
  const path = `/items/${item.id}`;
  db.exec(`INSERT INTO shelf_slots(id,code,name) VALUES('s','01','东架');
    UPDATE items SET shelf_slot_id='s';
    INSERT INTO item_images(id,item_id,image_type,r2_key,thumb_r2_key)
      SELECT 'pic',id,'signature','full','thumb' FROM items;
    UPDATE signatures SET inscription='春雨',image_id='pic';`);
  await request("PATCH", path, publish(1, false));
  await request("PATCH", `${path}/grants`, {
    revision: 2,
    confirm_public: true,
    image_ids: ["pic"],
    signature_ids: [`manual:${item.id}`],
  });
  const before = await visitor(path);
  assert.equal(before.item.signatures[0].inscription, "春雨");
  const lifecycle = { borrower: "私密借阅者", lent_date: "2026-01-30" };
  await request("PATCH", path, { revision: 3, status: "lent", lifecycle, notes: "并发编辑" }, 409);
  const loan = (
    await (await request("PATCH", path, { revision: 3, status: "lent", lifecycle })).json()
  ).item;
  assert.equal(loan.status, "lent");
  assert.equal(loan.visibility, "public");
  assert.equal(loan.shelf_slot_id, "s");
  assert.deepEqual(loan.lifecycle, lifecycle);
  assert.deepEqual(await visitor(path), before);
  for (const endpoint of ["/index", "/items", path])
    assert.doesNotMatch(
      JSON.stringify(await visitor(endpoint)),
      /私密借阅者|2026-01-30|lent|borrower|lifecycle/,
    );
  await request("PATCH", path, { revision: 3, status: "gifted", lifecycle: {} }, 409);
  const returned = (
    await (await request("PATCH", path, { revision: 4, status: "owned", lifecycle: {} })).json()
  ).item;
  assert.equal(returned.lifecycle, undefined);
  assert.equal(returned.shelf_slot_id, "s");
  assert.deepEqual(await visitor(path), before);
  const sold = (
    await (
      await request("PATCH", path, {
        revision: 5,
        status: "sold",
        lifecycle: { disposed_date: "2026-04-30", amount_minor: 1080 },
      })
    ).json()
  ).item;
  assert.equal(sold.visibility, "private");
  assert.equal(sold.shelf_slot_id, null);
  assert.equal(sold.status, "sold");
  await visitor(path, 404);
  await visitor("/images/pic?size=thumb", 404);
  assert.equal(db.prepare("SELECT is_public FROM signatures").get()?.is_public, 0);
  assert.equal(db.prepare("SELECT is_public FROM item_images").get()?.is_public, 0);
  await request("PATCH", path, publish(6, false), 409);
  const second = await add();
  const items = [
    { id: item.id, revision: 6 },
    { id: second.id, revision: 1 },
  ];
  await request("PATCH", "/batch", { items, visibility: "public", confirm_public: true }, 409);
  assert.deepEqual((await visitor("/index")).items, []);
  await request("PATCH", path, { revision: 6, status: "owned" });
  await request("PATCH", path, publish(7, false));
  const fresh = (await visitor(path)).item;
  assert.equal(fresh.has_signed, false);
  assert.equal(fresh.images, undefined);
  assert.deepEqual(fresh.signatures, []);
});

test("historical copies are searchable after current copies and still block unattended duplicates", async () => {
  const identifier_value = "9780306406157";
  const current = await add({ identifier_value, status: "lent", lifecycle: { borrower: "海霞" } });
  const former = await add({
    identifier_value,
    status: "gifted",
    lifecycle: { recipient: "清风", memo: "毕业纪念" },
  });
  const index = (await (await request("GET", "/index")).json()).items;
  const lookup = createBookSearch(index);
  for (const term of ["雾港", identifier_value]) assert.deepEqual(lookup(term), [current, former]);
  assert.deepEqual(lookup("海霞"), [current]);
  assert.deepEqual(lookup("清风 毕业纪念"), [former]);
  await request("DELETE", `/items/${current.id}`, { revision: 1 }, 204);
  assert.equal((await batchScan(identifier_value)).status, 409);
  const copy = await add({ ...copyBook(former) });
  assert.equal(copy.status, "owned");
  assert.equal(copy.lifecycle, undefined);
  assert.deepEqual((await (await request("GET", `/items/${former.id}`)).json()).item, former);
});

test("purchase amounts remain outside search, copying, private catalogue, and public metadata", async () => {
  const purchase = {
    currency: "HKD",
    price_minor: 1999,
    shipping_minor: 0,
    date: "2024-02-29",
    channel: "冬日旧店",
    place: "海角街",
  };
  const row = await add({ purchase, title: "青色地图" });
  const path = `/items/${row.id}`;
  const purchaseRead = async () =>
    (await (await request("GET", `${path}/purchase`)).json()).purchase;
  assert.deepEqual(await purchaseRead(), purchase);
  for (const url of ["/export?page=0", `${path}/purchase`]) {
    const res = await app.request(`/api/admin${url}`);
    assert.equal(res.status, 403);
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
  assert.equal("purchase" in row, false);
  assert.equal("purchase" in copyBook(row), false);
  assert.equal("purchase" in publicBookFields(row), false);
  await request("PATCH", path, { revision: 1, title: "红色地图" });
  assert.deepEqual(await purchaseRead(), purchase);
  for (const invalid of [
    null,
    { currency: "USD", price_minor: 2.5 },
    { currency: "ABC" },
    { currency: "CNY", shipping_minor: -1 },
    { currency: "JPY", date: "2023-02-29" },
    { currency: "CNY", price_minor: Number.MAX_SAFE_INTEGER + 1 },
    { currency: "CNY", price: "32" },
    { currency: "CNY", place: "x".repeat(161) },
  ]) {
    await request("PATCH", path, { revision: 2, purchase: invalid }, 400);
  }
  await request("PATCH", path, { revision: 1, purchase: { currency: "JPY" } }, 409);
  assert.deepEqual(await purchaseRead(), purchase);
  await request("PATCH", path, {
    revision: 2,
    visibility: "public",
    confirm_public: true,
    publish_signer: false,
  });
  for (const url of ["/index", "/items", path]) {
    assert.doesNotMatch(
      await (await request("GET", url)).text(),
      /HKD|acquired|purchase|冬日旧店|海角街/,
    );
    const res = await app.request(`/api/public${url}`, {}, { DB });
    assert.equal(res.status, 200);
    assert.doesNotMatch(await res.text(), /HKD|acquired|purchase|冬日旧店|海角街/);
  }
  assert.deepEqual(await purchaseRead(), purchase);
  await request("PATCH", path, { revision: 3, purchase: { currency: "CNY" } }, 409);
  await request("PATCH", path, { revision: 3, visibility: "private" });
  await request("PATCH", path, {
    revision: 4,
    purchase: { currency: "CNY" },
    status: "sold",
    lifecycle: { amount_minor: 0 },
  });
  assert.deepEqual(await purchaseRead(), { currency: "CNY" });
  assert.deepEqual((await (await request("GET", path)).json()).item.lifecycle, { amount_minor: 0 });
});

test("owner export paginates records and keeps photos and signatures linked without raw data or object keys", async () => {
  const row = await add({ purchase: { currency: "JPY", price_minor: 2800 }, signer_name: "山海" });
  db.exec(`INSERT INTO shelf_slots(id,code,name,photo_r2_key) VALUES ('s1','A','展示柜','hidden-r2');
    INSERT INTO item_images(id,item_id,image_type,r2_key,thumb_r2_key) VALUES ('photo','${row.id}','cover','hidden-cover','hidden-thumb');
    INSERT INTO ingestion_drafts(id,batch_id,source_type,parsed_payload) VALUES ('draft','batch','barcode','{"title":"hidden-draft"}');
    UPDATE items SET extra_metadata='{"unrecognized":"hidden-private"}', source_ref='hidden-key';
    WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<101)
    INSERT INTO items(id,media_type,title) SELECT 'test-'||x,'book','书'||x FROM n;`);
  const data = await collectData(
    (path) => request("GET", path.slice("/api/admin".length)),
    () => {},
  );
  assert.equal(data.items.length, 102);
  assert.equal(data.shelves.length, 1);
  assert.equal(data.signatures[0]?.item_id, row.id);
  assert.equal(data.signatures[0]?.signer_name, "山海");
  assert.deepEqual(data.items.find((i) => i.id === row.id)?.purchase, {
    currency: "JPY",
    price_minor: 2800,
  });
  assert.equal(data.images[0]?.item_id, row.id);
  assert.equal(downloads(data).length, 2);
  assert.doesNotMatch(JSON.stringify(data), /hidden-|r2_key|source_ref|extra_metadata/);
  await request("GET", "/export?page=-1", undefined, 400);
  await assert.rejects(
    collectData(
      async (path) => {
        const res = await request("GET", path.slice("/api/admin".length));
        if (path.endsWith("page=0")) db.exec("UPDATE items SET revision=revision+1");
        return res;
      },
      () => {},
    ),
    /changed/,
  );
});

test("minor units round-trip without binary decimal rounding and CSV handles formulas, quotes and linebreaks", async () => {
  for (const [value, currency, units] of [
    ["19.99", "USD", 1999],
    ["0.00", "CNY", 0],
    ["17", "JPY", 17],
    ["90071992547409.91", "HKD", Number.MAX_SAFE_INTEGER],
  ] as const) {
    assert.equal(minorUnits(value, currency), units);
    assert.equal(formatAmount(units, currency), value);
  }
  for (const amount of ["1.1", "-1", "1e4", "9007199254740992"])
    assert.equal(minorUnits(amount, "JPY"), undefined);
  const item = await add({
    title: "=SUM(1,2)",
    notes: '  @危险,"示例"\n第二行',
    status: "sold",
    lifecycle: { amount_minor: 1100 },
  });
  const csv = collectionCsv({ items: [item], images: [], shelves: [], signatures: [] });
  assert.ok(csv.startsWith("\uFEFF"));
  assert.ok(csv.includes('"\'=SUM(1,2)"'));
  assert.ok(csv.includes('"\'@危险,""示例""\n第二行"'));
  assert.ok(csv.includes('"11.00"'));
});
