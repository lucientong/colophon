import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { needsEnrichment, reviewLookup } from "../src/client/review-lookup.ts";
import { mergeRetry } from "../src/client/scan-review.ts";
import { app } from "../src/server/app.ts";
import { queryDiscogs } from "../src/server/discogs.ts";
import { gemini, reference } from "../src/server/gemini.ts";
import { lookup } from "../src/server/lookup.ts";
import type { LookupResult } from "../src/shared/lookup.ts";

const code = "4006381333931";
const init = (body: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json", Cookie: "never-forward" },
  body: JSON.stringify(body),
});
afterEach(() => mock.restoreAll());

test("Discogs requires an explicit vinyl source and configured token, accepts only exact pressings", async () => {
  const row = {
    id: 1111,
    title: "潮声 - 晚风",
    format: ["Vinyl", "LP"],
    type: "release",
    barcode: ["4 006381 333931"],
    label: ["纸舟"],
    catno: "A1",
    year: "2018",
    country: "Japan",
  };
  let data = [row];
  const fetcher = mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const target = new URL(url);
    assert.equal(target.hostname, "api.discogs.com");
    if (target.pathname === "/releases/1111") return new Response(null, { status: 503 });
    assert.equal(target.searchParams.get("barcode"), code);
    assert.equal(target.searchParams.get("type"), "release");
    assert.equal(target.searchParams.has("token"), false);
    assert.equal(options.redirect, "error");
    const headers = new Headers(options.headers);
    assert.equal(headers.get("authorization"), "Discogs token=synthetic");
    assert.equal(headers.get("cookie"), null);
    return Response.json({ pagination: { items: data.length }, results: data });
  });
  const env = { DISCOGS_TOKEN: "synthetic" };
  const req = { vinyl: code, multi: true, sources: ["Discogs"] };
  assert.equal((await lookup.request("/scan/lookup", init(req), {})).status, 400);
  assert.equal(
    (
      await lookup.request(
        "/scan/lookup",
        init({ isbn: "9780804429573", multi: true, sources: ["Discogs"] }),
        env,
      )
    ).status,
    400,
  );
  assert.equal(fetcher.mock.callCount(), 0);
  const response = await lookup.request("/scan/lookup", init(req), env);
  const r = (await response.json()) as LookupResult;
  assert.deepEqual(r.candidate, {
    source: "Discogs",
    sourceUrl: "https://www.discogs.com/release/1111",
    discogs_id: "1111",
    title: "晚风",
    creator: "潮声",
    publisher_or_label: "纸舟",
    edition_note: "A1",
    region: "Japan",
    release_year: 2018,
  });
  data = [
    { ...row, barcode: ["9780804429573"] },
    { ...row, type: "master" },
    { ...row, format: ["CD"] },
    { ...row, barcode: [code, "9780804429573"] },
  ];
  assert.deepEqual(await queryDiscogs(code, "synthetic"), { candidate: null });
  data = [row, { ...row, id: 2222, catno: "A2" }];
  const several = await queryDiscogs(code, "synthetic");
  assert.ok("choices" in several && several.choices.length === 2);
  assert.equal(reviewLookup("vinyl", several).batchSafe, false);
});

test("compatible exact sources complement blanks but do not silently synthesize a conflicting edition", () => {
  const base = { title: "清风", creator: "林林", publisher_or_label: null, release_year: 2018 };
  const r: LookupResult = {
    source: "Google Books",
    candidate: null,
    choices: [base, { ...base, source: "Wikidata", creator: null, publisher_or_label: "云海" }],
  };
  assert.deepEqual(reviewLookup("book", r).draft, {
    ...base,
    media_type: "book",
    publisher_or_label: "云海",
  });
  assert.equal(needsEnrichment("book", r), false);
  assert.equal(needsEnrichment("book", { source: "Google Books", candidate: base }), true);
  assert.equal(needsEnrichment("game", { source: "UPCitemdb", candidate: base }), true);
  const conflict = reviewLookup("book", {
    ...r,
    choices: [
      base,
      { ...base, source: "Wikidata", release_year: 2017, publisher_or_label: "云海" },
    ],
  });
  assert.equal(conflict.draft.release_year, undefined);
  assert.equal(conflict.draft.publisher_or_label, undefined);
  assert.equal(conflict.batchSafe, false);
});

test("paid lookup is private, bounded, refuses arbitrary prompt, and never turns generated text into a record", async () => {
  const env = { GEMINI_API_KEY: "test-key" };
  const body = { media: "game", code };
  const text = `示例标题 ${code}`;
  const candidate = {
    finishReason: "STOP",
    content: { parts: [{ text }] },
    groundingMetadata: {
      searchEntryPoint: { renderedContent: "<div>Google</div>" },
      groundingChunks: [
        {
          web: {
            uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/test",
            title: "sample",
          },
        },
        { web: { uri: "javascript:bad", title: "other" } },
      ],
      groundingSupports: [{ segment: { text: code } }],
    },
  };
  const fetcher = mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const headers = new Headers(options.headers);
    assert.equal(new URL(url).hostname, "generativelanguage.googleapis.com");
    assert.equal(headers.get("x-goog-api-key"), env.GEMINI_API_KEY);
    assert.equal(headers.get("cookie"), null);
    assert.equal(options.redirect, "error");
    const payload = JSON.parse(String(options.body));
    assert.deepEqual(payload.tools, [{ google_search: {} }]);
    assert.ok(payload.contents[0].parts[0].text.includes(code));
    return Response.json({ candidates: [candidate] });
  });
  assert.equal((await app.request("/api/admin/scan/gemini", init(body))).status, 403);
  for (const wrong of [
    { ...body, notes: "private" },
    { ...body, media: "bad" },
    { ...body, code: "0000000000000" },
    { ...body, media: "book" },
    { ...body, code: "1" },
  ])
    assert.equal((await gemini.request("/scan/gemini", init(wrong), env)).status, 400);
  await gemini.request("/scan/gemini", init(body), {});
  assert.equal(fetcher.mock.callCount(), 0);
  const run = async () =>
    (await (await gemini.request("/scan/gemini", init(body), env)).json()) as LookupResult;
  const res = await run();
  assert.equal(res.guidance?.text, text);
  assert.equal(res.guidance?.links.length, 1);
  assert.equal(res.attempts?.[0]?.status, "weak");
  assert.equal(reviewLookup("game", res).draft.title, "");
  assert.equal(mergeRetry({ attempts: [], candidate: null }, res).guidance?.text, text);
  assert.equal((await run()).attempts?.[0]?.status, "limited");
  assert.equal(fetcher.mock.callCount(), 1);
  assert.equal(
    reference({ candidates: [{ ...candidate, groundingMetadata: undefined }] }).attempts?.[0]
      ?.status,
    "weak",
  );
  assert.equal(
    reference({ candidates: [{ ...candidate, groundingMetadata: {} }] }).guidance,
    undefined,
  );
  assert.equal(
    reference({ candidates: [{ ...candidate, finishReason: "MAX_TOKENS" }] }).guidance,
    undefined,
  );
});
