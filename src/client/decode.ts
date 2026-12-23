import {
  BarcodeFormat,
  BinaryBitmap,
  DecodeHintType,
  HybridBinarizer,
  MultiFormatOneDReader,
  NotFoundException,
  RGBLuminanceSource,
} from "@zxing/library";

export function decoder() {
  const formats = [BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A];
  const hints = new Map([[DecodeHintType.POSSIBLE_FORMATS, formats]]);
  const reader = new MultiFormatOneDReader(hints);
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Camera frame unavailable");
  return (video: HTMLVideoElement) => {
    if (!video.videoWidth || video.readyState < 2) return;
    // Sample the central strip shown in the viewfinder, without encoding or storing frames.
    const width = video.videoWidth;
    const height = Math.min(video.videoHeight, Math.ceil(width / 4));
    canvas.width = width;
    canvas.height = height;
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
    const pixels = context.getImageData(0, 0, width, height).data;
    const image = new RGBLuminanceSource(new Int32Array(pixels.buffer), width, height);
    try {
      return reader.decode(new BinaryBitmap(new HybridBinarizer(image)), hints).getText();
    } catch (error) {
      if (!(error instanceof NotFoundException)) throw error;
    } finally {
      reader.reset();
    }
  };
}
