import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { app } from "../src/server/app.ts";
import { queryDiscogs, queryDiscogsCatalog } from "../src/server/discogs.ts";
import { lookup } from "../src/server/lookup.ts";
import type { LookupResult } from "../src/shared/lookup.ts";

const code = "4006381333931";
const token = "synthetic";
const env = { DISCOGS_TOKEN: token };
const row = {
  type: "release",
  id: 4321,
  title: "海风 - 潮汐",
  catno: "SEAS-011L",
  label: ["纸船"],
  barcode: [code],
  format: ["Vinyl", "LP"],
  resource_url: "https://invalid.example/swapped-id",
};
const artist = { id: 6789, name: "海风" };
const detail = {
  id: row.id,
  title: "潮汐",
  artists: [artist],
  formats: [{ name: "Vinyl" }],
  identifiers: [
    { type: "Barcode", value: "4 006381 333931" },
    { type: "Matrix / Runout", value: "9780804429573" },
  ],
};
const response = (...results: unknown[]) =>
  Response.json({ results, pagination: { items: results.length } });
const init = (value: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json", Cookie: "never-forward" },
  body: JSON.stringify(value),
});

afterEach(() => mock.restoreAll());

test("Discogs pairs release and artist IDs after confirming the barcode, format and credit", async () => {
  const seen: string[] = [];
  const fetcher = mock.method(globalThis, "fetch", async (url: string) => {
    seen.push(url);
    return seen.length === 1 ? response(row) : Response.json(detail);
  });
  const { candidate } = await queryDiscogs(code, token);
  assert.equal(candidate?.discogs_id, "4321");
  assert.equal(candidate?.artist_id, "discogs:6789");
  assert.equal(candidate?.sourceUrl, "https://www.discogs.com/release/4321");
  assert.equal(seen[1], "https://api.discogs.com/releases/4321");
  for (const call of fetcher.mock.calls) {
    const [url, options] = call.arguments as [string, RequestInit];
    assert.equal(new URL(url).origin, "https://api.discogs.com");
    assert.ok(!url.includes(token));
    assert.equal(options.redirect, "error");
    const headers = new Headers(options.headers);
    assert.equal(headers.get("authorization"), "Discogs token=synthetic");
    assert.equal(headers.get("Cookie"), null);
  }
});

test("an unavailable detail, a shared credit or a different record cannot supply an artist ID", async () => {
  let details: unknown;
  mock.method(globalThis, "fetch", async (url: string) => {
    if (url.includes("/database/search?")) return response(row);
    return details ? Response.json(details) : new Response(null, { status: 503 });
  });
  for (details of [
    null,
    { ...detail, id: 5000 },
    { ...detail, title: "其他发行" },
    { ...detail, artists: [artist, { id: 321, name: "另一位" }] },
    { ...detail, artists: [{ ...artist, name: "另一位" }] },
    { ...detail, artists: [{ ...artist, id: "123" }] },
  ]) {
    const { candidate } = await queryDiscogs(code, token);
    assert.equal(candidate?.title, "潮汐");
    assert.equal(candidate?.discogs_id, "4321");
    assert.equal(candidate?.artist_id, undefined);
  }
  for (details of [
    { ...detail, formats: [{ name: "CD" }] },
    { ...detail, identifiers: [{ type: "Matrix / Runout", value: code }] },
    { ...detail, identifiers: [{ type: "Barcode", value: "9780804429573" }] },
  ]) {
    const { candidate } = await queryDiscogs(code, token);
    assert.equal(candidate?.weak, true);
    assert.equal(candidate?.artist_id, undefined);
  }
});

test("no extra detail fan-out for multiple matching pressings", async () => {
  const fetcher = mock.method(globalThis, "fetch", async () => response(row, { ...row, id: 1234 }));
  const result = await queryDiscogs(code, token);
  assert.ok("choices" in result);
  assert.deepEqual(
    result.choices.map((c) => c.discogs_id),
    ["4321", "1234"],
  );
  assert.equal(fetcher.mock.callCount(), 1);
});

test("catalog lookup requires owner access, strictly validates its payload and sends only the catalog", async () => {
  const fetcher = mock.method(globalThis, "fetch", async () =>
    response(
      { ...row, barcode: [], catno: "SEAS011L/12L" },
      { ...row, barcode: undefined, id: 222, catno: "SEAS011LPRE/12LPRE" },
      { ...row, id: 333, catno: "SEAS010L, SEAS011L" },
      { ...row, id: 444, catno: "SEAS011L7" },
      { ...row, id: 555, format: ["CD"] },
      { ...row, id: 666, catno: "DIFFERENT-101" },
    ),
  );
  const path = "/scan/discogs";
  const body = { catalog: "ＳＥＡＳ０１１Ｌ" };
  assert.equal((await app.request(`/api/admin${path}`, init(body), env)).status, 403);
  assert.equal((await lookup.request(path, init(body), {})).status, 400);
  for (const value of [
    { ...body, memo: "private" },
    { catalog: 123 },
    { catalog: "hello" },
    { catalog: "A1\nB" },
    { catalog: "https://example.com/01" },
    { catalog: "A1&token=other" },
    { catalog: "1".repeat(65) },
  ])
    assert.equal((await lookup.request(path, init(value), env)).status, 400);
  assert.equal((await lookup.request(path, init({ catalog: "1".repeat(600) }), env)).status, 413);
  assert.equal(fetcher.mock.callCount(), 0);
  const result = (await (await lookup.request(path, init(body), env)).json()) as LookupResult;
  assert.deepEqual(result.attempts, [{ source: "Discogs", status: "weak" }]);
  assert.equal(result.candidate, null);
  assert.ok("choices" in result);
  assert.deepEqual(
    result.choices.map((c) => c.discogs_id),
    ["4321", "222", "333"],
  );
  assert.ok(result.choices.every((c) => c.weak && !c.artist_id && c.creator === "海风"));
  assert.ok(fetcher.mock.calls[0]);
  const [url, options] = fetcher.mock.calls[0].arguments as [string, RequestInit];
  assert.deepEqual(Object.fromEntries(new URL(url).searchParams), {
    type: "release",
    format: "Vinyl",
    catno: "SEAS011L",
    per_page: "10",
  });
  assert.equal(new Headers(options.headers).has("Cookie"), false);
  const retry = await (await lookup.request(path, init(body), env)).json();
  assert.deepEqual(retry.attempts, [{ source: "Discogs", status: "limited" }]);
  assert.equal(fetcher.mock.callCount(), 1);
});

test("even a single exact catalog result stays weak, and oversized answers are rejected", async () => {
  let large = false;
  mock.method(globalThis, "fetch", async () =>
    large ? response({ ...row, extra: "A".repeat(525000) }) : response(row),
  );
  const result = await queryDiscogsCatalog("seas 011l", token);
  assert.equal(result.candidate, null);
  assert.ok("choices" in result && result.choices.length === 1 && result.choices[0]?.weak);
  large = true;
  await assert.rejects(queryDiscogsCatalog("SEAS-011L", token), /too large/);
});
