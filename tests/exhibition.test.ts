import assert from "node:assert/strict";
import { test } from "node:test";
import { adjacentBook, exhibitionState, swipeStep } from "../src/client/exhibition-state.ts";

const visible = [{ id: "a" }, { id: "b" }, { id: "c" }];

test("the unfiltered public count determines the scene, even for zero matches", () => {
  assert.equal(exhibitionState(0, []).scene, "empty");
  assert.equal(exhibitionState(1, []).scene, "desk");
  assert.equal(exhibitionState(5, visible).scene, "desk");
  assert.equal(exhibitionState(6, visible.slice(0, 1)).scene, "wall");
  assert.equal(exhibitionState(6, []).scene, "wall");
});

test("selection follows the public id and falls back to the first available result", () => {
  assert.equal(exhibitionState(10, visible, "c").current, 2);
  assert.equal(exhibitionState(10, visible.slice(1), "c").current, 1);
  assert.equal(exhibitionState(10, visible, "removed").current, 0);
  assert.equal(exhibitionState(10, visible).current, 0);
});

test("the desk wraps in both directions and handles one book", () => {
  assert.equal(adjacentBook(visible, 0, -1), visible[2]);
  assert.equal(adjacentBook(visible, 2, 1), visible[0]);
  assert.equal(adjacentBook(visible, 1, 0), visible[1]);
  assert.equal(adjacentBook(visible.slice(0, 1), 0, 1), visible[0]);
});

test("horizontal swipes turn the desk, taps and vertical scrolling do not", () => {
  assert.equal(swipeStep(0, 0), 0);
  assert.equal(swipeStep(-32, 0), 0);
  assert.equal(swipeStep(-33, 0), 1);
  assert.equal(swipeStep(33, 0), -1);
  assert.equal(swipeStep(52, 40), 0);
  assert.equal(swipeStep(-53, -40), 1);
  assert.equal(swipeStep(-40, 120), 0);
});
