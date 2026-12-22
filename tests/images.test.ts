import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test } from "node:test";
import { app } from "../src/server/app.ts";
import { images } from "../src/server/images.ts";
import type { ImageList } from "../src/shared/private-images.ts";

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
const files = new Map<string, ArrayBuffer>();
let afterPut: (key: string) => void;
let blockDelete = false;
let lostReply = false;
const env = {
  DB: {
    ...DB,
    async batch(statements: Parameters<typeof DB.batch>[0]) {
      const result = await DB.batch(statements);
      if (lostReply && statements.length === 4) throw new Error("lost reply");
      return result;
    },
  },
  PHOTOS: {
    async put(key: string, value: ArrayBuffer) {
      files.set(key, value);
      afterPut(key);
      return { key };
    },
    async get(key: string) {
      const value = files.get(key);
      return value ? { body: new Blob([value]).stream() } : null;
    },
    async delete(key: string) {
      if (blockDelete) throw new Error("unavailable");
      files.delete(key);
    },
    async list() {
      return {
        objects: [...files.keys()].map((key) => ({
          key,
          uploaded: key === recent ? new Date() : new Date(0),
        })),
        truncated: false,
      };
    },
  },
};
const recent = `item-images/v1/${crypto.randomUUID()}/thumb.webp`;
beforeEach(() => {
  db.exec("INSERT INTO items (id,media_type,title) VALUES ('a','vinyl','甲'),('b','game','乙')");
  files.clear();
  afterPut = () => {};
  blockDelete = false;
  lostReply = false;
});
images.onError((_, c) => c.json({ error: "internal_error" }, 500));
const path = "/items/a/images";
const pixel = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");
function file(bytes: Uint8Array = pixel) {
  return new Blob([new Uint8Array(bytes)], { type: "image/webp" });
}
function form(revision = 1, target?: string) {
  const data = new FormData();
  data.set("image_type", "cover");
  data.set("revision", String(revision));
  if (target) data.set("replace_id", target);
  data.set("full", file());
  data.set("thumb", file());
  return data;
}
function upload(body = form(), url = path) {
  return images.request(url, { method: "POST", body }, env);
}
function remove(id: string, revision: number, url = path) {
  return images.request(
    `${url}/${id}`,
    {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision }),
    },
    env,
  );
}
async function state() {
  const response = await images.request(path, {}, env);
  return (await response.json()) as ImageList;
}
async function add() {
  const res = await upload();
  assert.equal(res.status, 200);
  const record = await state();
  assert.deepEqual(await res.json(), record);
  const id = record.images[0]?.id;
  assert.ok(id);
  assert.deepEqual(record, { revision: 2, images: [{ id, image_type: "cover", caption: null }] });
  assert.equal(files.size, 2);
  return id;
}

test("admin images and maintenance require Access and no public image route exists", async () => {
  for (const [method, url] of [
    ["GET", path],
    ["GET", `${path}/x?size=full`],
    ["POST", path],
    ["DELETE", `${path}/x`],
    ["POST", "/images/cleanup"],
  ] as const) {
    const res = await app.request(`/api/admin${url}`, { method });
    assert.equal(res.status, 403);
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
  assert.equal((await app.request(`/api/public${path}/x?size=thumb`)).status, 404);
});

test("reject extra keys, duplicate fields, invalid WebP and oversized derivatives", async () => {
  const wide = Buffer.from(pixel);
  wide.writeUInt16LE(1001, 26);
  const metadata = Buffer.concat([pixel, Buffer.from("EXIF0000")]);
  metadata.writeUInt32LE(metadata.length - 8, 4);
  const bad = Buffer.from(pixel);
  bad[23] = 0;
  for (const [key, value] of [
    ["r2_key", "other"],
    ["caption", "x".repeat(501)],
    ["thumb", file(wide)],
    ["full", file(wide)],
    ["thumb", file(metadata)],
    ["full", file(bad)],
    ["thumb", file(new Uint8Array(524289))],
    ["full", file(new Uint8Array(4194305))],
    ["revision", "1.5"],
  ] as const) {
    const data = form();
    data.set(key, value);
    assert.equal((await upload(data)).status, 400, key);
  }
  const data = form();
  data.append("thumb", file());
  assert.equal((await upload(data)).status, 400);
  assert.equal(files.size, 0);
});

test("ownership, unique cover, private state, read and delete", async () => {
  const id = await add();
  const second = "/items/b/images";
  for (const size of ["thumb", "full"]) {
    const res = await images.request(`${path}/${id}?size=${size}`, {}, env);
    assert.equal(res.headers.get("content-type"), "image/webp");
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), pixel);
    assert.equal((await images.request(`${second}/${id}?size=${size}`, {}, env)).status, 404);
  }
  assert.equal((await upload(form(2))).status, 409);
  assert.equal((await upload(form(1, id), second)).status, 404);
  assert.equal((await remove(id, 1, second)).status, 404);
  assert.equal((await remove(id, 1)).status, 409);
  db.exec("UPDATE items SET visibility='public'");
  assert.equal((await remove(id, 2)).status, 409);
  assert.equal((await upload(form(2, id))).status, 409);
  db.exec("UPDATE items SET visibility='private'");
  assert.deepEqual(await (await remove(id, 2)).json(), { revision: 3, images: [] });
  assert.equal(files.size, 0);
});
test("replacement keeps signature intact, resets grant and only deletes obsolete objects", async () => {
  const id = await add();
  db.prepare("INSERT INTO signatures(id,item_id,signer_name,image_id) VALUES ('s','a','甲',?)").run(
    id,
  );
  db.exec("UPDATE item_images SET is_public=1");
  assert.deepEqual(await (await remove(id, 2)).json(), { error: "signature_conflict" });
  const old = [...files.keys()];
  const body = form(2, id);
  body.set("caption", "新图");
  assert.deepEqual(await (await upload(body)).json(), {
    revision: 3,
    images: [{ id, image_type: "cover", caption: "新图" }],
  });
  assert.equal(db.prepare("SELECT image_id FROM signatures").get()?.image_id, id);
  assert.equal(db.prepare("SELECT is_public FROM item_images").get()?.is_public, 0);
  assert.ok(old.every((key) => !files.has(key)));
  assert.equal(files.size, 2);
});
for (const failure of ["interrupted", "race", "rollback"]) {
  test(`${failure} preserves original and reclaims both candidate objects`, async () => {
    const id = await add();
    const old = [...files.keys()];
    afterPut = (key) => {
      if (!key.endsWith("/thumb.webp")) return;
      if (failure === "interrupted") throw new Error("write interrupted");
      if (failure === "race") db.exec("UPDATE items SET revision=revision+1 WHERE id='a'");
      if (failure === "rollback")
        db.exec(
          "CREATE TRIGGER fail BEFORE UPDATE ON items BEGIN SELECT RAISE(ABORT,'failed'); END",
        );
    };
    assert.equal((await upload(form(2, id))).status, failure === "race" ? 409 : 500);
    if (failure === "rollback") {
      // A thrown batch has unknown commit status to the caller. A fresh
      // candidate must survive until the sweep sees the final database state.
      assert.equal(files.size, 4);
      assert.deepEqual(
        await (await images.request("/images/cleanup", { method: "POST" }, env)).json(),
        { deleted: 2, cursor: null },
      );
    }
    assert.deepEqual([...files.keys()], old);
    assert.equal(db.prepare("SELECT r2_key FROM item_images").get()?.r2_key, old[0]);
    assert.equal((await state()).revision, failure === "race" ? 3 : 2);
  });
}
test("lost commit response does not erase current objects", async () => {
  lostReply = true;
  assert.equal((await upload()).status, 500);
  assert.equal((await state()).revision, 2);
  assert.equal(files.size, 2);
});
test("sweep retries cleanup and skips recent, referenced and unrelated objects", async () => {
  const id = await add();
  const [key, orphan] = files.keys();
  assert.ok(key && orphan);
  blockDelete = true;
  assert.equal((await upload(form(2, id))).status, 200);
  assert.equal(files.size, 4);
  blockDelete = false;
  db.prepare("INSERT INTO shelf_slots(id,code,name,photo_r2_key) VALUES ('s','s','slot',?)").run(
    key,
  );
  files.set(recent, new ArrayBuffer(0));
  files.set("item-images/v1/unmanaged", new ArrayBuffer(0));
  assert.deepEqual(
    await (await images.request("/images/cleanup", { method: "POST" }, env)).json(),
    { deleted: 1, cursor: null },
  );
  assert.equal(files.size, 5);
  assert.ok(!files.has(orphan));
});

test("batch committing after timeout keeps its new versions through the delayed sweep", async () => {
  const id = await add();
  const old = [...files.keys()];
  let pending: Parameters<typeof DB.batch>[0] = [];
  const timeout = {
    ...env,
    DB: {
      ...DB,
      async batch(statements: Parameters<typeof DB.batch>[0]) {
        if (statements.length !== 4) return DB.batch(statements);
        pending = statements;
        throw new Error("timeout");
      },
    },
  };
  const result = await images.request(path, { method: "POST", body: form(2, id) }, timeout);
  assert.equal(result.status, 500);
  assert.equal(files.size, 4);
  assert.equal((await state()).revision, 2);
  await DB.batch(pending);
  assert.equal((await state()).revision, 3);
  assert.deepEqual(
    await (await images.request("/images/cleanup", { method: "POST" }, env)).json(),
    { deleted: 2, cursor: null },
  );
  assert.ok(old.every((key) => !files.has(key)));
  assert.equal(files.size, 2);
});

test("delete survives bucket outage and retries without removing another item's objects", async () => {
  const id = await add();
  const old = [...files.keys()];
  assert.equal((await upload(form(), "/items/b/images")).status, 200);
  blockDelete = true;
  assert.equal((await remove(id, 2)).status, 200);
  assert.deepEqual(await state(), { revision: 3, images: [] });
  assert.equal(files.size, 4);
  blockDelete = false;
  assert.deepEqual(
    await (await images.request("/images/cleanup", { method: "POST" }, env)).json(),
    { deleted: 2, cursor: null },
  );
  assert.ok(old.every((key) => !files.has(key)));
  assert.equal(files.size, 2);
});
