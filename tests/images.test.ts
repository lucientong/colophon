import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test } from "node:test";
import { app } from "../src/server/app.ts";
import { books } from "../src/server/books.ts";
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

test("admin images and maintenance require Access and owner URLs are never served by the visitor API", async () => {
  for (const [method, url] of [
    ["GET", path],
    ["GET", `${path}/x?size=full`],
    ["POST", path],
    ["DELETE", `${path}/x`],
    ["PATCH", `${path}/x`],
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
    images: [{ id, image_type: "cover", caption: "新图", linked: true }],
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

test("the anonymous image route checks parent, photo, type and signature links on every read", async () => {
  const id = await add();
  const read = async (size: string, status: number) => {
    const res = await app.request(`/api/public/images/${id}?size=${size}`, {}, env);
    assert.equal(res.status, status);
    assert.equal(res.headers.get("cache-control"), "no-store");
    if (status === 200) {
      assert.equal(res.headers.get("content-type"), "image/webp");
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), pixel);
    } else assert.deepEqual(await res.json(), { error: "not_found" });
  };
  db.exec("UPDATE item_images SET is_public=1,caption='PRIVATE CAPTION'");
  await read("thumb", 404);
  db.exec("UPDATE items SET visibility='public' WHERE id='a'");
  await read("thumb", 200);
  await read("full", 200);
  await read("original", 404);
  const check = async (cover: string | null) => {
    const res = await app.request("/api/public/items/a", {}, env);
    const text = await res.text();
    assert.doesNotMatch(text, /PRIVATE|r2_key|webp/);
    assert.equal(JSON.parse(text).item.cover_id, cover);
  };
  await check(id);
  db.exec("UPDATE item_images SET is_public=0");
  await read("full", 404);
  await check(null);
  db.exec("UPDATE item_images SET image_type='detail'; UPDATE item_images SET is_public=1");
  await read("thumb", 404);
  await check(null);
  db.exec("UPDATE item_images SET image_type='cover'; UPDATE item_images SET is_public=1");
  db.prepare(
    "INSERT INTO signatures(id,item_id,signer_name,image_id,is_public) VALUES ('s','a','示例',?,1)",
  ).run(id);
  await read("thumb", 404);
  await check(null);
  db.exec("DELETE FROM signatures; UPDATE item_images SET is_public=1");
  await read("thumb", 200);
  db.exec("UPDATE items SET visibility='private'");
  await read("thumb", 404);
  await read("full", 404);
  db.exec("UPDATE items SET visibility='public'");
  await read("thumb", 404);
  await check(null);
});
test("visitor metadata is media-specific and does not serialize the archive", async () => {
  const inputs = [
    ["vinyl", { has_obi: false, color: "红色", rpm: "33", size: "12 inch" }],
    ["figure", { ip: "海岸", scale: "1/8", character: "小鲸", manufacturer: "东岸", line: "春日" }],
    ["game", { platform: "Switch", format: "实体卡" }],
    ["gacha", { ip: "小鲸", wave: "第一弹" }],
    ["other", {}],
    ["book", {}],
  ] as const;
  db.exec("DELETE FROM items");
  const insert = db.prepare(
    "INSERT INTO items(id,title,media_type,visibility,extra_metadata,notes) VALUES(?,?,?,'public',?,'PRIVATE')",
  );
  for (const [type, expected] of inputs)
    insert.run(
      type,
      type,
      type,
      JSON.stringify({
        aliases: "PRIVATE",
        variants: [{ qty: 6, name: "PRIVATE" }],
        box_status: "PRIVATE",
        discogs_id: "PRIVATE",
        artist_id: "discogs:42",
        artist_credit: "PRIVATE",
        artist_aliases: "PRIVATE",
        condition: "PRIVATE",
        jan_code: "PRIVATE",
        igdb_id: "PRIVATE",
        ...expected,
      }),
    );
  for (const path of ["/api/public/index", "/api/public/items"]) {
    const text = await (await app.request(path, {}, env)).text();
    assert.doesNotMatch(text, /PRIVATE|variants|extra_metadata|notes/);
    const data = JSON.parse(text);
    assert.equal(data.items.length, 6);
    for (const [type, expected] of inputs) {
      const row = data.items.find((item: { id: string }) => item.id === type);
      assert.equal(row.media_type, type);
      assert.deepEqual(row.metadata, expected);
      const detail = await (await app.request(`/api/public/items/${type}`, {}, env)).json();
      assert.deepEqual(detail, { item: { ...row, signatures: [] } });
    }
  }
});

test("public append is private and preserves only existing grants until explicit confirmation", async () => {
  const cover = await add();
  const ink = form(2);
  ink.set("image_type", "signature");
  assert.equal((await upload(ink)).status, 200);
  const original = (await state()).images[1]?.id;
  assert.ok(original);
  db.prepare(
    "INSERT INTO signatures(id,item_id,signer_name,story_note,image_id) VALUES ('sign','a','甲','访客可读的故事',?)",
  ).run(original);
  db.exec("UPDATE items SET visibility='public' WHERE id='a'");
  const grants = (revision: number, image_ids: string[]) =>
    books.request(
      "/items/a/grants",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          revision,
          confirm_public: true,
          image_ids,
          signature_ids: ["sign"],
        }),
      },
      env,
    );
  const detail = async () => (await app.request("/api/public/items/a", {}, env)).json();
  const view = async (id: string, size: string) =>
    (await app.request(`/api/public/images/${id}?size=${size}`, {}, env)).status;
  assert.equal((await grants(3, [cover, original])).status, 200);
  const before = await detail();
  assert.equal(before.item.cover_id, cover);
  assert.equal(before.item.signatures[0].story_note, "访客可读的故事");
  assert.equal(before.item.signatures[0].image_id, original);
  assert.equal((await upload(form(4))).status, 409);
  const data = form(4);
  data.set("image_type", "detail");
  data.set("caption", "未公开的私人记录");
  data.set("is_public", "1");
  assert.equal((await upload(data)).status, 400);
  data.delete("is_public");
  assert.equal((await upload(data)).status, 200);
  const list = await state();
  const added = list.images[2]?.id;
  assert.ok(added);
  assert.equal(list.revision, 5);
  assert.equal((await grants(4, [])).status, 409);
  assert.equal((await remove(added, 5)).status, 409);
  assert.equal((await remove(cover, 5)).status, 409);
  assert.equal((await upload(form(5, cover))).status, 409);
  assert.deepEqual(await detail(), before);
  for (const size of ["thumb", "full"]) {
    assert.equal(await view(cover, size), 200);
    assert.equal(await view(original, size), 200);
    assert.equal(await view(added, size), 404);
  }
  assert.equal((await grants(5, [cover, original, added])).status, 200);
  assert.equal(await view(added, "full"), 200);
  assert.doesNotMatch(JSON.stringify(await detail()), /未公开的私人记录/);
});

test("first private cover on a public item cannot reactivate stale detailed grants", async () => {
  db.exec(`UPDATE items SET visibility='public',extra_metadata='{"color":"绿色","_colophon_vault_v1":{"item_id":"a","revision":2,"signature_ids":["sign"],"image_ids":[]}}' WHERE id='a';
    INSERT INTO signatures(id,item_id,signer_name,story_note,is_public) VALUES ('sign','a','甲','旧记录',1)`);
  const id = await add();
  const res = await app.request("/api/public/items/a", {}, env);
  const { item } = await res.json();
  assert.equal(item.cover_id, null);
  assert.equal(item.metadata.color, "绿色");
  assert.deepEqual(item.signatures, [{ signer_name: "甲" }]);
  assert.equal((await app.request(`/api/public/images/${id}?size=full`, {}, env)).status, 404);
});

test("concurrent publication changes reject the pending private append and reclaim its uploads", async () => {
  db.exec("UPDATE items SET visibility='public' WHERE id='a'");
  afterPut = (key) => {
    if (key.endsWith("/thumb.webp")) db.exec("UPDATE items SET visibility='private' WHERE id='a'");
  };
  assert.equal((await upload()).status, 409);
  assert.equal(files.size, 0);
  assert.deepEqual(await state(), { revision: 1, images: [] });
  db.exec("UPDATE items SET visibility='public' WHERE id='a'");
  afterPut = (key) => {
    if (key.endsWith("/thumb.webp")) db.exec("UPDATE items SET revision=revision+1 WHERE id='a'");
  };
  assert.equal((await upload()).status, 409);
  assert.equal(files.size, 0);
  assert.deepEqual(await state(), { revision: 2, images: [] });
});

function assign(id: string, revision: number, image_type: string, extra = {}) {
  return images.request(
    `${path}/${id}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision, image_type, ...extra }),
    },
    env,
  );
}
test("assignments retain objects and metadata, enforce ownership, signature and revision guards", async () => {
  const first = await add();
  assert.equal((await assign(first, 2, "title_page")).status, 400);
  db.exec(
    "UPDATE items SET media_type='book',extra_metadata='{\"aliases\":\"旧名\"}' WHERE id='a'",
  );
  const detail = form(2);
  detail.set("image_type", "detail");
  detail.set("caption", "我的照片");
  assert.equal((await upload(detail)).status, 200);
  const second = (await state()).images[1]?.id;
  assert.ok(second);
  const before = [...files.keys()];
  for (const [id, revision, role, status] of [
    [second, 3, "other", 400],
    [second, 3, "cover", 409],
    [first, 2, "spine", 409],
    ["missing", 3, "detail", 404],
  ] as const)
    assert.equal((await assign(id, revision, role)).status, status);
  assert.equal((await assign(second, 3, "title_page", { is_public: 1 })).status, 400);
  db.exec("UPDATE item_images SET is_public=1");
  const changed = await assign(second, 3, "title_page");
  assert.equal(changed.status, 200);
  assert.deepEqual(await changed.json(), {
    revision: 4,
    images: [
      { id: first, caption: null, image_type: "cover" },
      { id: second, caption: "我的照片", image_type: "title_page" },
    ],
  });
  assert.equal(
    db.prepare("SELECT is_public FROM item_images WHERE id=?").get(second)?.is_public,
    0,
  );
  assert.equal((await assign(first, 4, "title_page")).status, 409);
  assert.equal(
    (
      await books.request(
        "/items/a",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ revision: 4, title: "书名" }),
        },
        env,
      )
    ).status,
    200,
  );
  assert.equal((await state()).images[1]?.image_type, "title_page");
  assert.equal((await assign(second, 5, "spine")).status, 200);
  assert.equal((await assign(first, 6, "spine")).status, 409);
  assert.equal(
    db.prepare("SELECT extra_metadata FROM items WHERE id='a'").get()?.extra_metadata,
    '{"aliases":"旧名"}',
  );
  assert.equal((await assign(first, 6, "signature")).status, 200);
  db.prepare(
    "INSERT INTO signatures(id,item_id,signer_name,image_id) VALUES ('sign','a','甲',?)",
  ).run(first);
  assert.deepEqual(await (await assign(first, 7, "cover")).json(), { error: "signature_conflict" });
  assert.equal((await state()).revision, 7);
  assert.deepEqual([...files.keys()], before);
});

test("visitor spine and title page require separate current grants and never reinterpret obi", async () => {
  db.exec("UPDATE items SET media_type='book' WHERE id='a'");
  for (const [index, type] of ["obi", "spine", "title_page"].entries()) {
    const data = form(index + 1);
    data.set("image_type", type);
    assert.equal((await upload(data)).status, 200);
  }
  const [band, spine, leaf] = (await state()).images;
  assert.ok(band && spine && leaf);
  assert.equal(band.image_type, "obi");
  const exported = await (await books.request("/export?page=0", {}, env)).json();
  assert.equal(
    exported.images.find((i: { id: string }) => i.id === leaf.id).image_type,
    "title_page",
  );
  const projection = async () =>
    (await (await app.request("/api/public/items/a", {}, env)).json()).item;
  db.exec("UPDATE items SET visibility='public' WHERE id='a'");
  assert.deepEqual(await (await assign(leaf.id, 4, "cover")).json(), { error: "public_item" });
  const grant = async (revision: number, image_ids: string[]) => {
    const response = await books.request(
      "/items/a/grants",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision, image_ids, signature_ids: [], confirm_public: true }),
      },
      env,
    );
    assert.equal(response.status, 200);
  };
  await grant(4, [spine.id, leaf.id]);
  const item = await projection();
  assert.equal(item.spine_id, spine.id);
  assert.deepEqual(
    item.images.find((i: { id: string }) => i.id === leaf.id),
    { id: leaf.id, image_type: "title_page" },
  );
  const index = async () => (await app.request("/api/public/index", {}, env)).text();
  assert.ok((await index()).includes(spine.id));
  assert.ok(!(await index()).includes(leaf.id));
  await grant(5, []);
  for (const text of [await index(), JSON.stringify(await projection())]) {
    assert.ok(!text.includes(leaf.id) && !text.includes(spine.id) && !text.includes("_colophon"));
  }
});
