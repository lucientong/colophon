import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test } from "node:test";
import { app } from "../src/server/app.ts";
import { books } from "../src/server/books.ts";
import { publicBooks } from "../src/server/public-books.ts";
import { shelves } from "../src/server/shelves.ts";
import type { Book } from "../src/shared/books.ts";
import { createBookSearch } from "../src/shared/search.ts";
import type { Shelf } from "../src/shared/shelves.ts";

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
  const response = await shelves.request(
    path,
    { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    { DB },
  );
  assert.equal(response.status, status, `${method} ${path}`);
  return response;
}
const details = { code: "R-07", name: "雾港北架", room: "阅览间", notes: "内侧" };
async function add(code = details.code): Promise<Shelf> {
  return (await (await request("POST", "/shelves", { ...details, code }, 201)).json()).shelf;
}
const items = [
  { id: "a", revision: 1 },
  { id: "b", revision: 1 },
];
function seed() {
  db.exec(`INSERT INTO items(id,title,media_type,visibility,shelf_location) VALUES
 ('a','图鉴','book','public','旧位置'),('b','星云','vinyl','private',NULL)`);
}
const assign = (slot_id: string | null, rows = items, status = 204) =>
  request("POST", "/shelves/assign", { items: rows, slot_id }, status);

test("only the owner can access shelves and assignments", async () => {
  for (const [method, path] of [
    ["GET", ""],
    ["POST", ""],
    ["PATCH", "/s"],
    ["DELETE", "/s"],
    ["POST", "/assign"],
  ] as const) {
    const response = await app.request(`/api/admin/shelves${path}`, { method });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
  }
});

test("strict shelf fields, duplicate codes and monotonic optimistic revisions", async () => {
  for (const patch of [
    { code: " " },
    { code: "A".repeat(41) },
    { name: "" },
    { name: "a".repeat(101) },
    { room: 1 },
    { room: "a".repeat(101) },
    { notes: "a".repeat(1001) },
    { notes: "a\0" },
    { photo_r2_key: "bad" },
  ]) {
    await request("POST", "/shelves", { ...details, ...patch }, 400);
  }
  const first = await add(" R-07 ");
  assert.deepEqual(first, { ...details, id: first.id, revision: first.revision, has_photo: false });
  assert.deepEqual(await (await request("POST", "/shelves", details, 409)).json(), {
    error: "code_conflict",
  });
  await add("R-08");
  const path = `/shelves/${first.id}`;
  const duplicate = { ...details, code: "R-08", revision: first.revision };
  assert.deepEqual(await (await request("PATCH", path, duplicate, 409)).json(), {
    error: "code_conflict",
  });
  const updated = await request("PATCH", path, {
    code: first.code,
    name: "月影",
    revision: first.revision,
  });
  assert.equal((await updated.json()).shelf.room, first.room);
  const revision = "2099-01-01 00:00:00.999";
  db.prepare("UPDATE shelf_slots SET updated_at=? WHERE id=?").run(revision, first.id);
  const change = { ...details, room: null, notes: " ", revision };
  const edited = (await (await request("PATCH", path, change)).json()).shelf;
  assert.deepEqual(edited, {
    ...first,
    room: null,
    notes: null,
    revision: "2099-01-01 00:00:01.000",
  });
  assert.deepEqual(await (await request("PATCH", path, change, 409)).json(), {
    error: "revision_conflict",
  });
  assert.deepEqual((await (await request("GET", "/shelves")).json()).shelves[0], edited);
});

test("private and public items move atomically, preserving manual locations and public responses", async () => {
  seed();
  const slot = await add();
  const guest = async () =>
    Promise.all(
      ["/items", "/index", "/items/a"].map(async (path) =>
        (await publicBooks.request(path, {}, { DB })).text(),
      ),
    );
  const before = await guest();
  for (const response of before) {
    assert.match(response, /图鉴/);
    assert.doesNotMatch(response, /shelf|旧位置/);
  }
  await assign(slot.id);
  assert.deepEqual(await guest(), before);
  for (const path of ["/items", "/index", "/items/a"]) {
    const data = await (await books.request(path, {}, { DB })).json();
    const rows: Book[] = data.items ?? [data.item];
    const search = createBookSearch(rows);
    for (const query of ["R-07", "雾港北架"]) assert.deepEqual(search(query), rows);
    for (const row of rows) {
      assert.equal(row.shelf_slot_id, slot.id);
      assert.equal(row.revision, 2);
      assert.equal(row.shelf_location, row.id === "a" ? "旧位置" : null);
    }
  }
  const other = await add("R-09");
  const current = items.map((item) => ({ ...item, revision: 2 }));
  await assign(
    other.id,
    [
      { id: "a", revision: 2 },
      { id: "b", revision: 1 },
    ],
    409,
  );
  await assign("missing", current, 409);
  await assign(other.id, current);
  await assign(
    null,
    current.map((item) => ({ ...item, revision: 3 })),
  );
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM items WHERE shelf_slot_id IS NULL AND revision=4").get()
      ?.n,
    2,
  );
});

test("stale or photographed shelves cannot detach items, deletion advances every revision", async () => {
  seed();
  const slot = await add();
  await assign(slot.id);
  const path = `/shelves/${slot.id}`;
  await request("DELETE", path, { revision: "stale" }, 409);
  db.exec("UPDATE shelf_slots SET thumb_r2_key='private-key'");
  const list = await (await request("GET", "/shelves")).json();
  assert.deepEqual(list.shelves, [{ ...slot, has_photo: true }]);
  const token = { revision: slot.revision };
  assert.deepEqual(await (await request("DELETE", path, token, 409)).json(), {
    error: "photo_conflict",
  });
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM items WHERE shelf_slot_id=? AND revision=2").get(slot.id)
      ?.n,
    2,
  );
  db.exec("UPDATE shelf_slots SET thumb_r2_key=NULL");
  await request("DELETE", path, token, 204);
  await request("DELETE", path, token, 404);
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM items WHERE shelf_slot_id IS NULL AND revision=3").get()
      ?.n,
    2,
  );
  assert.equal(
    db.prepare("SELECT shelf_location FROM items WHERE id='a'").get()?.shelf_location,
    "旧位置",
  );
});

test("assign accepts 100 unique items, rejects malformed and incomplete batches", async () => {
  const rows = Array.from({ length: 100 }, (_, id) => ({ id: String(id), revision: 1 }));
  const insert = db.prepare("INSERT INTO items(id,title,media_type) VALUES(?,'图鉴','book')");
  for (const row of rows) insert.run(row.id);
  for (const bad of [
    [],
    [...rows, items[0]],
    [rows[0], rows[0]],
    [{ id: "0", revision: 0 }],
    [{ id: "0", revision: 1, visibility: "public" }],
  ]) {
    await request("POST", "/shelves/assign", { items: bad, slot_id: null }, 400);
  }
  const slot = await add();
  await assign(
    slot.id,
    [
      { id: "0", revision: 1 },
      { id: "gone", revision: 1 },
    ],
    409,
  );
  await assign(slot.id, rows);
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM items WHERE shelf_slot_id=? AND revision=2").get(slot.id)
      ?.n,
    100,
  );
});

test("private disposals clear shelf links and cannot be assigned in a mixed batch", async () => {
  seed();
  const slot = await add();
  await assign(slot.id);
  const patch = await books.request(
    "/items/b",
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        revision: 2,
        title: "已赠出",
        status: "gifted",
        lifecycle: { recipient: "旧友" },
      }),
    },
    { DB },
  );
  assert.equal(patch.status, 200);
  const item = (await patch.json()).item;
  assert.equal(item.shelf_slot_id, null);
  const next = await add("A-2");
  await assign(
    next.id,
    [
      { id: "a", revision: 2 },
      { id: "b", revision: 3 },
    ],
    409,
  );
  assert.equal(
    db.prepare("SELECT shelf_slot_id FROM items WHERE id='a'").get()?.shelf_slot_id,
    slot.id,
  );
  assert.equal(
    db.prepare("SELECT shelf_slot_id FROM items WHERE id='b'").get()?.shelf_slot_id,
    null,
  );
});

test("moving a lent item or deleting its slot keeps live grants and drops stale grants", async () => {
  seed();
  const slot = await add();
  db.exec(`INSERT INTO item_images(id,item_id,image_type,r2_key,thumb_r2_key) VALUES('p','a','detail','k','t');
    UPDATE items SET extra_metadata='{"_colophon_lifecycle_v1":{"status":"lent","borrower":"私有信息"}}' WHERE id='a'`);
  const published = await books.request(
    "/items/a/grants",
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        revision: 1,
        confirm_public: true,
        image_ids: ["p"],
        signature_ids: [],
      }),
    },
    { DB },
  );
  assert.equal(published.status, 200);
  const visitor = async () =>
    (await (await publicBooks.request("/items/a", {}, { DB })).json()).item;
  const visible = await visitor();
  assert.equal(visible.images[0].id, "p");
  assert.doesNotMatch(JSON.stringify(visible), /私有信息|lent|borrower/);
  await assign(slot.id, [{ id: "a", revision: 2 }]);
  assert.deepEqual(await visitor(), visible);
  await request("DELETE", `/shelves/${slot.id}`, { revision: slot.revision }, 204);
  assert.deepEqual(await visitor(), visible);
  db.exec(
    "UPDATE items SET extra_metadata=json_set(extra_metadata,'$._colophon_vault_v1.revision',5) WHERE id='a'",
  );
  assert.equal((await visitor()).images, undefined);
  const newSlot = await add("B-3");
  await assign(newSlot.id, [{ id: "a", revision: 4 }]);
  assert.equal((await visitor()).images, undefined);
});
