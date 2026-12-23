import {
  kitStatuses,
  kitTechniques,
  type Media,
  type Metadata,
  progress,
  type TextKey,
  textFields,
  type Variant,
} from "../shared/media.ts";

import { kitProgressInput } from "./books.ts";

export function readMetadata(media: Media, fields: FormData, rows: Variant[]) {
  const data: Metadata = {};
  for (const key of Object.keys(textFields[media]) as TextKey[])
    data[key] = String(fields.get(key) ?? "").trim();
  if (media === "vinyl") data.has_obi = fields.has("has_obi");
  if (media === "gacha") data.variants = rows.map((row) => ({ ...row, name: row.name.trim() }));
  if (media === "model_kit") return { ...data, ...kitProgressInput(fields) };
  return data;
}

export function MediaFields({
  media,
  initial,
  owned,
  rows,
  update,
}: {
  media: Media;
  initial?: Metadata;
  owned: boolean;
  rows: Variant[];
  update: (rows: Variant[]) => void;
}) {
  function edit(id: string, patch: Partial<Variant>) {
    update(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }
  return (
    <>
      {Object.keys(textFields[media]).length > 0 && (
        <div className="book-pair" key={media}>
          {Object.entries(textFields[media]).map(([key, label]) => (
            <label key={key}>
              {label}
              <input
                name={key}
                list={key === "grade" ? "kit-grades" : undefined}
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
        <section className="variants">
          <strong>款式清单</strong>
          <p aria-live="polite">{progress(rows)}</p>
          {rows.map(({ id, name, secret, qty }, index) => (
            <div key={id} className="variant" data-secret={secret}>
              <input
                type="checkbox"
                aria-label={`已收 ${name || index + 1}`}
                checked={qty > 0}
                onChange={(e) => edit(id, { qty: e.target.checked ? 1 : 0 })}
              />
              <input
                aria-label={`款式 ${index + 1}`}
                placeholder="款式名"
                required
                maxLength={120}
                value={name}
                onChange={(e) => edit(id, { name: e.target.value })}
              />
              <label className="media-check">
                <input
                  type="checkbox"
                  checked={secret}
                  onChange={(e) => edit(id, { secret: e.target.checked })}
                />
                隐藏
              </label>
              <input
                type="number"
                aria-label={`${name || index + 1} 数量`}
                inputMode="numeric"
                required
                min={0}
                max={999999}
                value={Number.isNaN(qty) ? "" : qty}
                onChange={(e) => edit(id, { qty: e.target.valueAsNumber })}
              />
              <button
                type="button"
                aria-label={`移除 ${name || index + 1}`}
                onClick={() => update(rows.filter((row) => row.id !== id))}
              >
                ×
              </button>
            </div>
          ))}
          <button
            type="button"
            disabled={rows.length >= 200}
            onClick={() =>
              update([...rows, { id: crypto.randomUUID(), name: "", qty: 0, secret: false }])
            }
          >
            ＋ 添加款式
          </button>
        </section>
      )}
    </>
  );
}
