import assert from "node:assert/strict";
import { test } from "node:test";
import {
  filterPublicBooks,
  loadPublicBooks,
  loadPublicCover,
  loadPublicDetail,
} from "../src/client/public-books.ts";

const book = {
  id: "abc",
  title: "雾港图鉴",
  original_title: "Harbor",
  creator: "陈南",
  publisher_or_label: "湖岸文库",
  region: "香港",
  language: "中文",
  release_year: 1992,
  edition_note: "修订本",
  has_signed: true,
};
test("visitor search and the signed filter only use the public projection", async (t) => {
  const signal = new AbortController().signal;
  const calls = t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      items: [
        { ...book, notes: "秘密", signer_name: "甲" },
        { ...book, id: "xyz", has_signed: false },
      ],
    }),
  );
  const items = await loadPublicBooks(signal);
  const [path, options] = calls.mock.calls[0]?.arguments ?? [];
  assert.equal(path, "/api/public/index");
  assert.equal(options?.credentials, "omit");
  assert.equal(options?.cache, "no-store");
  assert.equal(options?.redirect, "error");
  assert.deepEqual(filterPublicBooks(items, "ＨＡＲＢＯＲ  陈南", true), [book]);
  assert.equal(filterPublicBooks(items, "湖岸", false).length, 2);
  for (const term of ["abc", "秘密", "甲"])
    assert.deepEqual(filterPublicBooks(items, term, false), []);
});
test("details load separately and distinguish withdrawal from failure", async (t) => {
  const signal = new AbortController().signal;
  const responses = [
    Response.json({
      item: { ...book, notes: "秘密", signatures: [{ signer_name: "甲", inscription: "不公开" }] },
    }),
    Response.json({ item: { ...book, has_signed: false, signatures: [{ signer_name: "乙" }] } }),
    new Response(null, { status: 404 }),
    new Response(null, { status: 503 }),
  ];
  const calls = t.mock.method(globalThis, "fetch", async () => responses.shift());
  assert.deepEqual(await loadPublicDetail("abc", signal), {
    ...book,
    signatures: [{ signer_name: "甲" }],
  });
  assert.equal(calls.mock.calls[0]?.arguments[0], "/api/public/items/abc");
  assert.deepEqual((await loadPublicDetail("abc", signal))?.signatures, []);
  assert.equal(await loadPublicDetail("abc", signal), null);
  await assert.rejects(() => loadPublicDetail("abc", signal));
});

test("visitor media filters search only the matching public fields", async (t) => {
  const signal = new AbortController().signal;
  const items = [
    book,
    ...["vinyl", "game", "figure", "gacha", "other"].map((media_type) => ({
      ...book,
      id: media_type,
      media_type,
      cover_id: "cover",
      metadata: {
        rpm: "45",
        has_obi: true,
        platform: "Switch",
        character: "麦芽",
        wave: "第一弹",
        condition: "九成新",
        variants: [{ name: "私藏", qty: 99 }],
      },
    })),
  ];
  t.mock.method(globalThis, "fetch", async () => Response.json({ items }));
  const result = await loadPublicBooks(signal);
  assert.deepEqual(filterPublicBooks(result, "", false, "book"), [book]);
  for (const [index, term] of [
    "黑胶 有侧标 45",
    "游戏 SWITCH",
    "手办 麦芽",
    "盲盒 第一弹",
    "其他",
  ].entries())
    assert.deepEqual(filterPublicBooks(result, term, true), [result[index + 1]]);
  assert.deepEqual(filterPublicBooks(result, "Switch", false, "vinyl"), []);
  assert.deepEqual(result[4]?.metadata, { wave: "第一弹" });
  assert.equal(result[4]?.cover_id, "cover");
  for (const term of ["九成新", "私藏", "cover"])
    assert.deepEqual(filterPublicBooks(result, term, false), []);
});

test("visitor covers use anonymous requests and reject missing or unexpected content", async (t) => {
  const signal = new AbortController().signal;
  const responses = [
    new Response("test", { headers: { "Content-Type": "image/webp" } }),
    new Response(null, { status: 404 }),
    Response.json({}),
  ];
  const calls = t.mock.method(globalThis, "fetch", async () => responses.shift());
  assert.equal((await loadPublicCover("cover", "thumb", signal)).type, "image/webp");
  const [path, options] = calls.mock.calls[0]?.arguments ?? [];
  assert.equal(path, "/api/public/images/cover?size=thumb");
  assert.equal(options?.credentials, "omit");
  assert.equal(options?.cache, "no-store");
  assert.equal(options?.redirect, "error");
  await assert.rejects(loadPublicCover("cover", "full", signal));
  await assert.rejects(loadPublicCover("cover", "full", signal));
  assert.equal(calls.mock.calls[1]?.arguments[0], "/api/public/images/cover?size=full");
  assert.equal(calls.mock.calls.length, 3);
});
test("invalid public responses fail without a private fallback", async (t) => {
  const signal = new AbortController().signal;
  const responses = [
    Response.json({ items: [{ ...book, media_type: "unknown" }] }),
    Response.json({ item: { ...book, signatures: [], cover_id: ".." } }),
  ];
  const calls = t.mock.method(globalThis, "fetch", async () => responses.shift());
  await assert.rejects(loadPublicBooks(signal));
  await assert.rejects(loadPublicDetail("abc", signal));
  assert.deepEqual(
    calls.mock.calls.map((call) => call.arguments[0]),
    ["/api/public/index", "/api/public/items/abc"],
  );
});
