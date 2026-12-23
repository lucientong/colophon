import assert from "node:assert/strict";
import { test } from "node:test";
import { rowStart, shelfLayout, shelfWindow } from "../src/client/shelf-layout.ts";

const books = Array.from({ length: 5000 }, (_, i) => ({
  title: `样本 ${i}`,
  cover_id: i % 37 === 3 ? `photo-${i}` : null,
}));

test("grid windows jump from the start to the middle and last partial row", () => {
  for (const columns of [2, 3, 4, 6]) {
    const slots = shelfLayout(books, 900, columns);
    const last = slots.at(-1)?.row ?? -1;
    assert.equal(shelfWindow(slots, -1, 2)[0], 0);
    assert.equal(shelfWindow(slots, last - 2, last + 1).at(-1), 4999);
    const middle = shelfWindow(slots, 200, 203);
    assert.equal(middle[0], 199 * columns);
    assert.equal(middle.length, 6 * columns);
    assert.equal(middle.at(-1), 205 * columns - 1);
    assert.equal(slots[4999]?.column, (4999 % columns) + 1);
  }
});

test("variable-width spines and face-out covers fit every shelf after resizing", () => {
  for (const width of [259, 320.5, 896]) {
    const slots = shelfLayout(books, width, 0);
    let row = 0;
    let used = 0;
    slots.forEach((slot, i) => {
      assert.equal(!slot.spine, i === 0 || !!books[i]?.cover_id);
      const size = slot.spine?.width ?? 175;
      if (slot.row !== row) {
        assert.ok(used + size > width);
        assert.equal(slot.row, ++row);
        assert.equal(rowStart(slots, row), i);
        used = 0;
      }
      assert.equal(slot.left, used);
      used += size;
      assert.ok(used <= width);
    });
    assert.equal(shelfWindow(slots, row, row).at(-1), 4999);
  }
});

test("only the focused item survives a distant jump, without duplicating visible items", () => {
  const slots = shelfLayout(books, 320, 2);
  const visible = shelfWindow(slots, 500, 503);
  assert.deepEqual(shelfWindow(slots, 500, 503, 1001), visible);
  assert.deepEqual(shelfWindow(slots, 500, 503, 0), [0, ...visible]);
  assert.deepEqual(shelfWindow(slots, 500, 503, 4999), [...visible, 4999]);
  assert.deepEqual(shelfWindow([], 0, 3, 1), []);
  assert.deepEqual(shelfWindow(slots.slice(0, 1), 0, 3, 4999), [0]);
});
