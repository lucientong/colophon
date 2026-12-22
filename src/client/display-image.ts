import type { Media } from "../shared/media.ts";
import type { PrivateImage } from "../shared/private-images.ts";

// A signature is shown only on the selected archive page or in the gallery.
export function displayImage(media: Media, images: readonly PrivateImage[]) {
  return (
    images.find((p) => p.image_type === "cover") ??
    (media === "book" ? undefined : images.find((p) => p.image_type === "detail"))
  );
}
