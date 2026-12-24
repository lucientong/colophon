import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { app } from "../src/server/app.ts";
import { lookup } from "../src/server/lookup.ts";
import { fetchCatalog } from "../src/server/lookup-source.ts";
import type { LookupResult } from "../src/shared/lookup.ts";

let now = Date.now();
beforeEach(() => {
  now += 2000;
  mock.method(Date, "now", () => now);
});
afterEach(() => mock.restoreAll());

const isbn = "9780123456786";
const upc = "012345678905";
const vinyl = `0${upc}`;
const path = "/scan/lookup";
const init = (body: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json", "X-CSRF-Token": "private", Cookie: "private" },
  body: JSON.stringify(body),
});
async function search(body: { isbn: string } | { vinyl: string }): Promise<LookupResult> {
  const res = await lookup.request(path, init({ ...body, multi: true }));
  assert.equal(res.status, 200);
  return (await res.json()) as LookupResult;
}

const wd = (bindings: unknown[]) => Response.json({ results: { bindings } });
const row = {
  item: { value: "http://www.wikidata.org/entity/Q101" },
  itemLabel: { value: "回声" },
  creator: { value: "http://www.wikidata.org/entity/Q222" },
  creatorLabel: { value: "北岸" },
  publisherLabel: { value: "纸船" },
  code: { value: "0-123-45678-9" },
  date: { value: "2025-01-01T00:00:00Z" },
};
const wdVinyl = {
  ...row,
  code: { value: upc },
  format: { value: "http://www.wikidata.org/entity/Q60648403" },
};
const mbArtist = "00000000-0000-4000-8000-000000000001";
const release = {
  title: "Echoes",
  barcode: vinyl,
  media: [{ format: "Vinyl" }],
  "artist-credit": [{ name: "North", artist: { name: "The North", id: mbArtist } }],
};
const mb = (releases: unknown[]) => Response.json({ releases, count: releases.length, offset: 0 });

test("multi lookup requires owner access, explicit opt-in and a single valid identifier", async () => {
  const calls = mock.method(globalThis, "fetch", async () => Response.json({}));
  assert.equal((await app.request(`/api/admin${path}`, init({ isbn, multi: true }))).status, 403);
  for (const input of [
    { isbn, multi: false },
    { isbn, multi: "true" },
    { isbn, vinyl, multi: true },
    { isbn, multi: true, source: "untrusted" },
    { vinyl: "1", multi: true },
    { multi: true },
  ])
    assert.equal((await lookup.request(path, init(input))).status, 400);
  assert.equal(calls.mock.callCount(), 0);
});

test("alternate ISBN lookup checks exact hyphenated codes, tolerates a primary timeout and shares throttles", async () => {
  const calls = mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
    if (String(url).startsWith("https://openlibrary.org/"))
      throw new DOMException("private", "TimeoutError");
    return wd([
      row,
      { ...row, code: { value: isbn } },
      { ...row, itemLabel: { value: "Wrong" }, code: { value: "1234" } },
    ]);
  });
  const result = await search({ isbn: "0-123-45678-9" });
  assert.deepEqual(result, {
    attempts: [
      { source: "Open Library", status: "timeout" },
      { source: "Wikidata", status: "matched" },
    ],
    candidate: {
      source: "Wikidata",
      sourceUrl: "https://www.wikidata.org/wiki/Q101",
      title: "回声",
      creator: "北岸",
      publisher_or_label: "纸船",
      release_year: 2025,
    },
    source: "Wikidata",
  });
  const [url, options] = calls.mock.calls[1]?.arguments ?? [];
  const target = new URL(String(url));
  assert.equal(target.origin, "https://query.wikidata.org");
  const query = target.searchParams.get("query") ?? "";
  assert.match(query, /"978-0-123-45678-6"/);
  assert.match(query, /"0-123-45678-9"/);
  assert.doesNotMatch(query, /private/);
  assert.equal(options?.redirect, "error");
  assert.ok(options?.signal instanceof AbortSignal);
  assert.doesNotMatch(JSON.stringify(options?.headers), /private/);
  assert.deepEqual(
    (await search({ isbn })).attempts?.map((a) => a.status),
    ["limited", "limited"],
  );
  assert.equal((await lookup.request(path, init({ isbn }))).status, 503);
  assert.equal(calls.mock.callCount(), 2);
});

test("keep independent editions and identify only single-artist credits", async () => {
  let joint = false;
  mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
    if (String(url).startsWith("https://musicbrainz.org/"))
      return mb([
        joint
          ? { ...release, "artist-credit": [...release["artist-credit"], { name: "Second" }] }
          : release,
      ]);
    return wd(
      joint
        ? [
            wdVinyl,
            {
              ...wdVinyl,
              creator: { value: "http://www.wikidata.org/entity/Q333" },
              creatorLabel: { value: "南岸" },
            },
          ]
        : [wdVinyl],
    );
  });
  let result = await search({ vinyl });
  assert.ok("choices" in result);
  assert.equal(result.candidate, null);
  assert.deepEqual(
    result.choices.map((c) => [c.source, c.creator, c.artist_id]),
    [
      ["MusicBrainz", "North", `musicbrainz:${mbArtist}`],
      ["Wikidata", "北岸", "wikidata:Q222"],
    ],
  );
  joint = true;
  now += 1100;
  result = await search({ vinyl });
  assert.ok("choices" in result);
  assert.deepEqual(
    result.choices.map((c) => c.creator),
    ["North、Second", "北岸、南岸"],
  );
  assert.ok(result.choices.every((c) => !("artist_id" in c)));
});

test("reject unrelated, unsafe or non-vinyl Wikidata records and preserve ambiguous release selection", async () => {
  let releases: unknown[] = [];
  mock.method(globalThis, "fetch", async (url: RequestInfo | URL) =>
    String(url).startsWith("https://musicbrainz.org/")
      ? mb(releases)
      : wd([
          { ...wdVinyl, code: { value: isbn } },
          { ...wdVinyl, format: { value: "CD" } },
          { ...wdVinyl, itemLabel: { value: "<img>" } },
        ]),
  );
  assert.deepEqual(
    (await search({ vinyl })).attempts?.map((a) => a.status),
    ["missing", "missing"],
  );
  now += 1100;
  releases = [release, { ...release, media: [{ format: "CD" }] }];
  const result = await search({ vinyl });
  assert.ok("choices" in result);
  assert.equal(result.choices.length, 1);
});

test("upstream failures are separate from missing records and never expose error bodies", async () => {
  mock.method(globalThis, "fetch", async (url: RequestInfo | URL) =>
    String(url).startsWith("https://openlibrary.org/")
      ? new Response("private", { status: 429 })
      : wd([null]),
  );
  assert.deepEqual(await search({ isbn }), {
    candidate: null,
    attempts: [
      { source: "Open Library", status: "limited" },
      { source: "Wikidata", status: "unavailable" },
    ],
  });
});

test("catalog limit counts streamed bytes without trusting Content-Length", async () => {
  const bytes = new TextEncoder().encode('"中文"');
  let cancelled = false;
  mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(bytes.slice(0, 2));
            controller.enqueue(bytes.slice(2));
          },
          cancel() {
            cancelled = true;
          },
        }),
        { headers: { "Content-Length": "1" } },
      ),
  );
  await assert.rejects(fetchCatalog("https://example.org", {}, { limit: 7 }), /too large/);
  assert.equal(cancelled, true);
});
