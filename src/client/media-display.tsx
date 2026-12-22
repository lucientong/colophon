import { useState } from "react";
import type { Book } from "../shared/books.ts";
import { mediaNames, progress, type Variant } from "../shared/media.ts";
import { StudyScene } from "./study-scene.tsx";
import "./media-display.css";

type Props = { book: Book; imageUrl?: string };

function Artwork({ book, imageUrl }: Props) {
  const [failed, setFailed] = useState<string>();
  if (imageUrl?.startsWith("blob:") && failed !== imageUrl)
    return (
      <img
        className="object-photo"
        src={imageUrl}
        alt=""
        draggable={false}
        onError={() => setFailed(imageUrl)}
      />
    );
  return (
    <span className="object-print">
      <span>
        {mediaNames[book.media_type]}　/　{book.release_year ?? "藏印"}
      </span>
      <strong>{book.title}</strong>
      <small>{book.creator || book.publisher_or_label || "COLOPHON"}</small>
    </span>
  );
}

function RecordSleeve({ book, imageUrl }: Props) {
  const [open, setOpen] = useState(false);
  const { has_obi, rpm } = book.metadata ?? {};
  return (
    <button
      type="button"
      className="record-sleeve"
      aria-pressed={open}
      onClick={() => setOpen(!open)}
    >
      <span className="record-jacket" aria-hidden="true">
        <span className="record-disc">
          <span>{rpm || "藏印"}</span>
        </span>
        <span className="record-front">
          <Artwork book={book} imageUrl={imageUrl} />
          {has_obi && (
            <span className="record-obi">
              {book.publisher_or_label || book.creator || book.title}
            </span>
          )}
        </span>
      </span>
      <span className="record-action">{open ? "收回唱片" : "抽出唱片"}</span>
    </button>
  );
}

function platformStyle(platform: string) {
  if (/switch|nintendo|任天堂|wii|^3?ds/i.test(platform)) return "red";
  if (/playstation|^ps|索尼/i.test(platform)) return "blue";
  if (/xbox|微软/i.test(platform)) return "green";
  return "neutral";
}

function DisplayObject(props: Props) {
  const { book } = props;
  if (book.media_type === "vinyl") return <RecordSleeve {...props} />;
  const platform = book.metadata?.platform;
  return (
    <div
      className="collector-frame"
      data-medium={book.media_type}
      data-platform={platformStyle(platform ?? "")}
      aria-hidden="true"
    >
      {book.media_type === "game" && <span className="case-band">{platform || "游戏"}</span>}
      <Artwork {...props} />
    </div>
  );
}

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

function details(book: Book) {
  const m = book.metadata ?? {};
  switch (book.media_type) {
    case "vinyl":
      return [
        m.size,
        m.rpm && (/rpm/i.test(m.rpm) ? m.rpm : `${m.rpm} RPM`),
        m.color,
        m.has_obi === undefined ? "" : m.has_obi ? "有侧标" : "无侧标",
      ];
    case "game":
      return [m.platform, m.format, m.condition];
    case "figure":
      return [m.ip, m.line, m.character, m.manufacturer, m.scale, m.box_status];
    case "gacha":
      return [m.ip, m.wave];
    default:
      return [book.region, book.edition_note];
  }
}

export function MediaDisplay({ book, imageUrl }: Props) {
  const line = details(book).filter(Boolean).join(" · ");
  return (
    <div className="media-display">
      <StudyScene>
        <div className="collector-stage">
          <DisplayObject key={book.id} book={book} imageUrl={imageUrl} />
        </div>
      </StudyScene>
      <div className="object-caption">
        <span>{mediaNames[book.media_type]}</span>
        <strong>{book.title}</strong>
        {line && <p>{line}</p>}
      </div>
      {book.media_type === "gacha" && <SetTray variants={book.metadata?.variants ?? []} />}
    </div>
  );
}
