import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { app } from "../src/server/app.ts";
import { covers } from "../src/server/covers.ts";

const code = "9780306406157";
const init = (data: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json", Cookie: "do-not-send" },
  body: JSON.stringify(data),
});
const run = (body: unknown = { code, medium: "book" }) => covers.request("/scan/cover", init(body));
const binding = (value: string) => ({ value });
const wd = {
  item: binding("http://www.wikidata.org/entity/Q123"),
  code: binding("0-306-40615-2"),
  image: binding("http://commons.wikimedia.org/wiki/Special:FilePath/Pine%20Forest.jpg"),
};
const url =
  "https://thumb.wikimedia.org/wikipedia/commons/thumb/1/12/Pine_Forest.jpg/960px-Pine_Forest.jpg";
const meta = {
  LicenseShortName: binding("CC0"),
  AttributionRequired: binding("false"),
  Restrictions: binding(""),
};
const info = {
  thumburl: url,
  thumbwidth: 600,
  thumbheight: 900,
  mime: "image/jpeg",
  extmetadata: meta,
};
const jpeg = (n = 20, type = "image/jpeg") => {
  const data = new Uint8Array(n);
  data.set([255, 216, 255]);
  return new Response(data, { headers: { "Content-Type": type } });
};
function fixture() {
  const state: { rows: unknown[]; info: unknown; photo: () => Response } = {
    rows: [wd],
    info,
    photo: () => jpeg(),
  };
  const fake = mock.method(globalThis, "fetch", async (u: string, options: RequestInit) => {
    const next = new URL(u);
    assert.equal(options.redirect, "error");
    assert.equal(new Headers(options.headers).get("Cookie"), null);
    if (next.host === "query.wikidata.org")
      return Response.json({ results: { bindings: state.rows } });
    if (next.host === "commons.wikimedia.org") {
      assert.equal(next.searchParams.get("titles"), "File:Pine Forest.jpg");
      return Response.json({
        query: {
          pages: [{ title: "File:Pine Forest.jpg", pageid: 1234, imageinfo: [state.info] }],
        },
      });
    }
    assert.equal(next.href, url);
    return state.photo();
  });
  return { fake, state };
}
afterEach(() => mock.restoreAll());
test("cover lookup requires owner access, exact codes and a strict payload", async () => {
  const { fake } = fixture();
  assert.equal(
    (await app.request("/api/admin/scan/cover", init({ code, medium: "book" }))).status,
    403,
  );
  for (const body of [
    { code, medium: "book", url },
    { code, medium: "cd", notes: "private" },
    { code, medium: "figure" },
    { code: "9780306406158", medium: "book" },
    { code: "4006381333931", medium: "book" },
  ]) {
    assert.equal((await run(body)).status, 400);
  }
  assert.equal(fake.mock.callCount(), 0);
});
test("one exact edition and an unrestricted Commons licence yield a bounded candidate", async () => {
  const { fake, state } = fixture();
  const res = await run();
  assert.equal(res.headers.get("X-Cover-License"), "CC0");
  assert.equal(res.headers.get("X-Cover-Page"), "1234");
  assert.equal((await res.blob()).size, 20);
  assert.equal(fake.mock.callCount(), 3);
  state.rows = [
    { ...wd, code: binding(code), format: binding("http://www.wikidata.org/entity/Q34467") },
  ];
  state.info = {
    ...info,
    extmetadata: {
      ...meta,
      LicenseShortName: binding("Public domain"),
      Copyrighted: binding("False"),
      License: binding("pd"),
    },
  };
  assert.equal((await run({ code, medium: "cd" })).headers.get("X-Cover-License"), "Public domain");
  assert.deepEqual(await (await run({ code, medium: "vinyl" })).json(), { status: "missing" });
  state.rows = [wd, { ...wd, item: binding("http://www.wikidata.org/entity/Q321") }];
  assert.deepEqual(await (await run()).json(), { status: "missing" });
  state.rows = [{ ...wd, code: binding("4006381333931") }];
  assert.deepEqual(await (await run()).json(), { status: "missing" });
  assert.equal(fake.mock.callCount(), 9);
});
test("reject unverified licences, mismatched or foreign hosts, redirects and oversized content", async () => {
  const { fake, state } = fixture();
  const failures = [
    { extmetadata: { ...meta, LicenseShortName: binding("CC BY-SA 4.0") } },
    { extmetadata: { ...meta, AttributionRequired: binding("true") } },
    { extmetadata: { ...meta, Restrictions: binding("limited") } },
    { extmetadata: { LicenseShortName: binding("CC0") } },
    { thumburl: url.replace("thumb.wikimedia.org", "thumb.wikimedia.org.invalid") },
    { thumburl: url.replace("Forest", "City") },
    { thumburl: url.replace("https", "http") },
    { mime: "image/svg+xml" },
    { thumbheight: 99999 },
  ];
  for (const change of failures) {
    state.info = { ...info, ...change };
    assert.deepEqual(await (await run()).json(), { status: "unverified" });
  }
  assert.equal(fake.mock.callCount(), 2 * failures.length);
  state.info = info;
  for (const photo of [
    () => Response.redirect("https://invalid.example"),
    () => jpeg(30, "text/html"),
    () => jpeg(3 * 1024 * 1024 + 1),
    () => new Response("html", { headers: { "Content-Type": "image/jpeg" } }),
  ]) {
    state.photo = photo;
    assert.deepEqual(await (await run()).json(), { status: "unavailable" });
  }
});

test("an Open Library reference verifies the edition and never proxies the image", async () => {
  const body = { medium: "book", code, reference: "openlibrary" };
  const key = `ISBN:${code}`;
  const book = {
    title: "潮汐手记",
    identifiers: { isbn_10: ["0-306-40615-2"], isbn_13: [code] },
    cover: { medium: "https://covers.openlibrary.org/b/id/1204-M.jpg" },
  };
  let data: unknown = book;
  const fake = mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, `https://openlibrary.org/api/books?bibkeys=${key}&jscmd=data&format=json`);
    assert.equal(options.redirect, "error");
    assert.equal(new Headers(options.headers).get("Cookie"), null);
    return Response.json({ [key]: data });
  });
  for (const invalid of [
    { ...body, url },
    { ...body, medium: "cd" },
    { ...body, reference: "https://example.com" },
  ]) {
    assert.equal((await run(invalid)).status, 400);
  }
  assert.equal(fake.mock.callCount(), 0);
  assert.deepEqual(await (await run(body)).json(), {
    status: "reference",
    code,
    id: "1204",
    title: "潮汐手记",
  });
  assert.equal(fake.mock.callCount(), 1);
  for (const patch of [
    { identifiers: {} },
    { identifiers: { isbn_10: ["0-306-40615-2"], isbn_13: ["9780804429573"] } },
    { cover: { medium: "https://example.org/b/id/1-M.jpg" } },
    { cover: { medium: "https://covers.openlibrary.org/b/id/0-M.jpg" } },
    { cover: null },
  ]) {
    data = { ...book, ...patch };
    assert.deepEqual(await (await run(body)).json(), { status: "missing" });
  }
});
