import assert from "node:assert/strict";
import { test } from "node:test";
import {
  copyBook,
  groupMatches,
  indexBooks,
  kitProgressInput,
  matchesKitProgress,
} from "../src/client/books.ts";
import type { Book } from "../src/shared/books.ts";
import { createBookSearch } from "../src/shared/search.ts";

const spec = { series: "云海", subject: "雨燕", grade: "HG", scale: "1/144", manufacturer: "南港" };
const kit: Book = {
  id: "first",
  media_type: "model_kit",
  title: "云海 雨燕",
  metadata: { ...spec, build_status: "completed", techniques: ["painting", "matte"] },
  status: "owned",
  visibility: "private",
  revision: 1,
  creator: null,
  original_title: null,
  publisher_or_label: null,
  identifier_value: "4900000000009",
  identifier_norm: "4900000000009",
  identifier_type: "EAN",
  language: null,
  region: null,
  edition_note: null,
  release_year: null,
  notes: "第一盒",
  shelf_location: "A2",
  signer_name: null,
  signer_names: [],
  signer_editable: true,
  created_at: "2026-01-01",
  updated_at: "2026-01-01",
};

test("copying a kit keeps its JAN and specification without the first box's work", () => {
  const next = copyBook(kit);
  assert.equal(next.media_type, "model_kit");
  assert.equal(next.identifier_value, kit.identifier_value);
  assert.deepEqual(next.metadata, spec);
  assert.equal(copyBook({ ...kit, metadata: { build_status: "sealed" } }).metadata, undefined);
  assert.equal(next.notes, undefined);
  assert.equal(next.shelf_location, undefined);
  assert.equal(kit.metadata?.build_status, "completed");
  assert.deepEqual(kit.metadata?.techniques, ["painting", "matte"]);
});

test("matching a JAN keeps separate boxes together and other grades in other versions", () => {
  const second = { ...kit, id: "second", metadata: { ...spec, build_status: "opened" } };
  const different = {
    ...kit,
    id: "third",
    identifier_value: "4900000000016",
    identifier_norm: "4900000000016",
    metadata: { ...spec, grade: "MG", scale: "1/100" },
  };
  const search = createBookSearch(indexBooks([kit, different, second]));
  const jan = kit.identifier_value ?? "";
  assert.deepEqual(groupMatches(search(jan), jan), [
    { heading: "同码模型", books: [kit, second] },
    { heading: "其他版本", books: [different] },
  ]);
});

test("progress filters count individual owned boxes and exclude pending orders", () => {
  const kits: Book[] = [
    kit,
    { ...kit, id: "sealed", metadata: { build_status: "sealed" } },
    { ...kit, id: "opened", metadata: { build_status: "opened" } },
    { ...kit, id: "pending", status: "preorder", metadata: spec },
    { ...kit, id: "unknown", metadata: spec },
  ];
  const ids = (key: string) =>
    kits.filter((book) => matchesKitProgress(book, key)).map((book) => book.id);
  assert.deepEqual(ids("backlog"), ["sealed", "opened"]);
  assert.deepEqual(ids("opened"), ["opened"]);
  assert.deepEqual(ids("completed"), ["first"]);
  assert.deepEqual(ids("unset"), ["unknown"]);
  assert.equal(ids("").length, kits.length);
});

test("reworking a kit can change its progress, clear techniques and explicitly remove status", () => {
  const fields = new FormData();
  fields.set("status", "owned");
  fields.set("build_status", "in_progress");
  fields.append("techniques", "decals");
  fields.append("techniques", "painting");
  assert.deepEqual(kitProgressInput(fields), {
    build_status: "in_progress",
    techniques: ["decals", "painting"],
  });
  const clear = { build_status: null, techniques: [] };
  for (const status of ["preorder", "wishlist"]) {
    fields.set("status", status);
    assert.deepEqual(kitProgressInput(fields), clear);
  }
  fields.set("status", "owned");
  fields.delete("techniques");
  assert.deepEqual(kitProgressInput(fields), { build_status: "in_progress", techniques: [] });
  fields.set("build_status", "");
  assert.deepEqual(kitProgressInput(fields), clear);
});
