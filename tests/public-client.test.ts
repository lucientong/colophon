import assert from "node:assert/strict";
import { test } from "node:test";
import {
  filterPublicBooks,
  loadPublicBooks,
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
