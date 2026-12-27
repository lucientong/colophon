import assert from "node:assert/strict";
import { test } from "node:test";
import { type Corners, frame, projection } from "../src/client/cover-transform.ts";

test("a perspective crop preserves all four selected corners and bounds the longest edge", () => {
  const points: Corners = [
    { x: 0.3, y: 0.1 },
    { x: 0.7, y: 0.18 },
    { x: 0.89, y: 0.95 },
    { x: 0.04, y: 0.86 },
  ];
  const result = projection(points, 1200, 1600);
  assert.ok(result);
  assert.equal(result.height, 1000);
  points.forEach((p, i) => {
    const corner = frame[i];
    assert.ok(corner);
    const actual = result.sample(corner.x, corner.y);
    assert.ok(Math.abs(actual.x - p.x * 1199) < 1e-6);
    assert.ok(Math.abs(actual.y - p.y * 1599) < 1e-6);
  });
  const [a, b, c, d] = frame;
  assert.equal(projection([a, b, d, c], 600, 900), undefined);
  assert.equal(projection([a, a, c, d], 600, 900), undefined);
  assert.equal(projection([d, a, b, c], 600, 900)?.width, 900);
});
