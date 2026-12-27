import { useEffect, useMemo, useRef, useState } from "react";
import { Binding } from "./binding.tsx";
import { loadPublicCover, PhotoWithdrawn, type PublicBook } from "./public-books.ts";
import { MediaShell } from "./public-media-display.tsx";

// A view switch remounts the same index item in a new layout. Hand the
// thumbnail (including a pending request) to its new tile for one render turn.
// A refreshed index always has new object identities, even for the same IDs.
type Thumbnail = {
  controller: AbortController;
  ready: Promise<string | undefined>;
  url?: string;
  readers: number;
  release?: number;
};
const thumbnails = new WeakMap<PublicBook, Thumbnail>();
export function mountedCover(book: PublicBook) {
  return thumbnails.get(book)?.url;
}

function requestThumbnail(book: PublicBook, id: string): Thumbnail {
  const controller = new AbortController();
  const thumb: Thumbnail = {
    controller,
    readers: 0,
    ready: loadPublicCover(id, "thumb", controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        thumb.url = URL.createObjectURL(blob);
        return thumb.url;
      })
      .catch(() => {
        if (thumbnails.get(book) === thumb) thumbnails.delete(book);
        return undefined;
      }),
  };
  thumbnails.set(book, thumb);
  return thumb;
}

function useThumbnail(book: PublicBook, target: React.RefObject<HTMLElement | null>) {
  const [image, setImage] = useState(() => ({ book, url: mountedCover(book) }));
  useEffect(() => {
    const id = book.cover_id;
    if (!id) return;
    let active = true;
    let thumb: Thumbnail | undefined;
    let observer: IntersectionObserver | undefined;
    function request(key: string) {
      if (!active || thumb) return;
      observer?.disconnect();
      thumb = thumbnails.get(book) ?? requestThumbnail(book, key);
      thumb.readers++;
      window.clearTimeout(thumb.release);
      thumb.ready.then((url) => {
        if (active) setImage({ book, url });
      });
    }
    if (!thumbnails.has(book) && target.current && typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) request(id);
      });
      observer.observe(target.current);
    } else request(id);
    return () => {
      active = false;
      observer?.disconnect();
      const entry = thumb;
      if (!entry) return;
      entry.readers--;
      if (entry.readers) return;
      const release = () => {
        if (entry.readers || thumbnails.get(book) !== entry) return;
        thumbnails.delete(book);
        entry.controller.abort();
        if (entry.url) URL.revokeObjectURL(entry.url);
      };
      if (document.hidden) release();
      else entry.release = window.setTimeout(release, 50);
    };
  }, [book, target]);
  return image.book === book ? image.url : undefined;
}

// Full covers require a fresh grant and are never transferred between views.
export function usePublicImage(id: string | null | undefined, withdrawn: () => void) {
  const [image, setImage] = useState<{ id: string; url?: string }>();
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    let url: string | undefined;
    loadPublicCover(id, "full", controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setImage({ id, url });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setImage({ id });
        if (error instanceof PhotoWithdrawn) withdrawn();
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, withdrawn]);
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

export function PublicSpine({ book }: { book: PublicBook }) {
  // Give the spine a separate thumbnail identity. Never reuse it as a cover.
  const spine = useMemo(() => ({ ...book, cover_id: book.spine_id }), [book]);
  const target = useRef<HTMLSpanElement>(null);
  const url = useThumbnail(spine, target);
  const [failed, setFailed] = useState<string>();
  return url && url !== failed ? (
    <img src={url} alt="书脊" onError={() => setFailed(url)} />
  ) : (
    <span ref={target} data-long={Array.from(book.title).length > 7}>
      {book.title}
    </span>
  );
}

export function PublicCover({ book, shade }: { book: PublicBook; shade?: number }) {
  const target = useRef<HTMLSpanElement>(null);
  const imageUrl = useThumbnail(book, target);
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
