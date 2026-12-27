import { useEffect, useState } from "react";
import type { Book } from "../shared/books.ts";
import type { Session } from "./books.ts";
import { imageUrl, requestImages } from "./private-images.ts";

export function PrivateThumbnail({
  id,
  alt,
  silent = false,
  book,
  session,
  onExpire,
}: {
  book: Book;
  session: Session;
  onExpire: () => void;
  id: string;
  alt: string;
  silent?: boolean;
}) {
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, session.signal]);
    requestImages(session, book.id, signal, onExpire, { id, size: "thumb" })
      .then((r) => imageUrl(r, signal))
      .then((src) => {
        if (!signal.aborted) setUrl(src);
      })
      .catch(() => {
        if (!signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [id, book.id, session, onExpire]);
  return url ? (
    <img
      alt={alt}
      src={url}
      onError={() => {
        setFailed(true);
        setUrl("");
      }}
    />
  ) : silent ? null : failed ? (
    "点此重试高清图"
  ) : (
    "正在读取照片…"
  );
}
