import { useEffect, useRef, useState } from "react";
import { Binding } from "./binding.tsx";
import { loadPublicCover, PhotoWithdrawn, type PublicBook } from "./public-books.ts";
import { MediaShell } from "./public-media-display.tsx";

// Only borrow the URL of the mounted tile from this particular index response.
// A refresh creates fresh item objects. No cross-session or persistent cache.
const mounted = new WeakMap<PublicBook, string>();
export function mountedCover(book: PublicBook) {
  return mounted.get(book);
}

export function usePublicImage(
  id?: string | null,
  target?: React.RefObject<HTMLElement | null>,
  withdrawn?: () => void,
) {
  const [image, setImage] = useState<{ id: string; url?: string }>();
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
        .catch((error) => {
          if (controller.signal.aborted) return;
          setImage({ id: key });
          if (error instanceof PhotoWithdrawn) withdrawn?.();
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
  }, [id, target, withdrawn]);
  return id && image?.id === id ? image : undefined;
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

export function PublicCover({ book, shade }: { book: PublicBook; shade?: number }) {
  const target = useRef<HTMLSpanElement>(null);
  const imageUrl = usePublicImage(book.cover_id, target)?.url;
  useEffect(() => {
    if (!imageUrl) return;
    mounted.set(book, imageUrl);
    return () => {
      if (mounted.get(book) === imageUrl) mounted.delete(book);
    };
  }, [book, imageUrl]);
  const media = book.media_type ?? "book";
  if (media === "book" && !book.cover_id) return <Binding title={book.title} shade={shade} />;
  return (
    <span ref={target} className="public-art" data-media={media} aria-hidden="true">
      {media === "book" ? (
        <BookCover title={book.title} imageUrl={imageUrl} />
      ) : (
        <MediaShell book={{ ...book, media_type: media }} imageUrl={imageUrl} />
      )}
    </span>
  );
}
