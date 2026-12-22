import assert from "node:assert/strict";
import { test } from "node:test";
import { displayImage } from "../src/client/display-image.ts";
import type { ImageType } from "../src/shared/private-images.ts";

const photo = (image_type: ImageType) => ({ id: image_type, caption: null, image_type });
test("no signature or spine becomes a cover, even as the only available image", () => {
  for (const media of ["vinyl", "book", "game", "figure", "other", "gacha"] as const)
    assert.equal(
      displayImage(media, [photo("spine"), photo("signature"), photo("obi")]),
      undefined,
    );
});
test("objects can use a detail shot, while books wait for a dedicated cover", () => {
  const detail = photo("detail"),
    cover = photo("cover");
  assert.equal(displayImage("book", [detail]), undefined);
  assert.equal(displayImage("figure", [detail]), detail);
  assert.equal(displayImage("game", [detail, cover]), cover);
});
