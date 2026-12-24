// Accept a single static VP8/VP8L frame, or exactly VP8X + ALPH + VP8.
// No profiles, animation, metadata or trailing chunks are allowed.
export async function webp(file: FormDataEntryValue | null, maxBytes: number, maxEdge: number) {
  if (
    !file ||
    typeof file === "string" ||
    file.type !== "image/webp" ||
    file.size > maxBytes ||
    file.size < 26
  )
    return;
  const bytes = await file.arrayBuffer();
  const view = new DataView(bytes);
  const four = (offset: number) => view.getUint32(offset);
  const le = (offset: number) => view.getUint32(offset, true);
  if (four(0) !== 0x52494646 || le(4) !== bytes.byteLength - 8 || four(8) !== 0x57454250) return;
  function chunkEnd(pos: number) {
    const length = le(pos + 4);
    const end = pos + 8 + length + (length % 2);
    if (end > bytes.byteLength || (length % 2 && view.getUint8(end - 1))) return;
    return end;
  }

  let pos = 12;
  let canvasWidth = 0,
    canvasHeight = 0;
  if (four(pos) === 0x56503858) {
    if (bytes.byteLength < 40 || le(16) !== 10 || le(20) !== 0x10 || four(30) !== 0x414c5048)
      return;
    canvasWidth = (le(24) & 0xffffff) + 1;
    canvasHeight = (le(27) & 0xffffff) + 1;
    if (Math.max(canvasWidth, canvasHeight) > maxEdge) return;
    const end = chunkEnd(30);
    const flags = view.getUint8(38);
    // No reserved bits, preprocessing or compression modes beyond the spec.
    if (
      !end ||
      end + 8 > bytes.byteLength ||
      le(34) < 2 ||
      flags & 0xe2 ||
      (!(flags & 1) && le(34) !== 1 + canvasWidth * canvasHeight)
    )
      return;
    pos = end;
  }
  if (chunkEnd(pos) !== bytes.byteLength) return;
  const length = le(pos + 4);
  const data = pos + 8;
  let w: number, h: number;
  if (four(pos) === 0x56503820) {
    if (length <= 10 || (le(data) & 0x11) !== 0x10 || four(data + 3) >>> 8 !== 0x9d012a) return;
    const firstPartition = (le(data) & 0xffffff) >>> 5;
    if (!firstPartition || firstPartition + 10 >= length) return;
    w = view.getUint16(data + 6, true);
    h = view.getUint16(data + 8, true);
    if (canvasWidth && (canvasWidth !== w || canvasHeight !== h)) return;
  } else if (
    !canvasWidth &&
    four(pos) === 0x5650384c &&
    length > 5 &&
    view.getUint8(data) === 0x2f
  ) {
    const bits = le(data + 1);
    if (bits >>> 28) return;
    w = (bits & 0x3fff) + 1;
    h = ((bits >>> 14) & 0x3fff) + 1;
  } else return;
  if (w && h && Math.max(w, h) <= maxEdge) return bytes;
}
