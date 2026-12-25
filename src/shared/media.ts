import type { Book } from "./books.ts";

export const recordFormats = { vinyl: "黑胶", cd: "CD" } as const;
export const kitTypes = { plastic_model: "塑料模型", lego: "乐高 / 积木" } as const;
export const cdPackaging = ["Jewel Case", "纸套"] as const;
export type RecordFormat = keyof typeof recordFormats;
export type KitType = keyof typeof kitTypes;

export const kitStatuses = {
  sealed: "未拆盒",
  opened: "已开盒未开工",
  in_progress: "制作中",
  completed: "已完工",
} as const;

export const kitDisplayStyles = { box: "盒绘", case: "成品展罩" } as const;

export const kitTechniques = {
  panel_lining: "渗线",
  decals: "水贴",
  matte: "消光",
  painting: "涂装",
  modification: "改造",
} as const;

export type KitStatus = keyof typeof kitStatuses;
export type KitTechnique = keyof typeof kitTechniques;

export function isKitBacklog(book: Pick<Book, "media_type" | "status" | "metadata">) {
  return (
    book.media_type === "model_kit" &&
    book.status === "owned" &&
    (book.metadata?.build_status === "sealed" || book.metadata?.build_status === "opened")
  );
}

export const mediaNames = {
  book: "书籍",
  vinyl: "唱片",
  game: "游戏",
  figure: "手办",
  model_kit: "拼装模型 / 积木",
  gacha: "盲盒",
  other: "其他",
};
export type Media = keyof typeof mediaNames;
export const textFields = {
  book: {},
  other: {},
  vinyl: { rpm: "转速 (RPM)", size: "尺寸", color: "盘色", discogs_id: "Discogs 发行 ID" },
  game: { platform: "平台", format: "载体", condition: "品相", igdb_id: "IGDB ID" },
  figure: {
    manufacturer: "品牌",
    line: "产品线 / 系列",
    ip: "作品 / IP",
    character: "角色",
    scale: "比例",
    box_status: "盒况",
    jan_code: "JAN 码",
  },
  model_kit: {
    series: "系列",
    subject: "机体或原型",
    manufacturer: "厂商",
    grade: "等级",
    scale: "比例",
  },
  gacha: { manufacturer: "品牌", line: "产品线 / 系列", ip: "作品 / IP", wave: "弹次" },
} as const;
export type Variant = { id: string; name: string; secret: boolean; qty: number; note?: string };
type Fields<T> = T extends unknown ? keyof T : never;
export type TextKey = Fields<(typeof textFields)[Media]>;
export type Metadata = Partial<Record<TextKey, string>> & {
  has_obi?: boolean;
  packaging?: (typeof cdPackaging)[number] | null;
  kit_type?: KitType;
  set_number?: string;
  piece_count?: number | null;
  // Owner-only artist information. discogs_id identifies a release, not the artist.
  artist_id?: string;
  artist_credit?: string;
  artist_aliases?: string;
  variants?: Variant[];
  partial_album?: boolean;
  display_style?: keyof typeof kitDisplayStyles | null;
  build_status?: KitStatus | null;
  techniques?: KitTechnique[];
};

export function mediaLabel(media: Media, metadata?: Metadata) {
  if (media === "vinyl") return recordFormats[metadata?.format === "cd" ? "cd" : "vinyl"];
  if (media === "model_kit") return kitTypes[metadata?.kit_type ?? "plastic_model"];
  return mediaNames[media];
}

export function mediaKeywords(media: Media, metadata?: Metadata) {
  if (media === "model_kit")
    return metadata?.kit_type === "lego"
      ? ["拼装模型", "乐高", "积木", "LEGO"]
      : ["拼装模型", "塑料模型"];
  if (media === "vinyl") return [mediaNames.vinyl, mediaLabel(media, metadata)];
  return [mediaNames[media]];
}

export const maxPieceCount = 999999;
export function validPieceCount(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isInteger(value) && value > 0 && value <= maxPieceCount
  );
}
export function validSetNumber(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$/.test(value);
}
export function validPackaging(value: unknown): value is (typeof cdPackaging)[number] {
  return cdPackaging.some((option) => option === value);
}

// Only remove incompatible, recognized specifications on a subtype change.
// Unknown archive data stays private and is never rewritten.
export function incompatibleKeys(media: Media, metadata: Metadata): (keyof Metadata)[] {
  if (media === "vinyl") return metadata.format === "cd" ? ["rpm", "size", "color"] : ["packaging"];
  if (media === "model_kit")
    return metadata.kit_type === "lego"
      ? ["grade", "subject", "scale", "techniques"]
      : ["piece_count", "set_number"];
  return [];
}

export function isMedia(key: unknown): key is Media {
  return typeof key === "string" && Object.hasOwn(mediaNames, key);
}
export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function validText(value: unknown, size: number): value is string {
  return (
    typeof value === "string" && !!value.trim() && !value.includes("\0") && value.length <= size
  );
}
export function validTags(tags: unknown): tags is string[] {
  return (
    Array.isArray(tags) &&
    tags.length <= 50 &&
    tags.every((t) => validText(t, 64) && t.trim() === t) &&
    new Set(tags).size === tags.length
  );
}

function validVariants(rows: unknown): rows is Variant[] {
  if (!Array.isArray(rows) || rows.length > 200) return false;
  const seen = new Set<string>();
  for (const row of rows) {
    if (
      !record(row) ||
      Object.keys(row).some((key) => !["id", "name", "secret", "qty", "note"].includes(key)) ||
      (row.note !== undefined && !validText(row.note, 80)) ||
      !validText(row.id, 80) ||
      row.id !== row.id.trim() ||
      seen.has(row.id) ||
      !validText(row.name, 120) ||
      typeof row.secret !== "boolean" ||
      typeof row.qty !== "number" ||
      !Number.isSafeInteger(row.qty) ||
      row.qty < 0 ||
      row.qty > 999999
    )
      return false;
    seen.add(row.id);
  }
  return true;
}

export function validArtistId(value: string) {
  return /^(?:discogs:[1-9]\d{0,14}|wikidata:Q[1-9]\d{0,14}|musicbrainz:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/.test(
    value,
  );
}

// Reject unexpected writes. Read imported archives through the same allowlist.
export function metadataFor(media: Media, value: unknown, reading = false): Metadata | undefined {
  if (!record(value)) return;
  const output: Metadata = {};
  for (const [key, v] of Object.entries(value)) {
    if (
      Object.hasOwn(textFields[media], key) &&
      typeof v === "string" &&
      v.length <= 200 &&
      !v.includes("\0")
    )
      output[key as TextKey] = v.trim();
    else if (
      media === "model_kit" &&
      key === "display_style" &&
      (v === null || v === "box" || v === "case")
    )
      output.display_style = v;
    else if (media === "vinyl" && key === "format" && (v === "cd" || v === "vinyl"))
      output.format = v;
    else if (media === "vinyl" && key === "packaging" && (v === null || validPackaging(v)))
      output.packaging = v;
    else if (media === "model_kit" && key === "kit_type" && (v === "lego" || v === "plastic_model"))
      output.kit_type = v;
    else if (media === "model_kit" && key === "piece_count" && (v === null || validPieceCount(v)))
      output.piece_count = v;
    else if (media === "model_kit" && key === "set_number" && (v === "" || validSetNumber(v)))
      output.set_number = v;
    else if (media === "vinyl" && key === "has_obi" && typeof v === "boolean") output.has_obi = v;
    else if (
      media === "vinyl" &&
      key === "artist_id" &&
      typeof v === "string" &&
      (!v || validArtistId(v))
    )
      output.artist_id = v;
    else if (
      media === "vinyl" &&
      (key === "artist_credit" || key === "artist_aliases") &&
      (v === "" || validText(v, key === "artist_credit" ? 300 : 500))
    )
      output[key] = v.trim();
    else if (media === "gacha" && key === "partial_album" && typeof v === "boolean")
      output.partial_album = v;
    else if (media === "gacha" && key === "variants" && validVariants(v)) output.variants = v;
    else if (
      media === "model_kit" &&
      key === "build_status" &&
      (v === null || (typeof v === "string" && Object.hasOwn(kitStatuses, v)))
    )
      output.build_status = v as KitStatus | null;
    else if (
      media === "model_kit" &&
      key === "techniques" &&
      Array.isArray(v) &&
      v.every((entry) => typeof entry === "string" && Object.hasOwn(kitTechniques, entry)) &&
      new Set(v).size === v.length
    )
      output.techniques = v;
    else if (!reading) return;
  }
  if (reading) for (const key of incompatibleKeys(media, output)) delete output[key];
  return output;
}

// Keep the owner's edition evidence but never transfer the condition or holdings of an individual copy.
export function reusableMetadata(source: Metadata, replaceIds = false): Metadata {
  const data = { ...source };
  delete data.box_status;
  delete data.condition;
  delete data.has_obi;
  delete data.display_style;
  delete data.build_status;
  delete data.techniques;
  if (source.variants)
    data.variants = source.variants.map(({ id, name, secret }, i) => ({
      id: replaceIds ? `v${i + 1}` : id,
      name,
      secret,
      qty: 0,
    }));
  return data;
}

export function progress(rows: Variant[], partial = false) {
  const total = rows.reduce((sum, row) => sum + row.qty, 0);
  if (partial || !rows.length)
    return `已收 ${rows.filter((row) => row.qty > 0).length} 款（${total} 件）`;
  function count(secret: boolean) {
    const group = rows.filter((row) => row.secret === secret);
    return `${group.filter((row) => row.qty > 0).length}/${group.length}`;
  }
  return `常规 ${count(false)} · 隐藏 ${count(true)} · 合计 ${total} 件`;
}
