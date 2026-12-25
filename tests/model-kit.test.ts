import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test } from "node:test";
import { app } from "../src/server/app.ts";
import { books } from "../src/server/books.ts";
import type { Book } from "../src/shared/books.ts";

import { isKitBacklog } from "../src/shared/media.ts";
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

async function visitor(path: string, status = 200) {
  const res = await app.request(`/api/public${path}`, {}, { DB });
  assert.equal(res.status, status, path);
  assert.equal(res.headers.get("cache-control"), "no-store");
  return res.json();
}

const display = {
  series: "星港",
  subject: "苍穹 01",
  manufacturer: "潮声",
  grade: "HG",
  scale: "1/144",
};
const kit = { title: "星港 01", media_type: "model_kit", identifier_value: "4901234567894" };
const metadata = {
  ...display,
  build_status: "sealed",
  techniques: ["panel_lining", "decals", "matte", "painting", "modification"],
};

async function create(fields: Record<string, unknown> = {}): Promise<Book> {
  const response = await request("POST", "/items", { ...kit, metadata, ...fields }, 201);
  return (await response.json()).item;
}

test("kit metadata is typed, deduplicated and restricted to owned kits for build data", async () => {
  for (const invalid of [
    { build_status: "constructor" },
    { build_status: "done" },
    { build_status: 1 },
    { techniques: ["unknown"] },
    { techniques: ["matte", "matte"] },
    { techniques: "painting" },
    { techniques: null },
    { jan_code: kit.identifier_value },
    { subject: 42 },
    { scale: "x".repeat(201) },
  ])
    await request("POST", "/items", { ...kit, metadata: invalid }, 400);
  await request(
    "POST",
    "/items",
    { ...kit, media_type: "figure", metadata: { build_status: "opened" } },
    400,
  );
  for (const status of ["preorder", "wishlist"]) {
    for (const invalid of [{ build_status: "sealed" }, { techniques: ["matte"] }]) {
      await request("POST", "/items", { ...kit, status, metadata: invalid }, 400);
    }
    const item = await create({ status, metadata: display });
    assert.equal(isKitBacklog(item), false);
    await request(
      "PATCH",
      `/items/${item.id}`,
      { revision: 1, metadata: { build_status: "opened" } },
      400,
    );
  }
  const blank = await create({ metadata: undefined });
  assert.equal(isKitBacklog(blank), false);
});

test("partial edits validate the resulting kit state and allow clearing progress in the same revision", async () => {
  const item = await create();
  assert.deepEqual(item.metadata, metadata);
  assert.ok(isKitBacklog(item));
  const path = `/items/${item.id}`;
  for (const patch of [
    { status: "wishlist" },
    { status: "preorder", metadata: { build_status: null } },
    { status: "wishlist", metadata: { techniques: [] } },
    { metadata: { techniques: ["painting", "painting"] } },
  ]) {
    await request("PATCH", path, { revision: 1, ...patch }, 400);
  }
  const clear = await request("PATCH", path, {
    revision: 1,
    status: "preorder",
    metadata: { build_status: null, techniques: [] },
  });
  const cleared = (await clear.json()).item;
  assert.deepEqual(cleared.metadata, { ...display, techniques: [] });
  assert.equal(cleared.revision, 2);
  assert.equal(
    db.prepare("SELECT json_type(extra_metadata,'$.build_status') AS progress FROM items").get()
      ?.progress,
    null,
  );
  let revision = 2;
  for (const build_status of ["opened", "in_progress", "completed"]) {
    const response = await request("PATCH", path, {
      revision,
      status: "owned",
      metadata: { build_status },
    });
    const changed = (await response.json()).item;
    assert.equal(changed.metadata.build_status, build_status);
    assert.equal(isKitBacklog(changed), build_status === "opened");
    revision++;
  }
});

test("JAN copies rank ahead of the same subject in other grades, regardless of kit title", async () => {
  const first = await create();
  const copy = await create({ identifier_value: "４９０－１２３４５６７８９４" });
  const related = await create({
    title: "精制版",
    identifier_value: null,
    metadata: { subject: "苍穹０１", grade: "MG" },
  });
  const unrelated = await create({ identifier_value: null, metadata: { subject: "苍穹02" } });
  const search = createBookSearch([unrelated, related, first, copy]);
  assert.deepEqual(search(kit.identifier_value), [first, copy, related]);
  assert.deepEqual(search("潮声 HG 1/144"), [first, copy]);
  assert.deepEqual(search("未拆盒 涂装"), [first, copy]);
});

test("batch edits preserve private kit progress and publication exposes only display metadata", async () => {
  const item = await create({ notes: "private-note", signer_name: "private-signer" });
  const path = `/items/${item.id}`;
  const items = [{ id: item.id, revision: 1 }];
  await request(
    "PATCH",
    "/batch",
    { items, tags: ["private-tag"], shelf_location: "private-shelf" },
    204,
  );
  const response = await request("GET", path);
  const owner = (await response.json()).item;
  assert.deepEqual(owner.metadata, metadata);
  assert.deepEqual(owner.tags, ["private-tag"]);
  assert.equal(owner.shelf_location, "private-shelf");
  await request("PATCH", "/batch", { items, visibility: "public", confirm_public: true }, 409);
  assert.deepEqual(await visitor("/index"), { items: [] });
  await request(
    "PATCH",
    "/batch",
    { items: [{ id: item.id, revision: 2 }], visibility: "public", confirm_public: true },
    204,
  );
  for (const url of ["/index", "/items", path]) {
    const result = await visitor(url);
    assert.deepEqual((result.item ?? result.items[0]).metadata, display);
    assert.doesNotMatch(
      JSON.stringify(result),
      /private-|identifier|4901234567894|build_status|techniques|sealed|painting/,
    );
  }
  await request("PATCH", path, { revision: 3, visibility: "private" });
  await visitor(path, 404);
  const republished = await request("PATCH", path, {
    revision: 4,
    visibility: "public",
    confirm_public: true,
    publish_signer: false,
  });
  assert.deepEqual((await republished.json()).item.metadata, metadata);
  assert.deepEqual((await visitor(path)).item.metadata, display);
});

test("only a chosen kit display style is public, with reset independent of progress", async () => {
  for (const style of ["sealed", "completed", 1, "__proto__"]) {
    await request("POST", "/items", { ...kit, metadata: { display_style: style } }, 400);
  }
  await request(
    "POST",
    "/items",
    { ...kit, media_type: "figure", metadata: { display_style: "case" } },
    400,
  );
  const item = await create({ metadata: { ...metadata, display_style: "case" } });
  const path = `/items/${item.id}`;
  const publish = { visibility: "public", confirm_public: true, publish_signer: false };
  await request("PATCH", path, { revision: 1, ...publish });
  assert.deepEqual((await visitor(path)).item.metadata, { ...display, display_style: "case" });
  await request("PATCH", path, { revision: 2, visibility: "private" });
  await request("PATCH", path, { revision: 3, metadata: { display_style: "box" } });
  assert.equal((await (await request("GET", path)).json()).item.metadata.display_style, "box");
  await request("PATCH", path, { revision: 4, metadata: { display_style: null } });
  await request("PATCH", path, { revision: 5, ...publish });
  assert.deepEqual((await visitor("/index")).items[0].metadata, display);
});

test("a loan or disposal preserves model detail without counting the box as backlog", async () => {
  const item = await create();
  assert.equal(isKitBacklog(item), true);
  let current = item;
  for (const status of ["lent", "owned", "sold", "gifted"]) {
    const res = await request("PATCH", `/items/${item.id}`, {
      revision: current.revision,
      status,
      lifecycle: {},
    });
    current = (await res.json()).item;
    assert.equal(current.status, status);
    assert.deepEqual(current.metadata, item.metadata);
    assert.equal(isKitBacklog(current), status === "owned");
  }
});

test("set numbers and barcodes rank the same boxes before the rest of the theme", async () => {
  const spec = { kit_type: "lego", set_number: "10316", manufacturer: "LEGO", piece_count: 6167 };
  const first = await create({ metadata: { ...spec, series: "山谷", build_status: "opened" } });
  const second = await create({
    identifier_value: null,
    metadata: { ...spec, build_status: "completed" },
  });
  const related = await create({
    identifier_value: null,
    metadata: { ...spec, set_number: "10317", series: "山谷" },
  });
  const unrelated = await create({ identifier_value: null, metadata: { series: "山谷" } });
  const search = createBookSearch([unrelated, related, first, second]);
  for (const query of [kit.identifier_value, "１０３１６"])
    assert.deepEqual(search(query), [first, second, related]);
  assert.deepEqual(search("乐高 山谷"), [related, first]);
  assert.equal(isKitBacklog(first), true);
  assert.equal(isKitBacklog(second), false);
  await request(
    "PATCH",
    "/batch",
    { items: [{ id: first.id, revision: 1 }], visibility: "public", confirm_public: true },
    204,
  );
  assert.deepEqual((await visitor("/index")).items[0].metadata, { ...spec, series: "山谷" });
});

test("only validated subtype specifications are accepted and switching removes stale keys", async () => {
  for (const invalid of [
    { kit_type: "unknown" },
    { kit_type: "lego", set_number: 10316 },
    { kit_type: "lego", set_number: "private text" },
    { kit_type: "lego", piece_count: -3 },
    { kit_type: "lego", piece_count: 1.5 },
    { kit_type: "lego", piece_count: "20" },
    { kit_type: "lego", grade: "HG" },
    { kit_type: "plastic_model", piece_count: 12 },
  ])
    await request("POST", "/items", { ...kit, metadata: invalid }, 400);
  const first = await create();
  const path = `/items/${first.id}`;
  const brick = { kit_type: "lego", set_number: "00018-1", piece_count: 300 };
  await request("PATCH", path, { revision: 1, metadata: brick });
  const saved = (await (await request("GET", path)).json()).item;
  assert.deepEqual(saved.metadata, {
    ...brick,
    series: display.series,
    manufacturer: display.manufacturer,
    build_status: "sealed",
  });
  await request("PATCH", path, { revision: 2, metadata: { grade: "RG" } }, 400);
  await request("PATCH", path, {
    revision: 2,
    metadata: { kit_type: "plastic_model", grade: "RG" },
  });
  const archive = JSON.parse(
    String(db.prepare("SELECT extra_metadata FROM items").get()?.extra_metadata),
  );
  assert.equal(archive.grade, "RG");
  assert.equal(archive.piece_count, undefined);
  assert.equal(archive.set_number, undefined);
  const second = await create();
  await request("PATCH", `/items/${second.id}`, {
    revision: 1,
    status: "wishlist",
    metadata: { ...brick, build_status: null },
  });
  const pending = (await (await request("GET", `/items/${second.id}`)).json()).item;
  assert.equal(pending.metadata.techniques, undefined);
  assert.equal(pending.metadata.build_status, undefined);
});

test("CDs share album search with records and expose only validated edition details", async () => {
  const album = { media_type: "vinyl", title: "海风", creator: "潮声" };
  for (const invalid of [
    { format: "digital" },
    { format: "cd", packaging: "private" },
    { format: "cd", rpm: "33" },
    { format: "vinyl", packaging: "纸套" },
  ])
    await request("POST", "/items", { ...album, metadata: invalid }, 400);
  const old = await create({ ...album, metadata: { rpm: "33" } });
  const cd = { format: "cd", packaging: "Jewel Case", has_obi: true };
  const item = await create({
    ...album,
    identifier_value: null,
    metadata: { ...cd, discogs_id: "881", artist_credit: "私人" },
  });
  const search = createBookSearch([item, old]);
  assert.deepEqual(search(kit.identifier_value), [old, item]);
  assert.deepEqual(search("海风 CD"), [item]);
  assert.deepEqual(search("海风 黑胶"), [old]);
  const path = `/items/${item.id}`;
  await request("PATCH", path, {
    revision: 1,
    visibility: "public",
    confirm_public: true,
    publish_signer: false,
  });
  assert.deepEqual((await visitor(path)).item.metadata, cd);
  const legacy = `/items/${old.id}`;
  await request("PATCH", legacy, { revision: 1, metadata: { format: "cd", packaging: "纸套" } });
  assert.deepEqual((await (await request("GET", legacy)).json()).item.metadata, {
    format: "cd",
    packaging: "纸套",
  });
});
