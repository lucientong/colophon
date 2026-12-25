import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { queryDiscogs, queryDiscogsCatalog } from "../src/server/discogs.ts";
import { gemini } from "../src/server/gemini.ts";
import { lookup } from "../src/server/lookup.ts";
import type { LookupResult } from "../src/shared/lookup.ts";

const code = "4006381333931";
const env = { DISCOGS_TOKEN: "synthetic", GEMINI_API_KEY: "synthetic" };
const post = (value: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(value),
});
const cd = {
  type: "release",
  id: 100,
  title: "海风 - 月色",
  barcode: [code],
  format: ["CD", "Album"],
  catno: "MOON-01",
};
afterEach(() => mock.restoreAll());

test("CD explicitly requests the two supported sources and excludes LPs and mixed sets", async () => {
  const seen: string[] = [];
  mock.method(globalThis, "fetch", async (url: string) => {
    seen.push(url);
    if (url.includes("musicbrainz.org")) {
      const releases = [["CD"], ["Vinyl"], ["Vinyl", "CD"]].map((formats, i) => ({
        barcode: code,
        title: `唱片${i}`,
        media: formats.map((format) => ({ format })),
      }));
      return Response.json({ offset: 0, count: 3, releases });
    }
    if (url.includes("database/search"))
      return Response.json({ pagination: { items: 1 }, results: [cd] });
    return Response.json({
      id: 100,
      title: "月色",
      formats: [{ name: "CD" }],
      identifiers: [{ type: "Barcode", value: code }],
      artists: [{ id: 32, name: "海风" }],
    });
  });
  const response = await lookup.request(
    "/scan/lookup",
    post({ cd: code, multi: true, sources: ["MusicBrainz", "Discogs"] }),
    env,
  );
  const result = (await response.json()) as LookupResult;
  assert.equal(response.status, 200);
  assert.equal(result.candidate, null);
  assert.ok("choices" in result);
  assert.deepEqual(
    result.choices?.map((row) => row.title),
    ["唱片0", "月色"],
  );
  assert.equal(result.choices?.[1]?.artist_id, "discogs:32");
  assert.equal(seen.length, 3);
  assert.ok(seen.some((url) => new URL(url).searchParams.get("format") === "CD"));
});
test("Discogs never treats a mixed release as a single CD or vinyl, even by catalog number", async () => {
  let format = ["CD", "Vinyl"];
  mock.method(globalThis, "fetch", async () =>
    Response.json({ pagination: { items: 1 }, results: [{ ...cd, format }] }),
  );
  assert.equal((await queryDiscogs(code, "test", "cd")).candidate, null);
  assert.equal((await queryDiscogs(code, "test")).candidate, null);
  assert.ok(!("choices" in (await queryDiscogsCatalog(cd.catno, "test", "cd"))));
  format = ["CD"];
  const result = await queryDiscogsCatalog(cd.catno, "test", "cd");
  assert.ok("choices" in result);
  assert.equal(result.choices[0]?.title, "月色");
  assert.equal((await queryDiscogs(code, "test")).candidate, null);
});
test("CD endpoints reject extra metadata, conflicting media and unsupported sources before fetch", async () => {
  const fetcher = mock.method(globalThis, "fetch", async () => Response.json({}));
  for (const body of [
    { cd: code, multi: true, vinyl: code },
    { cd: code, isbn: code },
    { cd: code, multi: true, sources: ["Wikidata"] },
    { cd: code, notes: "private" },
  ]) {
    assert.equal((await lookup.request("/scan/lookup", post(body), env)).status, 400);
  }
  assert.equal(
    (
      await lookup.request(
        "/scan/discogs",
        post({ catalog: cd.catno, format: "cd", more: "private" }),
        env,
      )
    ).status,
    400,
  );
  assert.equal(
    (await gemini.request("/scan/gemini", post({ code, media: "game", format: "cd" }), env)).status,
    400,
  );
  assert.equal(fetcher.mock.callCount(), 0);
});
test("Gemini gets the intended CD medium without any personal metadata", async () => {
  let sent = "";
  mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    sent = String(init.body);
    return Response.json({});
  });
  assert.equal(
    (await gemini.request("/scan/gemini", post({ code, media: "vinyl", format: "cd" }), env))
      .status,
    200,
  );
  assert.ok(sent.includes(`CD 光盘 ${code}`));
  assert.ok(!sent.includes("synthetic"));
});
