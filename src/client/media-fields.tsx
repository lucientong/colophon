import { type ReactNode, useMemo } from "react";
import type { Book } from "../shared/books.ts";
import {
  kitDisplayStyles,
  kitStatuses,
  kitTechniques,
  type Media,
  type Metadata,
  type TextKey,
  textFields,
  type Variant,
} from "../shared/media.ts";

import { kitProgressInput } from "./books.ts";
import { albumInput, VariantAlbum } from "./variant-album.tsx";

export function readMetadata(media: Media, fields: FormData, rows: Variant[]) {
  const data: Metadata = {};
  for (const key of Object.keys(textFields[media]) as TextKey[])
    data[key] = String(fields.get(key) ?? "").trim();
  if (media === "vinyl") data.has_obi = fields.has("has_obi");
  if (media === "gacha") return { ...data, ...albumInput(rows, fields) };
  if (media === "model_kit") {
    const style = fields.get("display_style");
    data.display_style = style === "box" || style === "case" ? style : null;
    return { ...data, ...kitProgressInput(fields) };
  }
  return data;
}

export function MediaFields({
  media,
  books,
  initial,
  releaseBadge,
  owned,
  rows,
  update,
}: {
  media: Media;
  books?: Book[];
  initial?: Metadata;
  releaseBadge?: ReactNode;
  owned: boolean;
  rows: Variant[];
  update: (rows: Variant[]) => void;
}) {
  const suggestions = useMemo(() => {
    if (!books || !["figure", "model_kit", "gacha"].includes(media)) return [];
    const keys = ["manufacturer", "line", "ip", "series"] as const;
    return keys
      .filter((key) => Object.hasOwn(textFields[media], key))
      .map((key) => {
        const values = new Set<string>();
        for (const book of books) {
          const value = book.metadata?.[key];
          if (value) values.add(value);
        }
        return { key, values: [...values] };
      });
  }, [books, media]);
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
          {Object.entries(textFields[media]).map(([key, label]) => (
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
                <option value="">未登记</option>
                {Object.entries(kitStatuses).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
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
          </div>
          {!owned && <p>入库后可登记进度与工艺。保存为在途或心愿单会清除这两项记录。</p>}
        </div>
      )}
      {media === "gacha" && (
        <VariantAlbum rows={rows} update={update} initialPartial={initial?.partial_album} />
      )}
    </>
  );
}
