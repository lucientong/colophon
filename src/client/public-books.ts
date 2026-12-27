import {
  isMedia,
  type Media,
  type Metadata,
  mediaKeywords,
  mediaNames,
  record,
} from "../shared/media.ts";
import { publicMetadata } from "../shared/public-media.ts";
import type { SignatureFields } from "../shared/signatures.ts";

export type PublicBook = {
  media_type?: Media;
  metadata?: Metadata;
  cover_id?: string | null;
  spine_id?: string;
  id: string;
  title: string;
  original_title: string | null;
  creator: string | null;
  publisher_or_label: string | null;
  region: string | null;
  language: string | null;
  release_year: number | null;
  edition_note: string | null;
  has_signed: boolean;
};

export type PublicSignature = Pick<SignatureFields, "signer_name"> & Partial<SignatureFields>;
export const photoNames = {
  title_page: "扉页",
  spine: "书脊",
  signature: "亲签",
  obi: "侧标",
  detail: "实拍",
};
export type PublicPhoto = { id: string; image_type: keyof typeof photoNames };
export type PublicDetail = PublicBook & { signatures: PublicSignature[]; images?: PublicPhoto[] };

function validId(value: unknown): value is string {
  return (
    typeof value === "string" && !!value.trim() && !/^\.{1,2}$/.test(value) && !value.includes("\0")
  );
}

function fetchPublic(path: string, signal: AbortSignal) {
  return fetch(`/api/public/${path}`, {
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
}

// Keep the visitor view and its search fields independent from the private index.
function publicFields(book: PublicBook): PublicBook {
  const {
    id,
    title,
    original_title,
    creator,
    publisher_or_label,
    region,
    language,
    release_year,
    edition_note,
    has_signed,
    media_type,
    metadata,
    cover_id,
    spine_id,
  } = book;
  if (
    (media_type !== undefined && !isMedia(media_type)) ||
    (metadata !== undefined && !record(metadata)) ||
    (spine_id !== undefined && !validId(spine_id)) ||
    (cover_id != null && !validId(cover_id)) ||
    !validId(id) ||
    typeof title !== "string" ||
    !title ||
    typeof has_signed !== "boolean" ||
    !(release_year === null || Number.isInteger(release_year)) ||
    ![original_title, creator, publisher_or_label, region, language, edition_note].every(
      (field) => field === null || typeof field === "string",
    )
  )
    throw new Error("Invalid public book");
  return {
    ...(media_type && { media_type, metadata: publicMetadata(media_type, metadata) }),
    ...(spine_id && { spine_id }),
    ...(cover_id !== undefined && { cover_id }),
    id,
    title,
    original_title,
    creator,
    publisher_or_label,
    region,
    language,
    release_year,
    edition_note,
    has_signed,
  };
}

export async function loadPublicBooks(signal: AbortSignal): Promise<PublicBook[]> {
  const response = await fetchPublic("index", signal);
  if (!response.ok) throw new Error("Library unavailable");
  const { items } = await response.json();
  if (!Array.isArray(items)) throw new Error("Invalid public index");
  return items.map(publicFields);
}

export async function loadPublicDetail(
  id: string,
  signal: AbortSignal,
): Promise<PublicDetail | null> {
  const response = await fetchPublic(`items/${encodeURIComponent(id)}`, signal);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Book unavailable");
  const { item } = (await response.json()) as { item: PublicDetail };
  if (item.id !== id || !Array.isArray(item.signatures)) throw new Error("Invalid detail");
  const book = publicFields(item);
  const ids = new Map<string, PublicPhoto["image_type"]>();
  if (item.images !== undefined && !Array.isArray(item.images)) throw new Error("Invalid images");
  const images = item.images?.map(({ id, image_type }) => {
    if (
      !validId(id) ||
      id === book.cover_id ||
      ids.has(id) ||
      typeof image_type !== "string" ||
      !Object.hasOwn(photoNames, image_type)
    )
      throw new Error("Invalid image");
    ids.set(id, image_type);
    return { id, image_type };
  });
  const signatures = book.has_signed
    ? item.signatures.map((row) => {
        const { signer_name, image_id } = row;
        if (typeof signer_name !== "string" || !signer_name.trim())
          throw new Error("Invalid signature");
        const result: { signer_name: string } & Partial<Record<keyof SignatureFields, string>> = {
          signer_name,
        };
        // Legacy responses without a media type only granted the signer's name.
        if (!book.media_type) return result;
        for (const field of [
          "signed_date",
          "signed_location",
          "inscription",
          "story_note",
        ] as const) {
          const value = row[field];
          if (value == null) continue;
          if (typeof value !== "string") throw new Error("Invalid signature field");
          if (value.trim()) result[field] = value;
        }
        if (image_id && ids.get(image_id) === "signature") result.image_id = image_id;
        return result;
      })
    : [];
  const linked = new Set(signatures.map((row) => row.image_id));
  const gallery = images?.filter(
    (image) => image.image_type !== "signature" || linked.has(image.id),
  );
  return { ...book, signatures, ...(gallery && { images: gallery }) };
}

function fold(text: string) {
  return text.normalize("NFKC").toLowerCase().trim();
}

export function publicMedia(books: PublicBook[]) {
  const available = new Set(books.map((book) => book.media_type ?? "book"));
  return Object.keys(mediaNames)
    .filter(isMedia)
    .filter((key) => available.has(key));
}

export function filterPublicBooks(
  books: PublicBook[],
  query: string,
  signed: boolean,
  media?: Media,
) {
  const terms = fold(query).split(/\s+/);
  return books.filter((book) => {
    if (media && (book.media_type ?? "book") !== media) return false;
    if (signed && !book.has_signed) return false;
    if (!terms[0]) return true;
    const metadata = publicMetadata(book.media_type ?? "book", book.metadata);
    const content = fold(
      [
        ...mediaKeywords(book.media_type ?? "book", metadata),
        metadata.piece_count && `${metadata.piece_count}颗`,
        metadata.set_number && `#${metadata.set_number}`,
        ...Object.values(metadata).filter((value) => typeof value === "string"),
        book.media_type === "model_kit" ? [metadata.grade, metadata.scale].join("") : "",
        metadata.has_obi === undefined ? "" : metadata.has_obi ? "有侧标" : "无侧标",
        book.title,
        book.original_title,
        book.creator,
        book.publisher_or_label,
        book.region,
        book.language,
        book.release_year,
        book.edition_note,
      ].join(" "),
    );
    return terms.every((term) => content.includes(term));
  });
}

export class PhotoWithdrawn extends Error {}

export async function loadPublicCover(id: string, size: "thumb" | "full", signal: AbortSignal) {
  if (!validId(id)) throw new Error("Invalid image");
  const response = await fetchPublic(`images/${encodeURIComponent(id)}?size=${size}`, signal);
  if (response.status === 404) throw new PhotoWithdrawn();
  if (!response.ok || response.headers.get("content-type") !== "image/webp")
    throw new Error("Cover unavailable");
  return response.blob();
}
