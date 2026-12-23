import assert from "node:assert/strict";
import test from "node:test";
import {
  canGrantImage,
  grantSnapshot,
  loadGrants,
  saveGrants,
  toggleGrant,
} from "../src/client/grants.ts";
import type { PrivateImage } from "../src/shared/private-images.ts";
import type { SignatureRecord } from "../src/shared/signatures.ts";

const entry: SignatureRecord = {
  id: "simple",
  signer_name: "甲",
  signed_date: null,
  signed_location: null,
  story_note: null,
  inscription: null,
  image_id: null,
};
const photo: PrivateImage = {
  id: "photo",
  image_type: "signature",
  caption: "private caption",
  linked: true,
};
const cover: PrivateImage = { id: "cover", image_type: "cover", caption: null };
const list = { revision: 5, images: [cover, photo] };
const archive = {
  revision: 5,
  photos: [{ id: photo.id, caption: photo.caption }],
  signatures: [
    entry,
    { ...entry, id: "first", signer_name: "乙", image_id: photo.id, signed_location: "地点" },
    { ...entry, id: "second", signer_name: "丙", image_id: photo.id, story_note: "故事" },
  ],
};
const grants = { revision: 5, image_ids: [cover.id], signature_ids: [entry.id] };

test("existing basic signature and cover grants do not opt in any new content", () => {
  const snapshot = grantSnapshot(5, list, archive, grants);
  assert.deepEqual(snapshot.initial, { image_ids: ["cover"], signature_ids: ["simple"] });
  const first = toggleGrant(snapshot.initial, "signature_ids", "first", snapshot);
  assert.equal(canGrantImage(photo, snapshot.signatures, first.signature_ids), false);
  const both = toggleGrant(first, "signature_ids", "second", snapshot);
  assert.deepEqual(both.image_ids, ["cover"]);
  const selected = toggleGrant(both, "image_ids", "photo", snapshot);
  assert.deepEqual(selected.image_ids, ["cover", "photo"]);
  const revoked = toggleGrant(selected, "signature_ids", "first", snapshot);
  assert.deepEqual(revoked.image_ids, ["cover"]);
  assert.deepEqual(toggleGrant(revoked, "signature_ids", "first", snapshot).image_ids, ["cover"]);
  assert.equal(canGrantImage(photo, [], []), false);
  assert.equal(canGrantImage({ ...cover, linked: true }, [], []), false);
});

test("any changed version, duplicate grant or missing archive content prevents replacement", () => {
  assert.throws(() => grantSnapshot(5, { ...list, revision: 4 }, archive, grants));
  assert.throws(() => grantSnapshot(5, list, { ...archive, revision: 6 }, grants));
  assert.throws(() => grantSnapshot(5, list, archive, { ...grants, revision: 6 }));
  assert.throws(() =>
    grantSnapshot(5, list, archive, { ...grants, image_ids: ["cover", "cover"] }),
  );
  assert.throws(() => grantSnapshot(5, list, archive, { ...grants, signature_ids: ["missing"] }));
  assert.throws(() => grantSnapshot(5, list, { ...archive, signatures: [] }, grants));
});

function access() {
  return {
    session: { csrfToken: "only-for-tests", signal: new AbortController().signal },
    book: { id: "demo", revision: 5 },
    onExpire: () => {},
  };
}

test("review reads three protected resources and submits only the complete allowlists", async (t) => {
  const owner = access();
  const empty = { image_ids: [], signature_ids: [] };
  const responses = new Map<string, unknown>([
    ["images", list],
    ["signatures", archive],
    ["grants", grants],
  ]);
  const fetcher = t.mock.method(globalThis, "fetch", async (url: string, opts: RequestInit) => {
    assert.equal(opts.cache, "no-store");
    assert.equal(opts.redirect, "error");
    if (opts.method === "PATCH") {
      assert.equal(url, "/api/admin/items/demo/grants");
      assert.equal(new Headers(opts.headers).get("X-CSRF-Token"), owner.session.csrfToken);
      assert.deepEqual(JSON.parse(String(opts.body)), {
        ...empty,
        revision: 5,
        confirm_public: true,
      });
      return Response.json({ item: { id: "demo", revision: 6, visibility: "public" } });
    }
    return Response.json(responses.get(url.slice(url.lastIndexOf("/") + 1)));
  });
  const snapshot = await loadGrants(owner, owner.session.signal);
  assert.deepEqual(snapshot.initial.signature_ids, ["simple"]);
  assert.equal(fetcher.mock.callCount(), 3);
  assert.equal((await saveGrants(owner, empty)).revision, 6);
});

test("a conflict cannot be mistaken for a successful write and unauthorized responses expire the session", async (t) => {
  let status = 409;
  const onExpire = t.mock.fn();
  const owner = { ...access(), onExpire };
  const empty = { image_ids: [], signature_ids: [] };
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status }));
  await assert.rejects(saveGrants(owner, empty));
  assert.equal(onExpire.mock.callCount(), 0);
  for (status of [401, 403]) await assert.rejects(saveGrants(owner, empty));
  assert.equal(onExpire.mock.callCount(), 2);
});
