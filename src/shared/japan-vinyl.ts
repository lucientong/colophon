import { barcode } from "./barcode.ts";
import { bookTextLimits } from "./books.ts";
import type { LookupResult } from "./lookup.ts";

function jan(raw: string) {
  if (raw.length > bookTextLimits.identifier_value) return;
  const parsed = barcode(raw);
  return parsed?.kind === "JAN" ? parsed.key : undefined;
}

export function japanVinylLinks(code: string): { label: string; url: string }[] {
  const key = jan(code);
  if (!key) return [];
  const shops: [string, string][] = [
    ["Disk Union", "diskunion.net/detail/"],
    ["Tower Records", "tower.jp/item/"],
  ];
  return shops.map(([label, site]) => ({
    label,
    url: `https://www.google.com/search?q=${encodeURIComponent(`site:${site} "${key}"`)}`,
  }));
}

const field =
  /^(フォーマット|規格番号|規格品番|レーベル|国\(Country\)|国内\/輸入|発売日|(?:JAN(?:コード)?|SKU|EAN)(?=[\d\s:]|$))\s*[:：]?\s*(.*)$/i;
const lp = /^(?:\d+\s*)?LP(?:\s*\(レコード\)|レコード)?$/i;
const unrelated =
  /^(?:関連商品|おすすめ商品|この商品を買った|メンバーズレビュー|こちらもおすすめ|レコメンド|他のフォーマット|この商品を見た)/;
const unsafe = /[:：]\/\/|[<>\p{Cc}\u202a-\u202e\u2066-\u2069]/u;
const miss = (): LookupResult => ({ candidate: null });

// Accept the selected product block only. Never query a pasted URL, scan the
// page for a second title, or combine the header of one edition with another.
export function parseJapanVinyl(code: string, text: string): LookupResult {
  const key = jan(code);
  if (!key || text.length > 32000 || unsafe.test(text.replace(/[\r\n\t]/g, ""))) return miss();
  const lines = text
    .split(/[\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const normalized = lines.map((s) => s.normalize("NFKC"));
  if (normalized.some((line) => unrelated.test(line))) return miss();
  const fields = new Map<string, string>();
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    const match = normalized[i]?.match(field);
    if (!match?.[1]) continue;
    if (start < 0) start = i;
    const name = match[1].toUpperCase().replace("JANコード", "JAN");
    const val = match[2] || normalized[++i];
    if (!val || unsafe.test(val) || field.test(val) || fields.has(name)) return miss();
    fields.set(name, val);
  }
  // Reject extra codes even in a recommendation without an EAN/SKU label.
  if ((normalized.join("\n").match(/\d{13,}/g)?.length ?? 0) > 1) return miss();
  const ids = ["JAN", "SKU", "EAN"].filter((k) => fields.has(k));
  if (ids.length !== 1 || !ids[0] || jan(fields.get(ids[0]) ?? "") !== key || start < 2)
    return miss();
  if (!lp.test(fields.get("フォーマット") ?? "")) return miss();
  if (fields.has("規格番号") === fields.has("規格品番")) return miss();
  const tower = fields.has("規格品番");
  const catalog = fields.get(tower ? "規格品番" : "規格番号") ?? "";
  if (!/^[A-Z0-9][A-Z0-9 ./_()-]{1,79}$/i.test(catalog)) return miss();
  const header = normalized.slice(0, start);
  if (header.some((s) => /^(?:CD|SACD|CDアルバム|DVD|Blu-ray)$/i.test(s))) return miss();
  const offset = tower && lp.test(header[0] ?? "") ? 1 : 0;
  if (start < offset + 2) return miss();
  if (header.slice(offset).some((s) => lp.test(s))) return miss();
  const title = lines[tower ? offset + 1 : 0];
  const creator = lines[tower ? offset : 1];
  const label = fields.get("レーベル") ?? null;
  if (
    tower &&
    header.some(
      (s) =>
        /^アーティスト\s*:/.test(s) && s.replace(/^アーティスト\s*:\s*/, "") !== header[offset],
    )
  )
    return miss();
  if (
    !title ||
    !creator ||
    title.length > bookTextLimits.title ||
    creator.length > bookTextLimits.creator ||
    (label && label.length > bookTextLimits.publisher_or_label)
  )
    return miss();
  const year = fields.get("発売日")?.match(/^([12]\d{3})(?:年|[-/]|$)/)?.[1];
  const country = fields.get("国(COUNTRY)");
  return {
    source: "日版资料",
    candidate: {
      title,
      creator,
      publisher_or_label: label,
      release_year: year ? Number(year) : null,
      edition_note: catalog,
      region:
        country && country.length <= bookTextLimits.region
          ? country
          : fields.get("国内/輸入") === "国内"
            ? "日本"
            : null,
    },
  };
}
