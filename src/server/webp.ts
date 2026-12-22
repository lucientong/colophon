// The client flattens onto an opaque canvas. Accept only one still frame,
// excluding VP8X, animation, profiles, EXIF, XMP and trailing RIFF chunks.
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
  const length = le(16);
  if (
    four(0) !== 0x52494646 ||
    le(4) !== bytes.byteLength - 8 ||
    four(8) !== 0x57454250 ||
    length + 20 + (length % 2) !== bytes.byteLength ||
    (length % 2 && view.getUint8(bytes.byteLength - 1))
  )
    return;
  let w: number, h: number;
  if (four(12) === 0x56503820) {
    if (length <= 10 || (le(20) & 0x11) !== 0x10 || four(23) >>> 8 !== 0x9d012a) return;
    const firstPartition = (le(20) & 0xffffff) >>> 5;
    if (!firstPartition || firstPartition + 10 >= length) return;
    w = view.getUint16(26, true);
    h = view.getUint16(28, true);
  } else if (four(12) === 0x5650384c && length > 5 && view.getUint8(20) === 0x2f) {
    const bits = le(21);
    if (bits >>> 28) return;
    w = (bits & 0x3fff) + 1;
    h = ((bits >>> 14) & 0x3fff) + 1;
  } else return;
  if (w && h && Math.max(w, h) <= maxEdge) return bytes;
}
