import { useRef, useState } from "react";
import { type Metadata, progress, type Variant } from "../shared/media.ts";
import "./variant-album.css";

type Props = { rows: Variant[]; update: (rows: Variant[]) => void };

export function albumInput(rows: Variant[], fields: FormData) {
  return {
    variants: rows.map(({ note, ...row }) => ({
      ...row,
      name: row.name.trim(),
      ...(note?.trim() ? { note: note.trim() } : {}),
    })),
    partial_album: fields.has("partial_album"),
  };
}

function makeVariant(name = "", secret = false): Variant {
  return { id: crypto.randomUUID(), name, secret, qty: 0 };
}

function PasteNames({ rows, update }: Props) {
  const [message, setMessage] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  function add(field: HTMLTextAreaElement) {
    const additions: Variant[] = [];
    const seen = new Set(rows.map((row) => row.name.trim()));
    for (const line of field.value.split(/\r?\n/)) {
      const text = line.trim();
      if (!text) continue;
      const secret = text.startsWith("*") || text.startsWith("＊");
      const name = secret ? text.slice(1).trim() : text;
      if (!name || name.length > 120 || name.includes("\0"))
        return setMessage("每款需填写 1 至 120 个字。");
      if (seen.has(name)) return setMessage(`「${name}」已存在，请去掉重复行或补充款式区别。`);
      seen.add(name);
      additions.push(makeVariant(name, secret));
      if (rows.length + additions.length > 200) return setMessage("每个系列最多 200 款。");
    }
    if (!additions.length) return setMessage("请先填写款名。");
    update([...rows, ...additions]);
    field.value = "";
    field.setCustomValidity("");
    setMessage(`已添加 ${additions.length} 款。`);
  }
  return (
    <details className="variant-paste">
      <summary>批量添加款式</summary>
      <label>
        每行一款，隐藏款在行首加 *
        <textarea
          ref={input}
          rows={4}
          placeholder={rows.length ? "" : "晚风\n月光\n* 流星"}
          onChange={(event) => {
            event.target.setCustomValidity(
              event.target.value.trim() ? "请先加入图鉴或清空款名。" : "",
            );
            setMessage("");
          }}
        />
      </label>
      <button
        type="button"
        onClick={() => {
          if (input.current) add(input.current);
        }}
      >
        加入图鉴
      </button>
      <p role="status">{message}</p>
    </details>
  );
}

export function SupplementVariants({
  rows,
  update,
  reference,
}: {
  rows: Variant[];
  update: Props["update"];
  reference: Variant[];
}) {
  const seen = new Set(rows.map((v) => v.name.trim()));
  const missing = reference.filter((v) => {
    const name = v.name.trim();
    if (!name || seen.has(name)) return false;
    seen.add(name);
    return true;
  });
  if (!missing.length) return null;
  return (
    <details className="variant-paste">
      <summary>同码资料里另有 {missing.length} 个款名</summary>
      <p>{missing.map((v) => (v.secret ? "隐藏 · " : "") + v.name).join("、")}</p>
      <p>请核对是否同款异名。原有款式和件数保留，新款按未收录入。</p>
      {rows.length + missing.length > 200 ? (
        <p>补齐后超过 200 款，请手动整理。</p>
      ) : (
        <button
          type="button"
          onClick={() => update([...rows, ...missing.map((v) => makeVariant(v.name, v.secret))])}
        >
          补入这些款式
        </button>
      )}
    </details>
  );
}
type AlbumProps = Props & { initialPartial?: boolean; reference?: Metadata; quick?: boolean };

export function VariantAlbum({ rows, update, initialPartial, reference, quick }: AlbumProps) {
  const [partial, setPartial] = useState(initialPartial ?? rows.length === 0);
  const [editing, setEditing] = useState(false);
  function edit(id: string, patch: Partial<Variant>) {
    update(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }
  const incomplete = rows.some(
    ({ name, qty }) => !name.trim() || !Number.isInteger(qty) || qty < 0 || qty > 999999,
  );
  return (
    <section className="variants" data-quick={quick}>
      {partial && <input type="hidden" name="partial_album" value="1" />}
      <div className="variant-toolbar">
        <strong>{partial ? "已知款式" : "款式图鉴"}</strong>
        {rows.length > 0 && (
          <button type="button" disabled={incomplete} onClick={() => setEditing(!editing)}>
            {editing || incomplete ? "返回图鉴" : "编辑款式"}
          </button>
        )}
      </div>
      <p aria-live="polite">{incomplete ? "请填写款名和有效数量。" : progress(rows, partial)}</p>
      {editing || incomplete ? (
        rows.map(({ id, name, secret, qty, note }, index) => (
          <div key={id} className="variant-edit">
            <input
              aria-label={`款式 ${index + 1}`}
              placeholder="款式名"
              required
              pattern=".*\S.*"
              maxLength={120}
              value={name}
              onChange={(e) => edit(id, { name: e.target.value })}
            />
            <button
              type="button"
              aria-label={`移除 ${name || index + 1}`}
              onClick={() => {
                if (qty > 0 && !window.confirm(`移除「${name}」及已收的 ${qty} 件？`)) return;
                update(rows.filter((row) => row.id !== id));
              }}
            >
              ×
            </button>
            <label className="media-check">
              <input
                type="checkbox"
                checked={secret}
                onChange={(e) => edit(id, { secret: e.target.checked })}
              />
              隐藏
            </label>
            <label className="media-check">
              数量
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
            </label>
            <label className="variant-note">
              私人短备注
              <input
                aria-label={`${name || index + 1} 私人短备注`}
                placeholder="如 1 件未拆，1 件摆在书桌"
                maxLength={80}
                value={note ?? ""}
                onChange={(e) => edit(id, { note: e.target.value })}
              />
            </label>
          </div>
        ))
      ) : (
        <div className="variant-grid">
          {rows.map(({ id, name, secret, qty }) => (
            <div key={id} className="variant-card" data-owned={qty > 0}>
              <label>
                <input
                  type="checkbox"
                  aria-label={`已收 ${name}`}
                  aria-description={`${secret ? "隐藏款" : "常规款"}，共 ${qty} 件`}
                  checked={qty > 0}
                  onChange={(e) => {
                    if (qty > 1 && !window.confirm(`清空「${name}」的 ${qty} 件收藏？`)) return;
                    edit(id, { qty: e.target.checked ? 1 : 0 });
                  }}
                />
                <span>
                  {secret && <b>隐藏</b>}
                  {name}
                </span>
              </label>
              <div className="variant-count">
                <button
                  type="button"
                  aria-label={`减少 ${name}`}
                  disabled={!qty}
                  onClick={() => edit(id, { qty: qty - 1 })}
                >
                  −
                </button>
                <span>{qty}</span>
                <button
                  type="button"
                  aria-label={`增加 ${name}`}
                  disabled={qty >= 999999}
                  onClick={() => edit(id, { qty: qty + 1 })}
                >
                  ＋
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      {(!rows.length || (partial && !editing)) && (
        <button
          type="button"
          disabled={rows.length >= 200}
          onClick={() => {
            setPartial(true);
            setEditing(true);
            update([...rows, { ...makeVariant(), qty: 1 }]);
          }}
        >
          {rows.length ? "＋ 记下新收的款式" : "只记手中这一款"}
        </button>
      )}
      {(editing || incomplete) && rows.length > 0 && (
        <button
          type="button"
          disabled={rows.length >= 200}
          onClick={() => {
            setEditing(true);
            update([...rows, makeVariant()]);
          }}
        >
          ＋ 添加款式
        </button>
      )}
      {reference?.variants && (
        <SupplementVariants
          rows={rows}
          reference={reference.variants}
          update={(next) => {
            // Only a compatible full reference can establish the total.
            const full =
              !reference.partial_album &&
              next.every((row) =>
                reference.variants?.some(
                  (ref) => ref.name.trim() === row.name.trim() && ref.secret === row.secret,
                ),
              );
            setPartial(!full);
            update(next);
            setEditing(false);
          }}
        />
      )}
      {rows.length > 0 && (
        <details className="variant-paste">
          <summary>{partial ? "完善整套图鉴" : "调整图鉴范围"}</summary>
          <p>只记了部分款式时不显示收集比例。常规和隐藏款都已列出后再标为完整。</p>
          <button
            type="button"
            disabled={incomplete}
            onClick={() => {
              setPartial(!partial);
              update(rows);
            }}
          >
            {partial ? "已列出全部款式" : "仅记录部分款式"}
          </button>
        </details>
      )}
      <PasteNames
        rows={rows}
        update={(all) => {
          if (!rows.length) setPartial(false);
          update(all);
          setEditing(false);
        }}
      />
    </section>
  );
}
