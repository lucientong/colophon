import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test } from "node:test";
import { app } from "../src/server/app.ts";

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

import { signatures } from "../src/server/signatures.ts";

function prepare() {
  db.exec(`INSERT INTO items(id,title,media_type) VALUES ('x','潮声','vinyl'),('y','岛屿','book');
 INSERT INTO item_images(id,item_id,image_type,r2_key,thumb_r2_key) VALUES
 ('a','x','signature','full1','thumb1'),('b','y','signature','full2','thumb2'),('c','x','detail','full3','thumb3');`);
}
const initial = {
  signer_name: "南枝",
  signed_date: "2024-02-29",
  signed_location: "书店",
  inscription: "给小岛",
  story_note: "晚春",
  image_id: "a",
  revision: 1,
};
async function call(method: string, data?: unknown, id = "", status = 200) {
  const response = await signatures.request(
    `/items/x/signatures${id ? `/${encodeURIComponent(id)}` : ""}`,
    { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) },
    { DB },
  );
  assert.equal(response.status, status);
  const text = await response.text();
  assert.doesNotMatch(text, /full1|thumb1|r2_key/);
  return JSON.parse(text);
}
test("archive writes are private and preserve unrelated signatures and photos", async () => {
  prepare();
  const created = await call("POST", initial);
  assert.equal(created.revision, 2);
  const id = created.signatures[0].id;
  assert.equal(created.signatures[0].inscription, "给小岛");
  assert.deepEqual(created.photos, [{ id: "a", caption: null }]);
  const pair = await call("POST", { ...initial, signer_name: "许岸", revision: 2 });
  assert.equal(pair.signatures.length, 2);
  await call("PATCH", { ...initial, image_id: null, revision: 3 }, id);
  const updated = await call("DELETE", { revision: 4 }, id);
  assert.equal(updated.revision, 5);
  assert.equal(updated.signatures.length, 1);
  assert.equal(updated.signatures[0].signer_name, "许岸");
  assert.equal(updated.photos.length, 1);
  assert.equal(db.prepare("SELECT is_public FROM signatures").get()?.is_public, 0);
});
test("foreign or wrong photo, invalid date, public flags and stale changes never mutate a signature", async () => {
  prepare();
  for (const image_id of ["b", "c", "unknown"])
    await call("POST", { ...initial, image_id }, "", 409);
  for (const delta of [
    { signed_date: "2025-02-29" },
    { is_public: 1 },
    { signer_name: " " },
    { story_note: undefined },
  ])
    await call("POST", { ...initial, ...delta }, "", 400);
  const created = await call("POST", initial);
  const id = created.signatures[0].id;
  await call("PATCH", { ...initial, revision: 2, image_id: "b" }, id, 409);
  await call("PATCH", { ...initial, signer_name: "其他人" }, id, 409);
  await call("DELETE", { revision: 1 }, id, 409);
  await call("DELETE", { revision: 2 }, "other", 409);
  assert.deepEqual(await call("GET"), created);
  db.exec("UPDATE items SET visibility='public' WHERE id='x'");
  await call("DELETE", { revision: 2 }, id, 409);
  assert.equal(db.prepare("SELECT count(*) AS n FROM signatures").get()?.n, 1);
});
test("only an authenticated owner can access the archive", async () => {
  for (const method of ["GET", "POST", "PATCH", "DELETE"]) {
    const result = await app.request(
      `/api/admin/items/x/signatures${["PATCH", "DELETE"].includes(method) ? "/a" : ""}`,
      { method },
    );
    assert.equal(result.status, 403);
  }
});

test("editing text preserves imported partial dates and non-signature links until separately confirmed", async () => {
  prepare();
  db.exec(
    "INSERT INTO signatures(id,item_id,signer_name,signed_date,image_id) VALUES ('legacy','x','旧名','2024-05','c')",
  );
  const edit = { ...initial, signed_date: null, image_id: null };
  const kept = await call("PATCH", edit, "legacy");
  assert.equal(kept.signatures[0].signed_date, "2024-05");
  assert.equal(kept.signatures[0].image_id, "c");
  assert.equal(kept.signatures[0].signer_name, initial.signer_name);
  await call("PATCH", { ...edit, revision: 2, image_id: "a" }, "legacy", 409);
  await call("PATCH", { ...edit, revision: 2, signed_date: "2024-05-10" }, "legacy", 409);
  await call("PATCH", { ...edit, revision: 2, replace_original_date: "true" }, "legacy", 400);
  await call(
    "PATCH",
    { ...edit, revision: 2, image_id: "b", replace_original_photo: true },
    "legacy",
    409,
  );
  assert.deepEqual(await call("GET"), kept);
  const cleared = await call(
    "PATCH",
    { ...edit, revision: 2, replace_original_date: true },
    "legacy",
  );
  assert.equal(cleared.signatures[0].signed_date, null);
  assert.equal(cleared.signatures[0].image_id, "c");
  const replaced = await call(
    "PATCH",
    { ...initial, revision: 3, replace_original_photo: true },
    "legacy",
  );
  assert.equal(replaced.signatures[0].image_id, "a");
  assert.equal(replaced.signatures[0].signed_date, initial.signed_date);
});
test("confirming an imported date replacement does not implicitly unlink an old image", async () => {
  prepare();
  db.exec(
    "INSERT INTO signatures(id,item_id,signer_name,signed_date,image_id) VALUES ('legacy','x','旧名','2025-02-29','c')",
  );
  const updated = await call(
    "PATCH",
    { ...initial, image_id: null, replace_original_date: true },
    "legacy",
  );
  assert.equal(updated.signatures[0].signed_date, initial.signed_date);
  assert.equal(updated.signatures[0].image_id, "c");
  const unlinked = await call(
    "PATCH",
    { ...initial, revision: 2, image_id: null, replace_original_photo: true },
    "legacy",
  );
  assert.equal(unlinked.signatures[0].image_id, null);
  assert.ok(db.prepare("SELECT id FROM item_images WHERE id='c'").get());
});
