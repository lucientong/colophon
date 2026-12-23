import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clothShades,
  mixedShelf,
  rowStart,
  shelfLayout,
  shelfWindow,
} from "../src/client/shelf-layout.ts";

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

test("mixed shelves keep LPs slightly taller than hardbacks at phone and desktop widths", () => {
  const pair = [
    { title: "晨雾", media_type: "book" as const },
    { title: "风声", media_type: "vinyl" as const, metadata: { size: "12 英寸" } },
  ];
  for (const [width, pitch] of [
    [254, 214],
    [320.5, 250],
    [896, 288],
  ] as const) {
    const slots = mixedShelf(Array.from({ length: 2500 }, () => pair).flat(), width, pitch);
    const [book, record] = slots;
    assert.ok(book && record && book.row === record.row);
    assert.ok(record.width >= book.width / 0.76 && record.width < (book.width / 0.76) * 1.1);
    for (const [index, slot] of slots.entries()) {
      assert.ok(slot.left >= 0 && slot.left + slot.width <= width);
      const previous = slots[index - 1];
      if (previous?.row === slot.row) assert.ok(previous.left + previous.width < slot.left);
    }
    const end = slots.at(-1)?.row ?? -1;
    assert.equal(shelfWindow(slots, end, end).at(-1), 4999);
  }
});

test("adjacent cloth colors differ across repeated titles and window boundaries", () => {
  const repeated = Array.from({ length: 201 }, () => ({ title: "同名" }));
  const shades = clothShades(repeated);
  assert.ok(shades.every((shade, index) => shade !== shades.at(index - 1)));
  for (const slots of [
    shelfLayout(repeated, 560, 3),
    shelfLayout(repeated, 560, 0),
    mixedShelf(repeated, 560, 288),
  ]) {
    assert.deepEqual(
      slots.map((slot) => slot.shade),
      shades,
    );
  }
});
