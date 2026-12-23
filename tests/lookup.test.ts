import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { app } from "../src/server/app.ts";
import { lookup } from "../src/server/lookup.ts";

const isbn = "9780743273565";
const key = `ISBN:${isbn}`;
const path = "/scan/lookup";
const init = (body: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json", Cookie: "private", "X-CSRF-Token": "private" },
  body: JSON.stringify(body),
});
let now = Date.now();
beforeEach(() => {
  mock.method(Date, "now", () => now);
  now += 2000;
});
afterEach(() => mock.restoreAll());

test("lookup requires owner access and only accepts a single valid ISBN", async () => {
  const fetches = mock.method(globalThis, "fetch", async () => Response.json({}));
  assert.equal((await app.request(`/api/admin${path}`, init({ isbn }))).status, 403);
  assert.equal((await app.request(`/api/public${path}`, init({ isbn }))).status, 404);
  for (const body of [
    null,
    {},
    { isbn: 123 },
    { isbn: "9780743273566" },
    { isbn: "4006381333931" },
    { isbn: "https://example.org" },
    { isbn, url: "https://example.org" },
  ]) {
    assert.equal((await lookup.request(path, init(body))).status, 400);
  }
  assert.equal((await lookup.request(path, init({ isbn: "a".repeat(1100) }))).status, 413);
  assert.equal(fetches.mock.callCount(), 0);
});

test("lookup sends only normalized ISBN to Open Library and returns editable facts", async () => {
  const fetches = mock.method(globalThis, "fetch", async () =>
    Response.json({
      [key]: {
        identifiers: { isbn_10: ["0743273567"], isbn_13: [isbn] },
        title: " Example ",
        authors: [{ name: "Writer", url: "https://example.org" }],
        publishers: [{ name: "Press" }],
        publish_date: "July 1, 2001",
        cover: { large: "https://example.org" },
        notes: "private",
      },
    }),
  );
  const response = await lookup.request(path, init({ isbn: "0-7432-7356-7" }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    source: "Open Library",
    candidate: {
      title: "Example",
      creator: "Writer",
      publisher_or_label: "Press",
      release_year: 2001,
    },
  });
  const [url, options] = fetches.mock.calls[0]?.arguments ?? [];
  assert.equal(
    url,
    "https://openlibrary.org/api/books?bibkeys=ISBN:9780743273565&jscmd=data&format=json",
  );
  assert.equal(options?.redirect, "error");
  assert.ok(options?.signal instanceof AbortSignal);
  assert.deepEqual(options?.headers, { "User-Agent": "Colophon/0.1", Accept: "application/json" });
  assert.equal((await lookup.request(path, init({ isbn }))).status, 503);
  assert.equal(fetches.mock.callCount(), 1);
});

test("lookup declines absent, ambiguous, unsafe and unrelated editions", async () => {
  let book: unknown;
  mock.method(globalThis, "fetch", async () => Response.json({ [key]: book }));
  for (book of [
    undefined,
    { title: "No ISBN" },
    { title: "Wrong", identifiers: { isbn_13: ["9780980200447"] } },
    { title: "Mixed", identifiers: { isbn_13: [isbn, "9780980200447"] } },
    { title: "<img>", identifiers: { isbn_13: [isbn] } },
    { title: " ", identifiers: { isbn_13: [isbn] } },
  ]) {
    now += 1100;
    assert.deepEqual(await (await lookup.request(path, init({ isbn }))).json(), {
      candidate: null,
    });
  }
  now += 1100;
  book = { title: "Only", identifiers: { isbn_10: ["0743273567"] }, publish_date: "2001-2002" };
  assert.deepEqual(await (await lookup.request(path, init({ isbn }))).json(), {
    source: "Open Library",
    candidate: { title: "Only", creator: null, publisher_or_label: null, release_year: null },
  });
});

test("upstream failures are opaque and never redirect or retry", async () => {
  const results = [
    Response.redirect("https://example.org"),
    new Response("oops", { status: 429 }),
    new Response("bad json"),
    Response.json([]),
    undefined,
  ];
  const fetches = mock.method(globalThis, "fetch", async () => {
    const response = results.shift();
    if (!response) throw new DOMException("sensitive", "TimeoutError");
    return response;
  });
  while (results.length) {
    now += 1100;
    const response = await lookup.request(path, init({ isbn }));
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "unavailable" });
  }
  assert.equal(fetches.mock.callCount(), 5);
});
