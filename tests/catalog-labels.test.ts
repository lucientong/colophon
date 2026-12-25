import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { queryDiscogsCatalog } from "../src/server/discogs.ts";

const row = {
  id: 321,
  type: "release",
  title: "南窗 - 月光",
  catno: "none",
  format: ["Vinyl"],
  label: ["雨田", "夏日"],
  resource_url: "https://invalid.example/different-record",
};
const catalog = "SUM-165";
const detail = {
  id: row.id,
  title: "月光",
  labels: [
    { name: "雨田", catno: row.catno },
    { name: "夏日", catno: catalog },
  ],
  formats: [{ name: "Vinyl" }],
};
const search = (...rows: unknown[]) =>
  Response.json({ pagination: { items: rows.length }, results: rows });
afterEach(() => mock.restoreAll());

test("a unique release can confirm a secondary label's catalog number as a weak choice", async () => {
  const seen: string[] = [];
  mock.method(globalThis, "fetch", async (url: string) => {
    seen.push(url);
    return seen.length === 1 ? search(row) : Response.json(detail);
  });
  const result = await queryDiscogsCatalog("SUM 165", "fixture");
  assert.equal(seen.length, 2);
  assert.equal(seen[1], "https://api.discogs.com/releases/321");
  assert.equal(result.candidate, null);
  assert.ok("choices" in result);
  assert.equal(result.choices.length, 1);
  const choice = result.choices[0];
  assert.ok(choice?.weak);
  assert.equal(choice.edition_note, catalog);
  assert.equal(choice.title, "月光");
  assert.equal(choice.creator, "南窗");
});

test("catalog detail needs the same release, title, medium and label number", async () => {
  let body: unknown;
  mock.method(globalThis, "fetch", async (url: string) =>
    url.includes("/database/search?") ? search(row) : Response.json(body),
  );
  for (body of [
    { ...detail, formats: [{ name: "CD" }] },
    { ...detail, formats: [{ name: "Vinyl" }, { name: "CD" }] },
    { ...detail, title: "月光·续" },
    { ...detail, labels: [{ catno: "SUM-1651" }] },
    { ...detail, labels: [], notes: catalog },
  ])
    assert.deepEqual(await queryDiscogsCatalog(catalog, "fixture"), { candidate: null });
  body = { ...detail, id: 199 };
  await assert.rejects(queryDiscogsCatalog(catalog, "fixture"), /invalid release detail/);
});

test("no extra detail request for an ambiguous search, direct match or wrong format", async () => {
  let results: unknown[] = [];
  const fetcher = mock.method(globalThis, "fetch", async () => search(...results));
  for (results of [
    [row, { ...row, id: 322 }],
    [{ ...row, catno: catalog }],
    [{ ...row, format: ["CD"] }],
    [],
  ]) {
    await queryDiscogsCatalog(catalog, "fixture");
  }
  assert.equal(fetcher.mock.callCount(), 4);
});
