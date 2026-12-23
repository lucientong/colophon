import type { ReactNode } from "react";
import type { SignatureFields } from "../shared/signatures.ts";
import "./title-leaf.css";

export function SignedPage({
  record,
  photo,
  onZoom,
}: {
  record: Pick<SignatureFields, "signer_name"> & Partial<SignatureFields>;
  onZoom: (id: string) => void;
  photo: (id: string) => ReactNode;
}) {
  const { signer_name, signed_date, signed_location, image_id, story_note, inscription } = record;
  const message = inscription?.trim();
  const when = [signed_date, signed_location].filter(Boolean).join(" · ");
  const vertical = !image_id && message && message.length <= 36 && message.split("\n").length <= 3;
  return (
    <>
      {image_id && (
        <button
          type="button"
          className="leaf-mount"
          aria-label={`放大${signer_name}的亲签照片`}
          onClick={() => onZoom(image_id)}
        >
          {photo(image_id)}
        </button>
      )}
      {message && (
        <blockquote className={vertical ? "leaf-calligraphy" : "leaf-transcript"}>
          {message}
        </blockquote>
      )}
      <div className="leaf-byline">
        <strong>{signer_name}</strong>
        <span aria-hidden="true" className="leaf-seal">
          藏印
        </span>
      </div>
      {when && <p className="leaf-place">{when}</p>}
      {story_note && <p className="leaf-story">{story_note}</p>}
    </>
  );
}
