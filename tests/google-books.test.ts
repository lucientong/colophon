import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { lookup } from "../src/server/lookup.ts";
import { lookupProduct } from "../src/server/products.ts";
import type { LookupResult } from "../src/shared/lookup.ts";

const isbn = "9780123456786";
const key = "fixture-only";
const code = { isbn, multi: true };
const withGoogle = { ...code, google: true };
const onlyGoogle = { ...code, sources: ["Google Books"] };
const exact = { type: "ISBN_10", identifier: "0-123-45678-9" };
const alternate = { type: "ISBN_13", identifier: isbn };
const wrong = { type: "ISBN_13", identifier: "9780980200447" };
const item = {
  id: "Vol_123-A",
  volumeInfo: {
    title: "书目测试",
    authors: ["北", "南"],
    publisher: "纸船",
    publishedDate: "2025-12-23",
    industryIdentifiers: [exact, alternate],
    infoLink: "https://example.org",
    description: "private",
  },
};
const other = {
  id: "untrusted&link",
  volumeInfo: { title: "馆藏", industryIdentifiers: [{ type: "OTHER", identifier: "local-ref" }] },
};

let now = Date.now();
beforeEach(() => {
  now += 2000;
  mock.method(Date, "now", () => now);
});
afterEach(() => mock.restoreAll());

const send = (body: unknown, apiKey = key) =>
  lookup.request(
    "/scan/lookup",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: "private", "X-CSRF-Token": "private" },
      body: JSON.stringify(body),
    },
    { GOOGLE_BOOKS_API: apiKey },
  );
async function search(body: unknown, apiKey = key): Promise<LookupResult> {
  const res = await send(body, apiKey);
  assert.equal(res.status, 200);
  return res.json() as Promise<LookupResult>;
}

test("Google Books needs explicit book opt-in and a configured key; exact equivalents are editable", async () => {
  const calls = mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const host = new URL(String(input)).hostname;
    if (host === "openlibrary.org") return Response.json({});
    if (host === "query.wikidata.org") return Response.json({ results: { bindings: [] } });
    return Response.json({ totalItems: 1, items: [item] });
  });
  const result = await search(withGoogle);
  assert.deepEqual(result.candidate, {
    title: "书目测试",
    creator: "北、南",
    publisher_or_label: "纸船",
    release_year: 2025,
    source: "Google Books",
    sourceUrl: "https://books.google.com/books?id=Vol_123-A",
  });
  assert.deepEqual(
    result.attempts?.map((a) => a.status),
    ["missing", "missing", "matched"],
  );
  assert.equal(calls.mock.callCount(), 3);
  for (const {
    arguments: [input, options],
  } of calls.mock.calls) {
    const url = new URL(String(input));
    const headers = new Headers(options?.headers);
    assert.equal(headers.has("cookie"), false);
    assert.equal(headers.has("X-CSRF-Token"), false);
    assert.equal(options?.redirect, "error");
    assert.ok(!url.href.includes(key));
    if (url.hostname === "www.googleapis.com") {
      assert.equal(headers.get("X-Goog-Api-Key"), key);
      assert.equal(url.searchParams.get("q"), `isbn:${isbn}`);
      assert.equal(url.pathname, "/books/v1/volumes");
    } else assert.equal(headers.has("X-Goog-Api-Key"), false);
  }
  now += 1200;
  await search({ isbn });
  now += 1200;
  await search(code);
  now += 1200;
  await search(withGoogle, "  ");
  assert.equal(calls.mock.callCount(), 8);
});

test("missing ISBN is a weak choice, conflicting codes and unsafe titles are excluded", async () => {
  let items: unknown[] = [other];
  mock.method(globalThis, "fetch", async () => Response.json({ totalItems: items.length, items }));
  const result = await search(onlyGoogle);
  assert.equal(result.candidate, null);
  assert.deepEqual(result.attempts, [{ source: "Google Books", status: "weak" }]);
  assert.ok("choices" in result);
  assert.deepEqual(result.choices, [
    {
      title: "馆藏",
      creator: null,
      publisher_or_label: null,
      release_year: null,
      weak: true,
      source: "Google Books",
    },
  ]);
  now += 1200;
  items = [
    { volumeInfo: { title: "错码", industryIdentifiers: [wrong] } },
    { volumeInfo: { title: "混合", industryIdentifiers: [wrong, exact] } },
    { volumeInfo: { title: "<unsafe>", industryIdentifiers: [exact] } },
  ];
  assert.deepEqual(await search(onlyGoogle), {
    candidate: null,
    attempts: [{ source: "Google Books", status: "missing" }],
  });
  now += 1200;
  items = [item, other];
  const mixed = await search(onlyGoogle);
  assert.ok("choices" in mixed);
  assert.deepEqual(
    mixed.choices.map((c) => !!c.weak),
    [false, true],
  );
});

test("retry sends only the requested subset, rejects unrelated media, duplicate or unknown sources", async () => {
  const calls = mock.method(
    globalThis,
    "fetch",
    async () => new Response("private", { status: 429 }),
  );
  for (const body of [
    { isbn, google: true },
    { vinyl: isbn, multi: true, google: true },
    { vinyl: isbn, multi: true, sources: ["Google Books"] },
    { isbn, multi: true, google: true, sources: ["Wikidata"] },
    { ...code, sources: ["Wikidata", "Wikidata"] },
    { ...code, sources: [] },
    { ...code, sources: ["other"] },
    { ...code, sources: ["MusicBrainz"] },
    { ...code, sources: ["Wikidata"], private: "private" },
    { ...code, sources: "Google Books" },
  ])
    assert.equal((await send(body)).status, 400);
  assert.equal(calls.mock.callCount(), 0);
  assert.deepEqual(await search(onlyGoogle), {
    candidate: null,
    attempts: [{ source: "Google Books", status: "limited" }],
  });
  assert.equal(calls.mock.callCount(), 1);
  assert.deepEqual(await search({ ...code, sources: ["Wikidata"] }), {
    candidate: null,
    attempts: [{ source: "Wikidata", status: "limited" }],
  });
  assert.equal(calls.mock.callCount(), 2);
  now += 1200;
  assert.deepEqual(await search(onlyGoogle, ""), {
    candidate: null,
    attempts: [{ source: "Google Books", status: "unavailable" }],
  });
  assert.equal(calls.mock.callCount(), 2);
});

test("UPCitemdb uses a shorter deadline than book sources", async () => {
  const timer = mock.method(AbortSignal, "timeout", () => new AbortController().signal);
  mock.method(globalThis, "fetch", async () => {
    throw new DOMException("private", "TimeoutError");
  });
  const product = await lookupProduct("4006381333931");
  assert.equal(product.attempts?.[0]?.status, "timeout");
  const book = await search(onlyGoogle);
  assert.equal(book.attempts?.[0]?.status, "timeout");
  assert.deepEqual(
    timer.mock.calls.map((c) => c.arguments[0]),
    [3500, 5000],
  );
});

test("explicit Open Library and Google search ranks complete same-ISBN records first without contacting Wikidata", async () => {
  const hosts: string[] = [];
  mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const host = new URL(String(input)).hostname;
    hosts.push(host);
    if (host === "openlibrary.org")
      return Response.json({
        [`ISBN:${isbn}`]: { title: "Shu Mu Ce Shi", identifiers: { isbn_13: [isbn] } },
      });
    return Response.json({ totalItems: 2, items: [other, item] });
  });
  const result = await search({ ...code, sources: ["Open Library", "Google Books"] });
  assert.deepEqual(hosts.sort(), ["openlibrary.org", "www.googleapis.com"]);
  assert.ok("choices" in result);
  assert.deepEqual(
    result.choices.map((choice) => [choice.source, !!choice.weak]),
    [
      ["Google Books", false],
      ["Open Library", false],
      ["Google Books", true],
    ],
  );
});
