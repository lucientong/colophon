import assert from "node:assert/strict";
import test from "node:test";
import { staticWebp } from "../src/client/private-images.ts";
import { webp } from "../src/server/webp.ts";

function wrap(...chunks: Buffer[]) {
  const data = Buffer.concat([Buffer.from("RIFF....WEBP"), ...chunks]);
  data.writeUInt32LE(data.length - 8, 4);
  return data;
}
function chunk(tag: string, payload: number[]) {
  const data = Buffer.alloc(8 + payload.length + (payload.length % 2));
  data.write(tag);
  data.writeUInt32LE(payload.length, 4);
  data.set(payload, 8);
  return data;
}
const pixel = Buffer.from(
  "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
  "base64",
).subarray(12);
const header = chunk("VP8X", [16, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const alpha = chunk("ALPH", [0, 110]);
const profile = chunk("ICCP", [1, 2, 3, 4]);
const exif = chunk("EXIF", [1, 2, 3]);
const file = (data: Uint8Array) =>
  new File([new Uint8Array(data)], "test.webp", { type: "image/webp" });

test("WebP cleanup preserves alpha and removes profile and EXIF from the static frame", async () => {
  const extended = Buffer.from(header);
  extended[8] = 0x38;
  const source = wrap(extended, profile, alpha, pixel, exif);
  const clean = await staticWebp(file(source));
  const safe = wrap(header, alpha, pixel);
  assert.deepEqual(Buffer.from(await clean.arrayBuffer()), safe);
  assert.ok(await webp(file(safe), 4096, 1));
  assert.equal(await webp(file(source), 4096, 1), undefined);
  assert.equal(await webp(file(safe), safe.length - 1, 1), undefined);
});
test("only one matching static alpha plane is allowed", async () => {
  const unsafe = [
    wrap(header, pixel),
    wrap(alpha, pixel),
    wrap(header, alpha, alpha, pixel),
    wrap(header, alpha, pixel, exif),
    wrap(header, chunk("ALPH", [0, 1, 2]), pixel),
    wrap(header, chunk("ANIM", [0, 0]), pixel),
  ];
  for (const [offset, value] of [
    [20, 18],
    [21, 1],
    [24, 1],
    [27, 1],
    [38, 2],
    [38, 0x20],
    [34, 254],
  ] as const) {
    const bad = wrap(header, alpha, pixel);
    bad[offset] = value;
    unsafe.push(bad);
  }
  const full = wrap(header, alpha, pixel);
  for (let size = 12; size < full.length; size++) unsafe.push(wrap(full.subarray(12, size)));
  for (const data of unsafe) assert.equal(await webp(file(data), 4096, 360), undefined);
});
