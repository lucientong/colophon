import { useEffect, useRef, useState } from "react";
import { Binding } from "./binding.tsx";
import { loadPublicCover, type PublicBook } from "./public-books.ts";
import { Artwork, KitCase } from "./public-media-display.tsx";

export function usePublicImage(id?: string | null, target?: React.RefObject<HTMLElement | null>) {
  const [image, setImage] = useState<{ id: string; url: string }>();
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    let url: string | undefined;
    function request(key: string) {
      loadPublicCover(key, target ? "thumb" : "full", controller.signal)
        .then((blob) => {
          if (controller.signal.aborted) return;
          url = URL.createObjectURL(blob);
          setImage({ id: key, url });
        })
        .catch(() => {
          /* Keep the illustrated cover if the photo is unavailable. */
        });
    }
    let observer: IntersectionObserver | undefined;
    if (target?.current && typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer?.disconnect();
          request(id);
        }
      });
      observer.observe(target.current);
    } else request(id);
    return () => {
      controller.abort();
      observer?.disconnect();
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, target]);
  return image?.id === id ? image?.url : undefined;
}

export function BookCover({ title, imageUrl }: { title: string; imageUrl?: string }) {
  const [failed, setFailed] = useState<string>();
  return imageUrl && imageUrl !== failed ? (
    <img
      className="library-cover photo-cover"
      src={imageUrl}
      alt=""
      onError={() => setFailed(imageUrl)}
    />
  ) : (
    <Binding title={title} />
  );
}

export function PublicCover({ book }: { book: PublicBook }) {
  const target = useRef<HTMLSpanElement>(null);
  const imageUrl = usePublicImage(book.cover_id, target);
  const media = book.media_type ?? "book";
  if (media === "book" && !book.cover_id) return <Binding title={book.title} />;
  return (
    <span ref={target} className="public-art" data-media={media} aria-hidden="true">
      {media === "book" ? (
        <BookCover title={book.title} imageUrl={imageUrl} />
      ) : media === "model_kit" ? (
        <KitCase book={{ ...book, media_type: media }} imageUrl={imageUrl} />
      ) : (
        <span className="public-frame">
          <Artwork book={{ ...book, media_type: media }} imageUrl={imageUrl} />
        </span>
      )}
    </span>
  );
}
