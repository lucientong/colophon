import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import {
  loadPublicCover,
  loadPublicDetail,
  PhotoWithdrawn,
  type PublicDetail,
} from "../src/client/public-books.ts";

const signed = {
  signer_name: "墨舟",
  signed_date: "2025-03-01",
  signed_location: "雾港",
  inscription: "给远行的人",
  story_note: "春日书展",
  image_id: "inscribed",
};
const photo = { id: "inscribed", image_type: "signature" } as const;
const item: PublicDetail = {
  id: "test",
  title: "山海行记",
  media_type: "book",
  metadata: {},
  original_title: null,
  creator: null,
  publisher_or_label: null,
  release_year: null,
  region: null,
  language: null,
  edition_note: null,
  has_signed: true,
  signatures: [signed],
  images: [photo],
  cover_id: "cover",
};

test("a signature can reference only a photo in the current public gallery", async (t) => {
  const signal = new AbortController().signal;
  const responses = [
    {
      ...item,
      images: [{ ...photo, r2_key: "private", caption: "private" }],
      signatures: [{ ...signed, id: "private", notes: "private" }],
    },
    {
      ...item,
      images: undefined,
      signatures: [
        { signer_name: "林山", image_id: "revoked", signed_date: null, inscription: " " },
      ],
    },
    { ...item, images: [{ ...photo, id: ".." }] },
    { ...item, images: [{ ...photo, id: "cover" }] },
    { ...item, images: [{ ...photo, image_type: "cover" }] },
    { ...item, images: [photo, photo] },
    { ...item, signatures: [{ ...signed, inscription: 7 }] },
  ];
  t.mock.method(globalThis, "fetch", async () => Response.json({ item: responses.shift() }));
  assert.deepEqual(await loadPublicDetail("test", signal), item);
  assert.deepEqual((await loadPublicDetail("test", signal))?.signatures, [{ signer_name: "林山" }]);
  const pending = responses.length;
  for (let i = 0; i < pending; i++) await assert.rejects(loadPublicDetail("test", signal));
});

test("full images recheck permission even after a successful thumbnail", async (t) => {
  const signal = new AbortController().signal;
  const calls = t.mock.method(globalThis, "fetch", async (path: string) =>
    path.endsWith("thumb")
      ? new Response("demo", { headers: { "Content-Type": "image/webp" } })
      : new Response(null, { status: 404 }),
  );
  await loadPublicCover(photo.id, "thumb", signal);
  await assert.rejects(loadPublicCover(photo.id, "full", signal), PhotoWithdrawn);
  await assert.rejects(loadPublicCover("..", "full", signal));
  assert.equal(calls.mock.calls.length, 2);
});

test("book opens on detailed signatures, simple names stay in the edition, other media retain their display", async (t) => {
  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => vite.close());
  const { PublicAlbum } = await vite.ssrLoadModule("/src/client/public-album.tsx");
  const render = (book: PublicDetail) =>
    renderToStaticMarkup(createElement(PublicAlbum, { book, page: "edition" }, "展桌"));
  const detail = render(item);
  for (const value of [
    "亲签扉页",
    "墨舟",
    "2025-03-01",
    "雾港",
    "给远行的人",
    "春日书展",
    "放大墨舟的亲签照片",
  ])
    assert.ok(detail.includes(value));
  assert.doesNotMatch(detail, /inscribed|src="blob:/);
  const simple = render({ ...item, signatures: [{ signer_name: "墨舟" }], images: undefined });
  assert.match(simple, /版本页/);
  assert.match(simple, /墨舟/);
  assert.doesNotMatch(simple, /亲签扉页|照片|album-tabs/);
  const other = render({ ...item, media_type: "vinyl" });
  assert.match(other, /展桌/);
  assert.match(other, /亲签扉页/);
  assert.match(other, /照片/);
  assert.doesNotMatch(other, /春日书展/);
});

test("an orphan or mismatched signature photo cannot appear on the title leaf", async (t) => {
  const response = {
    ...item,
    images: [
      { id: "orphan", image_type: "signature" },
      { id: "inscribed", image_type: "detail" },
    ],
  };
  t.mock.method(globalThis, "fetch", async () => Response.json({ item: response }));
  const book = await loadPublicDetail("test", new AbortController().signal);
  assert.deepEqual(book?.images, [{ id: "inscribed", image_type: "detail" }]);
  assert.equal(book?.signatures[0]?.image_id, undefined);
});
