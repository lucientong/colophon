import { useState } from "react";
import type { Book } from "../shared/books.ts";
import { mediaNames } from "../shared/media.ts";
import { StudyScene } from "./study-scene.tsx";
import "./public-media-display.css";

type DisplayItem = Pick<
  Book,
  | "id"
  | "media_type"
  | "title"
  | "creator"
  | "release_year"
  | "publisher_or_label"
  | "region"
  | "edition_note"
  | "metadata"
>;
type Props = { book: DisplayItem; imageUrl?: string };

function PrintTitle({ title }: { title: string }) {
  return (
    <strong className="print-title" data-spaced={/\s/.test(title)}>
      {title}
    </strong>
  );
}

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
  if (book.media_type === "model_kit")
    return (
      <span className="kit-plan">
        <small>{book.metadata?.series || "SCALE MODEL"}</small>
        <svg
          viewBox="0 0 208 104"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="4" y="4" width="200" height="96" rx="6" strokeWidth="4" />
          <path d="M104 4v96M4 56h200M42 4v14m24 24v14m-62 20h15m71 0h14m28-72v14m40 0V4m-40 38v14m40 0V42m-40 24V56m40 0v10m-40 20v14m40 0V86" />
          <g fill="#ccaa6d" fillOpacity=".19">
            <path d="M18 18h70v13L70 42H34L18 30ZM19 68h71v19H19Z" />
            <circle cx="132" cy="30" r="12" />
            <circle cx="172" cy="30" r="12" />
            <path d="M120 66h24v20h-24Zm40 0h24v20h-24Z" />
          </g>
          <path
            d="M26 25h54l-12 10H38ZM28 74h52m-52 6h52m46-7h12m-12 6h12m28-6h12m-12 6h12"
            strokeWidth="1"
          />
          <circle cx="132" cy="30" r="5" />
          <circle cx="172" cy="30" r="5" />
        </svg>
        <PrintTitle title={book.title} />
      </span>
    );
  return (
    <span className="object-print" data-medium={book.media_type}>
      <span>
        {mediaNames[book.media_type]}　/　{book.release_year ?? "藏印"}
      </span>
      <PrintTitle title={book.title} />
      <small>{book.creator || book.publisher_or_label || "COLOPHON"}</small>
    </span>
  );
}

function KitCase({ book, imageUrl }: Props) {
  const { grade, scale } = book.metadata ?? {};
  return (
    <span className="kit-case" aria-hidden="true">
      <span className="kit-glass">
        <Artwork book={book} imageUrl={imageUrl} />
      </span>
      <span className="kit-plinth">
        <span>{[grade, scale].filter(Boolean).join(" ") || mediaNames.model_kit}</span>
      </span>
    </span>
  );
}

function recordColor(color = "") {
  switch (color.trim().toLowerCase()) {
    case "透明钴蓝":
    case "钴蓝":
    case "蓝":
    case "蓝色":
    case "blue":
    case "transparent cobalt blue":
      return "cobalt";
    case "红":
    case "红色":
    case "red":
      return "red";
    default:
      return "black";
  }
}

function RecordSleeve({ book, imageUrl }: Props) {
  const [open, setOpen] = useState(false);
  const { color, rpm } = book.metadata ?? {};
  return (
    <button
      type="button"
      className="record-sleeve"
      aria-pressed={open}
      onClick={() => setOpen(!open)}
    >
      <span className="record-jacket" aria-hidden="true">
        <span className="record-disc" data-color={recordColor(color)}>
          <span>{rpm || "藏印"}</span>
        </span>
        <MediaShell book={book} imageUrl={imageUrl} detail />
      </span>
      <span className="record-action">{open ? "收回唱片" : "抽出唱片"}</span>
    </button>
  );
}

function platformStyle(platform = "") {
  const name = platform.normalize("NFKC").trim();
  if (/switch|^ns(?:[ 2]|$)/i.test(name)) return "switch";
  if (/^(?:ps\s*(?:p|v)|playstation\s*(?:vita|portable))/i.test(name)) return "retro";
  if (/playstation|^ps|索尼/i.test(name)) return "playstation";
  if (/xbox|微软/i.test(name)) return "xbox";
  if (
    /retro|复古|红白机|街机|arcade|game ?boy|任天堂|nintendo|sega|世嘉|^(s?fc|s?nes|gb[ac]?|n64|md|3?ds|wii)\b/i.test(
      name,
    )
  )
    return "retro";
  return "neutral";
}

export function MediaShell({ book, imageUrl, detail }: Props & { detail?: boolean }) {
  if (book.media_type === "model_kit") return <KitCase book={book} imageUrl={imageUrl} />;
  const { platform, has_obi } = book.metadata ?? {};
  const game = book.media_type === "game";
  const vinyl = book.media_type === "vinyl";
  return (
    <span
      className={`media-shell ${detail ? "collector-frame" : "public-frame"}${vinyl ? " record-front" : ""}`}
      data-medium={book.media_type}
      data-platform={game ? platformStyle(platform) : undefined}
      aria-hidden="true"
    >
      {game && <span className="case-band">{platform || "游戏"}</span>}
      <Artwork book={book} imageUrl={imageUrl} />
      {book.media_type === "figure" && <span className="figure-plinth" />}
      {vinyl && has_obi === true && (
        <span className="record-obi">{book.publisher_or_label || book.creator || book.title}</span>
      )}
    </span>
  );
}

function details(book: DisplayItem) {
  const m = book.metadata ?? {};
  switch (book.media_type) {
    case "vinyl":
      return [
        m.size,
        m.rpm && (/rpm/i.test(m.rpm) ? m.rpm : `${m.rpm} RPM`),
        m.color,
        m.has_obi && "有侧标",
      ];
    case "game":
      return [m.platform, m.format];
    case "model_kit":
      return [m.series, m.subject, m.manufacturer, [m.grade, m.scale].filter(Boolean).join(" ")];
    case "figure":
      return [m.ip, m.line, m.character, m.manufacturer, m.scale];
    case "gacha":
      return [m.ip, m.wave];
    default:
      return [book.region, book.edition_note];
  }
}

export function MediaDisplay({ book, imageUrl, extra }: Props & { extra?: string }) {
  const line = [...details(book), extra].filter(Boolean).join(" · ");
  return (
    <div className="media-display">
      <StudyScene lampEnabled={false}>
        <div className="collector-stage">
          {book.media_type === "vinyl" ? (
            <RecordSleeve key={book.id} book={book} imageUrl={imageUrl} />
          ) : (
            <MediaShell key={book.id} book={book} imageUrl={imageUrl} detail />
          )}
        </div>
      </StudyScene>
      <div className="object-caption">
        <span>{mediaNames[book.media_type]}</span>
        <strong>{book.title}</strong>
        {line && <p>{line}</p>}
      </div>
    </div>
  );
}
