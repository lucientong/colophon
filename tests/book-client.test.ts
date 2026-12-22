import assert from "node:assert/strict";
import { test } from "node:test";
import {
  batchVisibilityPatch,
  canPublishBook,
  canPublishSigner,
  copyBook,
  createShelfNotice,
  groupMatches,
  indexBooks,
  publicBookFields,
  requestBooks,
  visibilityPatch,
} from "../src/client/books.ts";
import type { Book } from "../src/shared/books.ts";

function sampleBook() {
  const metadata = {
    title: "雾港图鉴",
    creator: "陈南",
    original_title: null,
    aliases: "雾港,港口图鉴",
    publisher_or_label: "湖岸文库",
    edition_note: "初版",
    release_year: 1992,
    region: "香港",
    language: "中文",
    identifier_value: "0-000-00000-0",
  };
  const original: Book = {
    ...metadata,
    id: "first",
    status: "preorder",
    visibility: "public",
    revision: 2,
    shelf_location: "A-01",
    signer_name: "林深",
    signer_names: ["林深"],
    signer_editable: false,
    notes: "private memory",
    inscriptions: ["赠言"],
    media_type: "book",
    identifier_norm: "9780000000002",
    identifier_type: "ISBN10",
    created_at: "2022-05-01",
    updated_at: "2022-06-01",
  };
  return { original, metadata };
}

test("a second copy reuses bibliographic fields only", () => {
  const { original, metadata } = sampleBook();
  assert.deepEqual(indexBooks([original]), [original]);
  const other = {
    ...original,
    id: "second",
    identifier_value: "9780306406157",
    identifier_norm: "9780306406157",
  };
  assert.deepEqual(groupMatches([original, other], "0000000000"), [
    { heading: "同码藏书", books: [original] },
    { heading: "其他版本", books: [other] },
  ]);
  assert.deepEqual(groupMatches([original, other], "雾港"), [
    { heading: "", books: [original, other] },
  ]);
  assert.deepEqual(copyBook(original), { ...metadata, status: "owned" });
});

test("book writes send the session proof once, with no redirect or cache", async (t) => {
  const controller = new AbortController();
  const session = { csrfToken: "test-only", signal: controller.signal };
  const calls = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 403 }));
  await requestBooks(session);
  await requestBooks(session, { method: "DELETE", id: "alpha", body: { revision: 3 } });
  const [read, write] = calls.mock.calls;
  assert.equal(calls.mock.callCount(), 2);
  assert.equal(read?.arguments[0], "/api/admin/index");
  assert.equal(read?.arguments[1]?.headers, undefined);
  assert.equal(read?.arguments[1]?.cache, "no-store");
  assert.equal(read?.arguments[1]?.redirect, "error");
  assert.equal(write?.arguments[0], "/api/admin/items/alpha");
  const options = write?.arguments[1];
  assert.equal(options?.cache, "no-store");
  assert.equal(options?.redirect, "error");
  assert.equal(options?.method, "DELETE");
  assert.equal(new Headers(options?.headers).get("X-CSRF-Token"), session.csrfToken);
  assert.equal(options?.body, JSON.stringify({ revision: 3 }));
  controller.abort();
  assert.equal(options?.signal?.aborted, true);
});

test("an unavailable or incomplete index is distinct from an empty library", () => {
  assert.deepEqual(indexBooks([]), []);
  for (const invalid of [undefined, null, {}, [null], [{ id: "partial", title: "雾港" }]]) {
    assert.throws(() => indexBooks(invalid), /Invalid book index/);
  }
});

test("only reviewed book fields reach the preview and signer publication requires opt-in", () => {
  const { original } = sampleBook();
  const saved: Book = {
    ...original,
    visibility: "private",
    signer_editable: true,
    inscriptions: undefined,
  };
  assert.deepEqual(publicBookFields(saved), {
    media_type: "book",
    metadata: {},
    title: "雾港图鉴",
    original_title: null,
    creator: "陈南",
    publisher_or_label: "湖岸文库",
    region: "香港",
    language: "中文",
    release_year: 1992,
    edition_note: "初版",
  });
  const publish = {
    revision: 2,
    visibility: "public",
    confirm_public: true,
    publish_signer: false,
  };
  assert.deepEqual(visibilityPatch(saved), publish);
  assert.deepEqual(visibilityPatch(saved, true), { ...publish, publish_signer: true });
  assert.deepEqual(
    visibilityPatch({ ...saved, signer_names: [], signer_name: null }, true),
    publish,
  );
  const illustrated = { ...saved, has_images: true };
  assert.deepEqual(visibilityPatch(illustrated), publish);
  assert.deepEqual(visibilityPatch(illustrated, true, "cover-1"), {
    ...publish,
    publish_signer: true,
    cover_id: "cover-1",
  });
  for (const archive of [
    { ...saved, signer_editable: false },
    { ...saved, signer_names: ["签名人", "译者"] },
    { ...saved, inscriptions: ["私密题词"] },
  ]) {
    assert.equal(canPublishBook(archive), true);
    assert.equal(canPublishSigner(archive), false);
    assert.deepEqual(visibilityPatch(archive, true), publish);
  }
  assert.equal(canPublishBook(original), false);
  assert.deepEqual(visibilityPatch(original, true), { revision: 2, visibility: "private" });
});

test("success notices expire three seconds after the latest save, even for the same title", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const messages: string[] = [];
  const { announce, cancel } = createShelfNotice((text) => messages.push(text));
  const saved = "已保存《雾港图鉴》";
  announce(saved);
  t.mock.timers.tick(1500);
  announce(saved);
  t.mock.timers.tick(2999);
  assert.deepEqual(messages, [saved, saved]);
  t.mock.timers.tick(1);
  assert.deepEqual(messages, [saved, saved, ""]);

  announce("已删除这一本");
  cancel();
  t.mock.timers.tick(3000);
  assert.equal(messages.at(-1), "已删除这一本");
});

test("all media can publish basic details without leaking archive metadata", () => {
  const { original } = sampleBook();
  for (const [media_type, expected] of [
    ["book", {}],
    ["other", {}],
    ["vinyl", { rpm: "45", size: "7", color: "蓝", has_obi: false }],
    ["game", { platform: "掌机", format: "卡带" }],
    ["figure", { ip: "云", character: "雨", manufacturer: "花", line: "风", scale: "1/7" }],
    ["gacha", { ip: "云", wave: "第二弹" }],
  ] as const) {
    const item: Book = {
      ...original,
      media_type,
      visibility: "private",
      has_images: true,
      metadata: {
        ...expected,
        discogs_id: "private",
        igdb_id: "private",
        condition: "private",
        box_status: "private",
        jan_code: "private",
        variants: [{ id: "secret", name: "private", secret: true, qty: 3 }],
      },
    };
    assert.equal(canPublishBook(item), true);
    assert.deepEqual(publicBookFields(item).metadata, expected);
    assert.deepEqual(visibilityPatch(item, true), {
      revision: 2,
      visibility: "public",
      confirm_public: true,
      publish_signer: false,
    });
  }
});
test("batch visibility sends only reviewed references and requires matching visibility", () => {
  const { original } = sampleBook();
  const item: Book = { ...original, visibility: "private", has_images: true };
  const items = [{ id: "first", revision: 2 }];
  assert.deepEqual(batchVisibilityPatch([item], "public"), {
    items,
    visibility: "public",
    confirm_public: true,
  });
  assert.deepEqual(batchVisibilityPatch([original], "private"), { items, visibility: "private" });
  const many = Array.from({ length: 101 }, (_, i) => ({ ...item, id: String(i) }));
  assert.equal(batchVisibilityPatch(many.slice(0, 100), "public").items.length, 100);
  for (const selection of [[], [item, original], many])
    assert.throws(() => batchVisibilityPatch(selection, "public"));
});
