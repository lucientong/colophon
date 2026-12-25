import { type CSSProperties, useState } from "react";
import type { Book } from "../shared/books.ts";
import { mediaLabel } from "../shared/media.ts";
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

// Inspect only a small local sample. A failed read leaves the photo framed.
function cutout(image: HTMLImageElement) {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    ctx.drawImage(image, 0, 0, 32, 32);
    const pixels = ctx.getImageData(0, 0, 32, 32).data;
    let clear = 0;
    for (let i = 3; i < pixels.length; i += 4) {
      if ((pixels[i] ?? 255) < 128 && ++clear >= 16) return true;
    }
  } catch {
    return false;
  }
  return false;
}

function Placeholder({ book }: Props) {
  if (book.media_type === "model_kit" && book.metadata?.kit_type === "lego")
    return (
      <span className="stud-plan">
        <small>{book.metadata.series || "积木"}</small>
        <PrintTitle title={book.title} />
      </span>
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
        {mediaLabel(book.media_type, book.metadata)}　/　{book.release_year ?? "藏印"}
      </span>
      <PrintTitle title={book.title} />
      <small>{book.creator || book.publisher_or_label || "COLOPHON"}</small>
    </span>
  );
}

function recordColor(color = "") {
  const name = color.normalize("NFKC").trim().toLowerCase();
  // Map only to a fixed palette. Never put an archive string into CSS.
  if (/泼墨|潑墨|飞溅|飛濺|splatter/.test(name)) return "splatter";
  if (/琥珀|amber/.test(name)) return "amber";
  if (/透明白|白透|clear white|transparent white/.test(name)) return "frost";
  if (/白|white|ivory|cream/.test(name)) return "white";
  if (/蓝|藍|blue|cobalt/.test(name)) return "cobalt";
  if (/红|紅|\bred\b/.test(name)) return "red";
  if (/绿|綠|green/.test(name)) return "green";
  if (/黄|黃|yellow/.test(name)) return "yellow";
  if (/透明|clear|transparent/.test(name)) return "clear";
  return "black";
}

function RecordSleeve({ book, imageUrl }: Props) {
  const [open, setOpen] = useState(false);
  const { color, rpm, format } = book.metadata ?? {};
  const cd = format === "cd";
  return (
    <button
      type="button"
      className="record-sleeve"
      data-cd={cd || undefined}
      aria-pressed={open}
      onClick={() => setOpen(!open)}
    >
      <span className="record-jacket" aria-hidden="true">
        <span className="record-disc" data-color={cd ? "silver" : recordColor(color)}>
          {!cd && <span>{rpm || "藏印"}</span>}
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
  const [failed, setFailed] = useState<string>();
  const [sample, setSample] = useState<{ item: string; ratio: number; transparent: boolean }>();
  const src = imageUrl?.startsWith("blob:") && imageUrl !== failed ? imageUrl : undefined;
  // Hold the measured shell while the same cover switches from thumbnail to full.
  const photo = src && sample?.item === book.id ? sample : undefined;
  const kit = book.media_type === "model_kit";
  const figure = book.media_type === "figure";
  const { platform, has_obi, grade, scale, display_style, format, packaging } = book.metadata ?? {};
  const game = book.media_type === "game";
  const vinyl = book.media_type === "vinyl";
  const art = src ? (
    <img
      className="object-photo"
      src={src}
      alt=""
      draggable={false}
      onLoad={(event) => {
        if (!figure && !kit && !game) return;
        const image = event.currentTarget;
        setSample({
          item: book.id,
          ratio: image.naturalWidth / image.naturalHeight,
          transparent: !game && cutout(image),
        });
      }}
      onError={() => setFailed(src)}
    />
  ) : (
    <Placeholder book={book} />
  );
  if (kit) {
    // Public presentation is based on the permitted photo and explicit style only.
    const { kit_type, set_number, manufacturer } = book.metadata ?? {};
    const studs = kit_type === "lego";
    const box = photo
      ? display_style
        ? display_style === "box"
        : !photo.transparent && photo.ratio > 1
      : studs && display_style !== "case";
    const plate = studs ? [manufacturer || "积木", set_number && `#${set_number}`] : [grade, scale];
    return (
      <span
        className="kit-case"
        aria-hidden="true"
        data-studs={studs || undefined}
        data-style={box ? "box" : "case"}
        data-cutout={photo?.transparent}
        style={box ? ({ "--kit-ratio": photo?.ratio ?? 1.4 } as CSSProperties) : undefined}
      >
        <span className="kit-glass">{art}</span>
        <span className="kit-plinth">
          <span>
            {plate.filter(Boolean).join(" ") || mediaLabel(book.media_type, book.metadata)}
          </span>
        </span>
      </span>
    );
  }
  const framed = figure && !!src && !photo?.transparent;
  return (
    <span
      className={`media-shell ${detail ? "collector-frame" : "public-frame"}${vinyl ? " record-front" : ""}`}
      data-medium={book.media_type}
      data-cd={vinyl && format === "cd" ? (packaging === "纸套" ? "paper" : "jewel") : undefined}
      data-platform={game ? platformStyle(platform) : undefined}
      data-framed={framed || undefined}
      style={
        game && photo
          ? ({ "--case-aspect": Math.min(1, Math.max(0.48, photo.ratio)) } as CSSProperties)
          : undefined
      }
      aria-hidden="true"
    >
      {game && !src && <span className="case-band">{platform || "游戏"}</span>}
      {art}
      {framed ? (
        <span className="figure-plate">
          {book.metadata?.character ||
            book.metadata?.ip ||
            book.metadata?.manufacturer ||
            book.title}
        </span>
      ) : (
        figure && <span className="figure-plinth" />
      )}
      {vinyl && !src && has_obi === true && (
        <span className="record-obi">{book.publisher_or_label || book.creator || book.title}</span>
      )}
    </span>
  );
}

function details(book: DisplayItem) {
  const m = book.metadata ?? {};
  switch (book.media_type) {
    case "vinyl":
      if (m.format === "cd") return [m.packaging, m.has_obi && "有侧标"];
      return [
        m.size,
        m.rpm && (/rpm/i.test(m.rpm) ? m.rpm : `${m.rpm} RPM`),
        m.color,
        m.has_obi && "有侧标",
      ];
    case "game":
      return [m.platform, m.format];
    case "model_kit":
      if (m.kit_type === "lego")
        return [
          m.manufacturer,
          m.set_number && `#${m.set_number}`,
          m.series,
          m.piece_count && `${m.piece_count} 颗`,
        ];
      return [m.series, m.subject, m.manufacturer, [m.grade, m.scale].filter(Boolean).join(" ")];
    case "figure":
      return [m.ip, m.line, m.character, m.manufacturer, m.scale];
    case "gacha":
      return [m.ip, m.wave];
    default:
      return [book.region, book.edition_note];
  }
}

export function MetadataLine({
  values,
}: {
  values: (string | number | boolean | null | undefined)[];
}) {
  const fields = [...new Set(values.filter(Boolean).map(String))];
  if (!fields.length) return null;
  return (
    <p className="metadata-line">
      {fields.map((field) => (
        <span key={field}>{field}</span>
      ))}
    </p>
  );
}

export function MediaDisplay({ book, imageUrl, extra }: Props & { extra?: string }) {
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
        <span>{mediaLabel(book.media_type, book.metadata)}</span>
        <strong>{book.title}</strong>
        <MetadataLine values={[...details(book), extra]} />
      </div>
    </div>
  );
}
