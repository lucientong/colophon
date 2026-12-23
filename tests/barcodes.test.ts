import assert from "node:assert/strict";
import test from "node:test";
import { barcode, indexBarcodes } from "../src/client/barcodes.ts";
import type { Book } from "../src/shared/books.ts";

test("normalize checked ISBN, EAN, JAN and UPC without accepting arbitrary identifiers", () => {
  assert.equal(barcode("０－３０６－４０６１５－２")?.key, "9780306406157");
  assert.equal(barcode("0-8044-2957-x")?.key, "9780804429573");
  assert.equal(barcode("4901234567894")?.kind, "JAN");
  assert.equal(barcode("96385074")?.kind, "EAN-8");
  assert.equal(barcode("036000291452")?.key, "0036000291452");
  for (const raw of [
    "0-306-40615-3",
    "9780306406158",
    "96385073",
    "036000291453",
    "0000000000000",
    "ABC",
    "https://test.invalid/9780306406157",
  ])
    assert.equal(barcode(raw), undefined);
});

test("match all copies and legacy JAN metadata only once per item", () => {
  const books = [
    {
      identifier_value: "4901234567894",
      identifier_norm: "4901234567894",
      metadata: { jan_code: "4901234567894" },
    },
    { metadata: { jan_code: "4901234567894" } },
    { identifier_value: "0-306-40615-2" },
    { identifier_value: "036000291452" },
  ] as Book[];
  const matches = indexBarcodes(books);
  assert.deepEqual(matches.get("4901234567894"), books.slice(0, 2));
  assert.deepEqual(matches.get("9780306406157"), [books[2]]);
  assert.deepEqual(matches.get("0036000291452"), [books[3]]);
});
