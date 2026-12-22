import "./media-display.css";
import type { Book } from "../shared/books.ts";
import { progress, type Variant } from "../shared/media.ts";
import { MediaDisplay as Display } from "./public-media-display.tsx";

function SetTray({ variants }: { variants: Variant[] }) {
  if (!variants.length) return <p>尚未登记套内款式</p>;
  return (
    <div className="capsule-tray">
      <p>{progress(variants)}</p>
      <ul>
        {variants.map((variant) => (
          <li key={variant.id} data-missing={variant.qty === 0} data-secret={variant.secret}>
            <span className="capsule-orb" aria-hidden="true">
              {variant.secret ? "✦" : ""}
            </span>
            <span>{variant.name}</span>
            <small>
              {variant.secret && "隐藏款 · "}
              {variant.qty ? `× ${variant.qty}` : "缺款"}
            </small>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function MediaDisplay({ book, imageUrl }: { book: Book; imageUrl?: string }) {
  const extra =
    book.media_type === "game"
      ? book.metadata?.condition
      : book.media_type === "figure"
        ? book.metadata?.box_status
        : undefined;
  return (
    <>
      <Display book={book} imageUrl={imageUrl} extra={extra} />
      {book.media_type === "gacha" && <SetTray variants={book.metadata?.variants ?? []} />}
    </>
  );
}
