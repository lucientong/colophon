import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test } from "node:test";
import { app } from "../src/server/app.ts";
import { images } from "../src/server/images.ts";
import { shelfPhotos } from "../src/server/shelf-photos.ts";
import { shelves } from "../src/server/shelves.ts";

const path = "/shelves/a/photo";
const pixel = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");
const files = new Map<string, ArrayBuffer>();
let db: DatabaseSync;
let duringPut: (key: string) => void;
let lostReply: boolean;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const file of readdirSync("migrations")
    .filter((file) => file.endsWith(".sql"))
    .sort())
    db.exec(readFileSync(`migrations/${file}`, "utf8"));
  db.exec("INSERT INTO shelf_slots(id,code,name) VALUES ('a','A01','云杉')");
  files.clear();
  duringPut = () => {};
  lostReply = false;
});
afterEach(() => db.close());
shelfPhotos.onError((_, c) => c.json({ error: "internal_error" }, 500));
const env = {
  DB: {
    prepare(sql: string) {
      const statement = db.prepare(sql);
      let args: (string | number | null)[] = [];
      return {
        bind(...values: typeof args) {
          args = values;
          return this;
        },
        async all() {
          const results = statement.all(...args);
          if (lostReply && sql.startsWith("UPDATE")) throw new Error("lost reply");
          return { results };
        },
      };
    },
  },
  PHOTOS: {
    async get(key: string) {
      const value = files.get(key);
      return value ? { body: new Blob([value]).stream() } : null;
    },
    async put(key: string, value: ArrayBuffer) {
      files.set(key, value);
      duringPut(key);
      return { key };
    },
    async delete(key: string) {
      files.delete(key);
    },
    async list() {
      return {
        objects: [...files.keys()].map((key) => ({ key, uploaded: new Date(0) })),
        truncated: false,
      };
    },
  },
};

function revision() {
  return db.prepare("SELECT updated_at FROM shelf_slots WHERE id='a'").get()?.updated_at as string;
}
function form() {
  const body = new FormData();
  body.set("revision", revision());
  for (const name of ["full", "thumb"]) body.set(name, new Blob([pixel], { type: "image/webp" }));
  return body;
}
function put(body = form()) {
  return shelfPhotos.request(path, { method: "PUT", body }, env);
}
function remove(token: unknown) {
  return shelfPhotos.request(
    path,
    {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision: token }),
    },
    env,
  );
}
function get(size: string) {
  return shelfPhotos.request(`${path}?size=${size}`, {}, env);
}

test("shelf photos stay behind admin access and never expose keys", async () => {
  for (const method of ["GET", "PUT", "DELETE"]) {
    const result = await app.request(`/api/admin${path}?size=full`, { method }, {});
    assert.equal(result.status, 403);
    assert.equal(result.headers.get("Cache-Control"), "no-store");
    assert.equal((await app.request(`/api/public${path}?size=full`, { method }, {})).status, 404);
  }
  assert.equal((await get("full")).status, 404);
  const initial = revision();
  const response = await put();
  assert.equal(response.status, 204);
  assert.equal(await response.text(), "");
  assert.notEqual(initial, revision());
  const list = await shelves.request("/shelves", {}, env);
  assert.deepEqual(await list.json(), {
    shelves: [
      {
        id: "a",
        code: "A01",
        name: "云杉",
        room: null,
        notes: null,
        revision: revision(),
        has_photo: true,
      },
    ],
  });
  for (const size of ["full", "thumb"]) {
    const photo = await get(size);
    assert.equal(photo.headers.get("Content-Type"), "image/webp");
    assert.equal(photo.headers.get("X-Content-Type-Options"), "nosniff");
    assert.deepEqual(Buffer.from(await photo.arrayBuffer()), pixel);
  }
});

test("shelf writes reject malformed uploads and invalid revisions", async () => {
  assert.equal((await get("original")).status, 400);
  const body = form();
  body.append("revision", revision());
  assert.equal((await put(body)).status, 400);
  body.set("revision", revision());
  body.set("is_public", "1");
  assert.equal((await put(body)).status, 400);
  body.delete("is_public");
  body.set("thumb", new Blob(["bad"], { type: "image/webp" }));
  assert.equal((await put(body)).status, 400);
  assert.equal((await remove(1)).status, 400);
  assert.equal(files.size, 0);
});

test("shelf derivatives enforce separate long-edge limits", async () => {
  const body = form();
  function resize(name: string, width: number) {
    const bytes = Buffer.from(pixel);
    bytes.writeUInt16LE(width, 26);
    body.set(name, new Blob([bytes], { type: "image/webp" }));
  }
  resize("full", 1601);
  assert.equal((await put(body)).status, 400);
  resize("full", 1600);
  resize("thumb", 361);
  assert.equal((await put(body)).status, 400);
  resize("thumb", 360);
  assert.equal((await put(body)).status, 204);
  for (const [size, width] of [
    ["thumb", 360],
    ["full", 1600],
  ] as const) {
    const bytes = Buffer.from(await (await get(size)).arrayBuffer());
    assert.equal(bytes.readUInt16LE(26), width);
  }
});

test("replace and remove require current revision and preserve shared references", async () => {
  assert.equal((await put()).status, 204);
  const first = revision();
  const keys = [...files.keys()];
  db.exec(
    "INSERT INTO shelf_slots(id,code,name,photo_r2_key) SELECT 'b','B01','霜叶',photo_r2_key FROM shelf_slots WHERE id='a'",
  );
  assert.equal((await put()).status, 204);
  assert.notEqual(revision(), first);
  assert.equal(files.size, 3);
  assert.equal((await remove(first)).status, 409);
  const second = revision();
  assert.equal((await remove(second)).status, 204);
  assert.notEqual(revision(), second);
  assert.deepEqual(
    [...files.keys()],
    keys.filter((key) => key.endsWith("full.webp")),
  );
  assert.equal((await get("thumb")).status, 404);
});

test("interrupted upload and concurrent edit reclaim only the uncommitted pair", async () => {
  await put();
  const keys = [...files.keys()];
  duringPut = (key) => {
    if (key.endsWith("thumb.webp")) throw new Error("interrupted");
  };
  assert.equal((await put()).status, 500);
  assert.deepEqual([...files.keys()], keys);
  duringPut = () => db.exec("UPDATE shelf_slots SET updated_at='2031-02-03 00:00:00'");
  assert.equal((await put()).status, 409);
  assert.deepEqual([...files.keys()], keys);
});

test("delayed cleanup after lost acknowledgement keeps the committed photo", async () => {
  await put();
  lostReply = true;
  assert.equal((await put()).status, 500);
  assert.equal(files.size, 4);
  const response = await images.request("/images/cleanup", { method: "POST" }, env);
  assert.deepEqual(await response.json(), { deleted: 2, cursor: null });
  assert.equal((await get("full")).status, 200);
  assert.equal((await get("thumb")).status, 200);
});
