import { isMedia, type Media, type Metadata, record, type TextKey } from "./media.ts";

// The preview and visitor API share the same positive list. Omit identifiers,
// box condition, variant counts, free-form notes and unknown imported fields.
export const publicTextKeys: Record<Media, readonly TextKey[]> = {
  book: [],
  vinyl: ["rpm", "size", "color"],
  game: ["platform", "format"],
  figure: ["ip", "character", "manufacturer", "line", "scale"],
  model_kit: ["series", "subject", "manufacturer", "grade", "scale"],
  gacha: ["ip", "wave"],
  other: [],
};

export function publicMetadata(media: Media, metadata?: Metadata): Metadata {
  const out: Metadata = {};
  if (!isMedia(media) || !record(metadata)) return out;
  for (const key of publicTextKeys[media]) {
    const value = metadata[key];
    if (typeof value === "string" && value.trim() && value.length <= 200 && !value.includes("\0"))
      out[key] = value.trim();
  }
  if (
    media === "model_kit" &&
    (metadata.display_style === "box" || metadata.display_style === "case")
  )
    out.display_style = metadata.display_style;
  if (media === "vinyl" && typeof metadata.has_obi === "boolean") out.has_obi = metadata.has_obi;
  return out;
}
