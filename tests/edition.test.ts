import assert from "node:assert/strict";
import { test } from "node:test";
import { editionRows, swipePage } from "../src/client/edition.ts";

const sparse = {
  id: "example",
  title: "云海",
  original_title: null,
  creator: " ",
  publisher_or_label: null,
  region: null,
  language: null,
  release_year: null,
  edition_note: null,
  has_signed: false,
  signatures: [{ signer_name: "甲", inscription: "私密" }],
};

test("sparse editions omit missing rows and hidden signatures", () => {
  assert.deepEqual(editionRows(sparse), []);
  assert.deepEqual(editionRows({ ...sparse, has_signed: true, signatures: [] }), []);
});

test("edition credits only list authorized names and public metadata", () => {
  assert.deepEqual(
    editionRows({
      ...sparse,
      has_signed: true,
      release_year: 1990,
      signatures: [...sparse.signatures, { signer_name: "乙" }],
    }),
    [
      ["年份", 1990],
      ["亲签", "甲、乙"],
    ],
  );
});

test("horizontal swipes change pages without hijacking vertical reading", () => {
  assert.equal(swipePage(45, 0), "plate");
  assert.equal(swipePage(-60, 14), "edition");
  assert.equal(swipePage(35, 0), undefined);
  assert.equal(swipePage(-73, 91), undefined);
});
