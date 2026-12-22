import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test } from "node:test";
import { app } from "../src/server/app.ts";
import { books } from "../src/server/books.ts";
import { type Book, normalizeIdentifier, parseIdentifier } from "../src/shared/books.ts";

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
    { title: "书", status: "lent" },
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

test("images or protected signatures block publishing without partial changes; withdrawal still works", async () => {
  const item = await add({ signer_name: "甲" });
  const path = `/items/${item.id}`;
  db.exec("UPDATE signatures SET inscription='秘密题词'");
  for (const grant of [true, false]) {
    const res = await request("PATCH", path, publish(1, grant), 409);
    assert.deepEqual(await res.json(), { error: "signature_conflict" });
  }
  db.exec(`
    UPDATE signatures SET inscription=NULL;
    INSERT INTO item_images(id,item_id,image_type,r2_key,thumb_r2_key)
      SELECT 'pic',id,'detail','private.webp','thumb.webp' FROM items;
  `);
  assert.equal((await (await request("GET", path)).json()).item.has_images, true);
  const res = await request("PATCH", path, publish(1, true), 409);
  assert.deepEqual(await res.json(), { error: "image_conflict" });
  assert.equal(db.prepare("SELECT is_public FROM signatures").get()?.is_public, 0);
  assert.deepEqual(await visitor("/items"), { items: [] });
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

test("only books are published, anonymous clients distinguish unavailable storage from empty results", async () => {
  db.exec(
    "INSERT INTO items(id,media_type,title,visibility) VALUES ('vinyl','vinyl','其他','public')",
  );
  assert.deepEqual(await visitor("/items"), { items: [] });
  assert.deepEqual(await visitor("/items/vinyl", 404), { error: "not_found" });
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
    if (media_type !== "book")
      await request(
        "PATCH",
        path,
        { revision: 1, visibility: "public", confirm_public: true, publish_signer: false },
        409,
      );
    await visitor(path, 404);
    await request("DELETE", path, { revision: 1 }, 204);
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
