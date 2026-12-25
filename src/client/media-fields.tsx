import { type ReactNode, useMemo } from "react";
import type { Book } from "../shared/books.ts";
import {
  cdPackaging,
  type KitType,
  kitDisplayStyles,
  kitStatuses,
  kitTechniques,
  type Media,
  type Metadata,
  maxPieceCount,
  type RecordFormat,
  type TextKey,
  textFields,
  type Variant,
  validPackaging,
} from "../shared/media.ts";

import { kitProgressInput } from "./books.ts";
import { albumInput, VariantAlbum } from "./variant-album.tsx";

export function readMetadata(media: Media, fields: FormData, rows: Variant[]) {
  const data: Metadata = {};
  for (const key of Object.keys(textFields[media]) as TextKey[])
    if (fields.has(key)) data[key] = String(fields.get(key)).trim();
  if (media === "vinyl") {
    data.has_obi = fields.has("has_obi");
    data.format = fields.get("record_format") === "cd" ? "cd" : "vinyl";
    if (data.format === "cd") {
      const packaging = fields.get("packaging");
      data.packaging = validPackaging(packaging) ? packaging : null;
    }
  }
  if (media === "gacha") return { ...data, ...albumInput(rows, fields) };
  if (media === "model_kit") {
    const style = fields.get("display_style");
    data.display_style = style === "box" || style === "case" ? style : null;
    const progress = kitProgressInput(fields);
    if (fields.get("kit_type") === "lego") {
      data.kit_type = "lego";
      data.piece_count = Number(fields.get("piece_count")) || null;
      data.set_number = String(fields.get("set_number") ?? "")
        .normalize("NFKC")
        .trim();
      data.build_status = progress.build_status;
      return data;
    }
    data.kit_type = "plastic_model";
    return { ...data, ...progress };
  }
  return data;
}

export function MediaFields({
  media,
  books,
  initial,
  recordFormat,
  kitType,
  checkNumber,
  releaseBadge,
  owned,
  rows,
  update,
}: {
  media: Media;
  books?: Book[];
  initial?: Metadata;
  recordFormat?: RecordFormat;
  kitType?: KitType;
  checkNumber: (value: string) => void;
  releaseBadge?: ReactNode;
  owned: boolean;
  rows: Variant[];
  update: (rows: Variant[]) => void;
}) {
  const lego = media === "model_kit" && kitType === "lego";
  const cd = media === "vinyl" && recordFormat === "cd";
  const specs: Record<string, string> = lego
    ? { manufacturer: "品牌", series: "主题系列" }
    : cd
      ? { discogs_id: textFields.vinyl.discogs_id }
      : textFields[media];
  const suggestions = useMemo(() => {
    if (!books || !["figure", "model_kit", "gacha"].includes(media)) return [];
    const keys = ["manufacturer", "line", "ip", "series"] as const;
    return keys
      .filter((key) => Object.hasOwn(textFields[media], key))
      .map((key) => {
        const values = new Set<string>();
        for (const book of books) {
          if (
            media === "model_kit" &&
            (book.media_type !== media || (book.metadata?.kit_type === "lego") !== lego)
          )
            continue;
          const value = book.metadata?.[key];
          if (value) values.add(value);
        }
        return { key, values: [...values] };
      });
  }, [books, media, lego]);
  return (
    <>
      {suggestions.map(({ key, values }) => (
        <datalist key={key} id={`known-${key}`}>
          {values.map((value) => (
            <option key={value} value={value} />
          ))}
        </datalist>
      ))}
      {Object.keys(textFields[media]).length > 0 && (
        <div className="book-pair" key={media}>
          {lego && (
            <>
              <label>
                套装编号
                <input
                  name="set_number"
                  placeholder="如 10316"
                  maxLength={40}
                  defaultValue={initial?.set_number}
                  onChange={(event) => checkNumber(event.currentTarget.value)}
                />
              </label>
              <label>
                颗粒数
                <input
                  name="piece_count"
                  type="number"
                  min={1}
                  step={1}
                  max={maxPieceCount}
                  inputMode="numeric"
                  defaultValue={initial?.piece_count ?? ""}
                />
              </label>
            </>
          )}
          {cd && (
            <label>
              包装
              <select name="packaging" defaultValue={initial?.packaging ?? ""}>
                <option value="">未记录</option>
                {cdPackaging.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
          )}
          {Object.entries(specs).map(([key, label]) => (
            <div key={key}>
              <label>
                {label}
                <input
                  name={key}
                  list={
                    key === "grade"
                      ? "kit-grades"
                      : suggestions.some((s) => s.key === key)
                        ? `known-${key}`
                        : undefined
                  }
                  maxLength={200}
                  defaultValue={initial?.[key as TextKey] ?? ""}
                />
                {key === "grade" && (
                  <datalist id="kit-grades">
                    {["EG", "HG", "RG", "MG", "MGEX", "PG", "SD"].map((grade) => (
                      <option key={grade} value={grade} />
                    ))}
                  </datalist>
                )}
              </label>
              {key === "discogs_id" && releaseBadge}
            </div>
          ))}
          {media === "vinyl" && (
            <label className="media-check">
              <input type="checkbox" defaultChecked={initial?.has_obi} name="has_obi" />
              带侧标（OBI）
            </label>
          )}
        </div>
      )}
      {media === "model_kit" && (
        <div>
          <label>
            展示方式
            <select name="display_style" defaultValue={initial?.display_style ?? ""}>
              <option value="">自动（按图片判断）</option>
              {Object.entries(kitDisplayStyles).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <div hidden={!owned}>
            <label>
              拼装进度
              <select name="build_status" defaultValue={initial?.build_status ?? ""}>
                <option value="">未记录</option>
                {Object.entries(kitStatuses).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {!lego && (
              <fieldset className="kit-techniques">
                <legend>制作工艺</legend>
                {Object.entries(kitTechniques).map(([key, label]) => (
                  <label key={key} className="media-check">
                    <input
                      type="checkbox"
                      name="techniques"
                      value={key}
                      defaultChecked={initial?.techniques?.some((value) => value === key)}
                    />
                    {label}
                  </label>
                ))}
              </fieldset>
            )}
          </div>
          {!owned && (
            <p>
              {lego
                ? "标为已拥有后可记录拼装进度。保存为在途或心愿单会清除进度。"
                : "标为已拥有后可记录进度与工艺。保存为在途或心愿单会清除这两项记录。"}
            </p>
          )}
        </div>
      )}
      {media === "gacha" && (
        <VariantAlbum rows={rows} update={update} initialPartial={initial?.partial_album} />
      )}
    </>
  );
}
