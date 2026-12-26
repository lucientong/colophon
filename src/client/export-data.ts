import type { ExportData } from "../shared/export.ts";
import { mediaNames } from "../shared/media.ts";
import { formatAmount } from "../shared/purchase.ts";
import { statusNames } from "./books.ts";

export type Download = {
  id: string;
  owner: string;
  title: string;
  type: string;
  caption: string;
  name: string;
  path: string;
};

function segment(value: string) {
  // Prevent browser path normalization of imported identifiers.
  if (!value || value === "." || value === "..") throw new Error();
  return encodeURIComponent(value);
}

export function downloads(data: ExportData) {
  const names = new Map(data.items.map((i) => [i.id, i.title]));
  const records: Download[] = [];
  function add(meta: Omit<Download, "name">) {
    records.push({ ...meta, name: `colophon-${String(records.length + 1).padStart(5, "0")}.webp` });
  }
  for (const image of data.images) {
    add({
      id: image.id,
      owner: image.item_id,
      title: names.get(image.item_id) ?? "",
      type: image.image_type,
      caption: image.caption ?? "",
      path: `/api/admin/items/${segment(image.item_id)}/images/${segment(image.id)}?size=full`,
    });
  }
  for (const slot of data.shelves)
    if (slot.has_photo) {
      add({
        id: slot.id,
        owner: slot.id,
        title: `${slot.code} · ${slot.name}`,
        type: "shelf",
        caption: "",
        path: `/api/admin/shelves/${segment(slot.id)}/photo?size=full`,
      });
    }
  return records;
}

// Explicitly quote every cell, normalize embedded quotes, and disable formula
// evaluation even when spreadsheet software trims the leading whitespace.
function cell(value: unknown) {
  let text =
    value === undefined || value === null
      ? ""
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
  if (/^(?:[\t\r\n]|[\s\p{Cc}]*[=+@\-＝＋＠－])/u.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}
function csv(rows: unknown[][]) {
  return `\uFEFF${rows.map((row) => row.map(cell).join(",")).join("\r\n")}\r\n`;
}

export function manifestCsv(files: Download[]) {
  return csv([
    ["文件名", "图片 ID", "收藏或格位 ID", "名称", "图片类型", "说明"],
    ...files.map((f) => [f.name, f.id, f.owner, f.title, f.type, f.caption]),
  ]);
}

export function collectionCsv(data: ExportData) {
  return csv([
    [
      "收藏 ID",
      "名称",
      "媒介",
      "原名",
      "别名",
      "创作者",
      "出版社或厂牌",
      "地区",
      "语言",
      "年份",
      "版本",
      "编号",
      "状态",
      "可见性",
      "标签",
      "手填位置",
      "格位号",
      "格位名",
      "签名人",
      "购入日期",
      "购入渠道",
      "购入地点",
      "购入币种",
      "购入价",
      "运费",
      "回收金额（元）",
      "私人备注",
      "媒介资料",
      "状态记录",
      "登记时间",
      "更新时间",
    ],
    ...data.items.map((i) => {
      const p = i.purchase;
      return [
        i.id,
        i.title,
        mediaNames[i.media_type],
        i.original_title,
        i.aliases,
        i.creator,
        i.publisher_or_label,
        i.region,
        i.language,
        i.release_year,
        i.edition_note,
        i.identifier_value,
        statusNames[i.status],
        i.visibility,
        i.tags?.join("，"),
        i.shelf_location,
        i.shelf_slot_code,
        i.shelf_slot_name,
        i.signer_names.join("，"),
        p?.date,
        p?.channel,
        p?.place,
        p?.currency,
        p && formatAmount(p.price_minor, p.currency),
        p && formatAmount(p.shipping_minor, p.currency),
        formatAmount(i.lifecycle?.amount_minor, "CNY"),
        i.notes,
        i.metadata,
        i.lifecycle,
        i.created_at,
        i.updated_at,
      ];
    }),
  ]);
}

type Request = (path: string) => Promise<Response>;
function versionKey(data: Pick<ExportData, "items" | "shelves">) {
  return JSON.stringify([
    data.items.map(({ id, revision }) => [id, revision]),
    data.shelves.map(({ id, updated_at }) => [id, updated_at]),
  ]);
}
export async function collectData(request: Request, progress: (n: number) => void) {
  const versions = async () =>
    versionKey(await (await request("/api/admin/export?page=versions")).json());
  const start = await versions();
  const data: ExportData = { items: [], shelves: [], signatures: [], images: [] };
  for (let page = 0; ; page++) {
    const part = await (await request(`/api/admin/export?page=${page}`)).json();
    for (const key of ["items", "shelves", "signatures", "images"] as const) {
      if (!Array.isArray(part[key])) throw new Error();
      data[key].push(...part[key]);
    }
    progress(data.items.length);
    if (!part.more) break;
  }
  const version = versionKey(data);
  if (version !== start || version !== (await versions())) throw new Error("changed");
  return data;
}
