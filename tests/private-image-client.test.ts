import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkImages,
  imageForm,
  imageUrl,
  requestImages,
  staticWebp,
} from "../src/client/private-images.ts";

test("client sends only two resized static WebPs without source metadata", async (t) => {
  const source = new File(["private original"], "location.jpg");
  const draws: number[][] = [];
  let closed = 0;
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage() {}, fillRect() {} }),
    toBlob(callback: (blob: Blob) => void, type: string, quality: number) {
      draws.push([this.width, this.height, quality]);
      callback(
        new Blob(["RIFF....WEBPICCP\x04\0\0\0privVP8 \x02\0\0\0abEXIF\x04\0\0\0priv"], { type }),
      );
    },
  };
  Object.assign(globalThis, {
    createImageBitmap: async () => ({
      width: 1800,
      height: 3000,
      close() {
        closed++;
      },
    }),
    document: { createElement: () => canvas },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "document");
    Reflect.deleteProperty(globalThis, "createImageBitmap");
  });
  const form = await imageForm(source, "signature", 3, "  落款  ", "previous");
  await imageForm(source, "cover", 4, "");
  assert.equal(closed, 2);
  assert.deepEqual(draws, [
    [1200, 2000, 0.85],
    [216, 360, 0.75],
    [600, 1000, 0.82],
    [216, 360, 0.75],
  ]);
  assert.deepEqual(
    [...form.keys()],
    ["full", "thumb", "revision", "image_type", "caption", "replace_id"],
  );
  assert.equal(form.get("caption"), "落款");
  assert.equal(form.get("replace_id"), "previous");
  assert.equal(form.get("revision"), "3");
  for (const name of ["full", "thumb"]) {
    const file = form.get(name);
    assert.ok(file instanceof File);
    assert.equal(file.name, `${name}.webp`);
    assert.equal(file.type, "image/webp");
    assert.equal(await file.text(), "RIFF\x0e\0\0\0WEBPVP8 \x02\0\0\0ab");
  }
  await assert.rejects(staticWebp(source));
});

test("authenticated image requests use fresh versions, no redirects, no cache", async (t) => {
  const signal = new AbortController().signal;
  const session = { signal, csrfToken: "test-only" };
  const expire = t.mock.fn();
  const fetches = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 403 }),
  );
  const upload = new FormData();
  await assert.rejects(requestImages(session, "a/b", signal, expire, { id: "c/d", size: "thumb" }));
  await assert.rejects(requestImages(session, "a/b", signal, expire, upload));
  await assert.rejects(requestImages(session, "a/b", signal, expire, { id: "c/d", revision: 8 }));
  assert.equal(expire.mock.callCount(), 3);
  const [read, post, remove] = fetches.mock.calls;
  assert.equal(read?.arguments[0], "/api/admin/items/a%2Fb/images/c%2Fd?size=thumb");
  assert.equal(read?.arguments[1]?.cache, "no-store");
  assert.equal(read?.arguments[1]?.redirect, "error");
  assert.deepEqual(post?.arguments[1]?.headers, { "X-CSRF-Token": "test-only" });
  assert.equal(post?.arguments[1]?.body, upload);
  assert.equal(remove?.arguments[1]?.method, "DELETE");
  assert.equal(remove?.arguments[1]?.body, '{"revision":8}');
  assert.throws(() => checkImages({ revision: 8, images: [] }, 9));
});

test("abort revokes active private URLs and blocks late responses", async (t) => {
  const controller = new AbortController();
  const revoke = t.mock.method(URL, "revokeObjectURL");
  const response = () => new Response("private", { headers: { "content-type": "image/webp" } });
  const url = await imageUrl(response(), controller.signal);
  controller.abort();
  assert.equal(revoke.mock.calls[0]?.arguments[0], url);
  await assert.rejects(imageUrl(response(), controller.signal));
});
