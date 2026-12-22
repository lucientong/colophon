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
    { title: "书", media_type: "book" },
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

test("do not expose non-books or alter a published book", async () => {
  db.exec(`INSERT INTO items(id,media_type,title,visibility) VALUES
    ('game','game','游戏','private'),('book','book','已发布','public')`);
  const items = (await (await request("GET", "/items")).json()).items as Book[];
  assert.equal(items.length, 1);
  assert.equal(items[0]?.signer_editable, false);
  await request("GET", "/items/game", undefined, 404);
  for (const method of ["PATCH", "DELETE"]) {
    const body = method === "PATCH" ? { revision: 1, title: "修改" } : { revision: 1 };
    await request(method, "/items/game", body, 404);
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
