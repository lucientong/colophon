import {
  BarcodeFormat,
  BinaryBitmap,
  DecodeHintType,
  HybridBinarizer,
  MultiFormatOneDReader,
  NotFoundException,
  RGBLuminanceSource,
} from "@zxing/library";

function scanSurface() {
  const formats = [BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A];
  const hints = new Map<DecodeHintType, BarcodeFormat[] | boolean>([
    [DecodeHintType.POSSIBLE_FORMATS, formats],
  ]);
  const reader = new MultiFormatOneDReader(hints);
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Camera frame unavailable");

  const read = (full: boolean) => {
    hints.set(DecodeHintType.TRY_HARDER, full);
    const { width, height } = canvas;
    const pixels = context.getImageData(0, 0, width, height).data;
    const image = new RGBLuminanceSource(new Int32Array(pixels.buffer), width, height);
    // Some record sleeves use pale bars on a black background.
    for (const source of [image, image.invert()]) {
      try {
        return reader.decode(new BinaryBitmap(new HybridBinarizer(source)), hints).getText();
      } catch (error) {
        if (!(error instanceof NotFoundException)) throw error;
      } finally {
        reader.reset();
      }
    }
  };
  return { canvas, context, read };
}

export function decoder() {
  const { canvas, context, read } = scanSurface();
  let frame = 0;
  return (video: HTMLVideoElement) => {
    if (!video.videoWidth || !video.videoHeight || video.readyState < 2) return;
    // Sample the strip in the viewfinder, with a wider search about once per second.
    const width = video.videoWidth;
    const height = Math.min(video.videoHeight, Math.ceil(width / 3));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    context.drawImage(
      video,
      0,
      (video.videoHeight - height) / 2,
      width,
      height,
      0,
      0,
      width,
      height,
    );
    return read(++frame % 5 === 0);
  };
}

export async function decodePhoto(file: File, signal: AbortSignal) {
  signal.throwIfAborted();
  const { canvas, context, read } = scanSurface();
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    // A photo has no viewfinder. Search the entire image, including sideways labels.
    for (const sideways of [false, true]) {
      signal.throwIfAborted();
      canvas.width = sideways ? height : width;
      canvas.height = sideways ? width : height;
      if (sideways) context.setTransform(0, 1, -1, 0, height, 0);
      context.drawImage(bitmap, 0, 0, width, height);
      const value = read(true);
      if (value) return value;
    }
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}
