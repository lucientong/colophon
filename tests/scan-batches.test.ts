import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test } from "node:test";

import { app } from "../src/server/app.ts";
import { books } from "../src/server/books.ts";
import { scanBatches } from "../src/server/scan-batches.ts";
import { emptyDefaults } from "../src/shared/scan-batches.ts";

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

const route = "/scan/batch";
const sample = { scanId: crypto.randomUUID(), value: "9780306406157", medium: "book" };
const draft = { entries: [sample], defaults: emptyDefaults };
async function put(batch: unknown, version = "", status = 200) {
  const r = await scanBatches.request(
    route,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version, batch }),
    },
    { DB },
  );
  assert.equal(r.status, status);
  return ((await r.json()) as { version: string }).version;
}
async function read() {
  return (await (await scanBatches.request(route, {}, { DB })).json()) as {
    batch: typeof draft;
    version: string;
  };
}
test("scan batch uses optimistic revisions and never recreates a cleared draft from a stale write", async () => {
  assert.equal((await app.request(`/api/admin${route}`)).status, 403);
  assert.equal((await app.request(`/api/admin${route}`, { method: "PUT" })).status, 403);
  assert.equal((await read()).version, "");
  const v = await put(draft);
  assert.deepEqual(await read(), { version: v, batch: draft });
  await put(draft, "", 409);
  const cleared = await put({ entries: [], defaults: emptyDefaults }, v);
  await put(draft, v, 409);
  assert.deepEqual(await read(), {
    version: cleared,
    batch: { entries: [], defaults: emptyDefaults },
  });
  assert.equal(db.prepare("SELECT COUNT(*) as n FROM items").get()?.n, 0);
});
test("no generated guidance, photos, notes or duplicate codes can be stashed", async () => {
  for (const extra of [
    { image: "invalid" },
    { guidance: "invalid" },
    { notes: "invalid" },
    {
      row: {
        title: "sample",
        media_type: "book",
        identifier_value: sample.value,
        notes: "invalid",
      },
    },
    { network: { mode: "book", sources: ["Gemini"], attempts: [], rows: [], multiple: false } },
  ]) {
    await put({ ...draft, entries: [{ ...sample, ...extra }] }, "", 400);
  }
  await put(
    {
      ...draft,
      entries: [sample, { ...sample, scanId: crypto.randomUUID(), value: "0306406152" }],
    },
    "",
    400,
  );
  await put({ ...draft, defaults: { ...emptyDefaults, tags: ["x", "x"] } }, "", 400);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ingestion_drafts").get()?.n, 0);
});
test("a saved scan and its slot are atomic, never restored after a lost response or inserted twice", async () => {
  const slot = crypto.randomUUID();
  const batch = { ...draft, defaults: { ...emptyDefaults, slot, tags: ["风"] } };
  await put(batch);
  const submit = (key: string) =>
    books.request(
      "/items",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Scan-Slot": slot,
          "Idempotency-Key": key,
          "X-Scan-If-New": "1",
        },
        body: JSON.stringify({
          title: "风声",
          identifier_value: sample.value,
          tags: batch.defaults.tags,
        }),
      },
      { DB },
    );
  assert.equal((await submit(sample.scanId)).status, 409);
  assert.equal((await read()).batch.entries.length, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM items").get()?.n, 0);
  db.prepare("INSERT INTO shelf_slots(id,code,name) VALUES(?, 'E', '北墙')").run(slot);
  assert.equal((await submit(sample.scanId)).status, 201);
  assert.equal((await submit(sample.scanId)).status, 409);
  assert.equal((await submit(crypto.randomUUID())).status, 409);
  assert.equal((await read()).batch.entries.length, 0);
  assert.equal(
    db
      .prepare("SELECT COUNT(*) AS n FROM items WHERE visibility='private' AND shelf_slot_id=?")
      .get(slot)?.n,
    1,
  );
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM item_tags").get()?.n, 1);
});
