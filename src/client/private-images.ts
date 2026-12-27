import { type ImageList, type ImageType, imageTypes } from "../shared/private-images.ts";
import type { Session } from "./books.ts";

export class ImageError extends Error {}

export function checkImages(list: ImageList, expected: number) {
  if (
    list.revision !== expected ||
    !Array.isArray(list.images) ||
    !list.images.every(
      (image) =>
        image &&
        typeof image.id === "string" &&
        image.id &&
        imageTypes.includes(image.image_type) &&
        (image.caption === null || typeof image.caption === "string"),
    )
  )
    throw new Error();
  return list;
}

type Operation =
  | { id: string; size: "thumb" | "full" }
  | { id: string; revision: number }
  | { id: string; revision: number; image_type: ImageType }
  | FormData;

export async function requestImages(
  session: Session,
  item: string,
  signal: AbortSignal,
  expire: () => void,
  operation?: Operation,
) {
  const url = `/api/admin/items/${encodeURIComponent(item)}/images`;
  const path =
    operation && "id" in operation
      ? "/" +
        encodeURIComponent(operation.id) +
        ("size" in operation ? `?size=${operation.size}` : "")
      : "";
  const headers = { "X-CSRF-Token": session.csrfToken };
  const response = await fetch(url + path, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([signal, session.signal, AbortSignal.timeout(60000)]),
    ...(operation instanceof FormData
      ? { method: "POST", headers, body: operation }
      : operation && "revision" in operation
        ? {
            method: "image_type" in operation ? "PATCH" : "DELETE",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({
              revision: operation.revision,
              image_type: "image_type" in operation ? operation.image_type : undefined,
            }),
          }
        : {}),
  });
  if (response.status === 401 || response.status === 403) expire();
  if (response.status === 400 || response.status === 413)
    throw new ImageError("图片格式或大小不符合要求，请换一张。");
  if (response.status === 409) {
    const { error } = await response.json();
    if (error === "signature_conflict")
      throw new ImageError("图片已关联签名档案，无法执行此操作。");
    if (error === "image_conflict")
      throw new ImageError("该用途已有图片，请先将原图改为实拍或直接换图。");
  }
  if (!response.ok) throw new Error();
  return response;
}

// Canvas can emit an extended WebP container with a colour profile.
// Keep just the static frame and its optional alpha plane. VP8L includes
// alpha in the image itself. Lossy WebP requires VP8X + ALPH + VP8.
export async function staticWebp(blob: Blob) {
  const bytes = await blob.arrayBuffer();
  const view = new DataView(bytes);
  let header: ArrayBuffer | undefined;
  let alpha: ArrayBuffer | undefined;
  for (let pos = 12; pos + 8 <= bytes.byteLength; ) {
    const tag = view.getUint32(pos);
    const length = view.getUint32(pos + 4, true);
    const end = pos + 8 + length + (length % 2);
    if (end > bytes.byteLength) break;
    if (tag === 0x56503858 && length === 10) {
      // VP8X
      header = bytes.slice(pos, end);
      new DataView(header).setUint32(8, 0x10000000); // Only the alpha flag.
    }
    if (tag === 0x414c5048) alpha = bytes.slice(pos, end); // ALPH
    if (tag === 0x56503820 || tag === 0x5650384c) {
      // VP8 or VP8L
      if (alpha && (!header || tag !== 0x56503820)) throw new Error();
      const parts =
        alpha && header ? [header, alpha, bytes.slice(pos, end)] : [bytes.slice(pos, end)];
      view.setUint32(4, 4 + parts.reduce((n, part) => n + part.byteLength, 0), true);
      return new Blob([bytes.slice(0, 12), ...parts], { type: "image/webp" });
    }
    pos = end;
  }
  throw new Error();
}

async function encode(bitmap: ImageBitmap, edge: number, quality: number) {
  const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) throw new Error();
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  let result = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/webp", quality),
  );
  if (result?.type !== "image/webp") {
    const { default: encodeWebp } = await import("@jsquash/webp/encode.js");
    const bytes = await encodeWebp(ctx.getImageData(0, 0, canvas.width, canvas.height), {
      quality: Math.round(quality * 100),
    });
    result = new Blob([bytes], { type: "image/webp" });
  }
  canvas.width = canvas.height = 0;
  return staticWebp(result);
}

export async function imageForm(
  file: File,
  type: ImageType,
  revision: number,
  caption: string,
  replace?: string,
) {
  const form = await photoForm(file, revision, type === "cover" ? "cover" : "detail");
  form.set("image_type", type);
  if (caption.trim()) form.set("caption", caption.trim());
  if (replace) form.set("replace_id", replace);
  return form;
}

export async function photoForm(
  file: File,
  revision: string | number,
  kind: "cover" | "detail" | "shelf",
) {
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const full =
        kind === "detail"
          ? await encode(bitmap, 2000, 0.85)
          : await encode(bitmap, kind === "cover" ? 1000 : 1600, 0.82);
      const thumb = await encode(bitmap, 360, 0.75);
      if (full.size > 4194304 || thumb.size > 524288)
        throw new ImageError("压缩后图片仍过大，请裁剪后重试。");
      const form = new FormData();
      form.set("full", full, "full.webp");
      form.set("thumb", thumb, "thumb.webp");
      form.set("revision", String(revision));
      return form;
    } finally {
      bitmap.close();
    }
  } catch (error) {
    if (error instanceof ImageError) throw error;
    throw new ImageError("无法读取图片，请尝试 JPEG、PNG 或 WebP。");
  }
}

export async function imageUrl(response: Response, signal: AbortSignal) {
  const blob = await response.blob();
  signal.throwIfAborted();
  if (blob.type !== "image/webp") throw new Error();
  const url = URL.createObjectURL(blob);
  signal.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true });
  return url;
}
