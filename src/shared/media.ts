export const mediaNames = {
  book: "书籍",
  vinyl: "黑胶",
  game: "游戏",
  figure: "手办",
  gacha: "盲盒",
  other: "其他",
};
export type Media = keyof typeof mediaNames;
export const textFields = {
  book: {},
  other: {},
  vinyl: { rpm: "转速 (RPM)", size: "尺寸", color: "盘色", discogs_id: "Discogs ID" },
  game: { platform: "平台", format: "载体", condition: "品相", igdb_id: "IGDB ID" },
  figure: {
    ip: "IP",
    character: "角色",
    manufacturer: "厂商",
    line: "系列",
    scale: "比例",
    box_status: "盒况",
    jan_code: "JAN 码",
  },
  gacha: { ip: "IP", wave: "弹次" },
} as const;
export type Variant = { id: string; name: string; secret: boolean; qty: number };
type Fields<T> = T extends unknown ? keyof T : never;
export type TextKey = Fields<(typeof textFields)[Media]>;
export type Metadata = Partial<Record<TextKey, string>> & {
  has_obi?: boolean;
  variants?: Variant[];
};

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
      Object.keys(row).length !== 4 ||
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
    else if (media === "vinyl" && key === "has_obi" && typeof v === "boolean") output.has_obi = v;
    else if (media === "gacha" && key === "variants" && validVariants(v)) output.variants = v;
    else if (!reading) return;
  }
  return output;
}

export function progress(rows: Variant[]) {
  function count(secret: boolean) {
    const group = rows.filter((row) => row.secret === secret);
    return `${group.filter((row) => row.qty > 0).length}/${group.length}`;
  }
  return `常规 ${count(false)} · 隐藏 ${count(true)} · 合计 ${rows.reduce((sum, row) => sum + row.qty, 0)} 件`;
}
