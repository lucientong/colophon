import { useState } from "react";
import { barcode } from "../shared/barcode.ts";
import { japanVinylLinks, parseJapanVinyl } from "../shared/japan-vinyl.ts";
import type { LookupCandidate } from "../shared/lookup.ts";
import type { Completion } from "./lookup-fields.tsx";

type Props = { code: string; completion: Completion; disabled?: boolean };

export function JapanVinyl({ code, completion, disabled }: Props) {
  const [preview, setPreview] = useState<LookupCandidate | null>();
  const [notice, setNotice] = useState("");
  if (!/^(45|49)\d{11}$/.test(code) || barcode(code)?.key !== code) return null;
  const links = japanVinylLinks(code);
  const exact = completion.rows?.some((row) => !row.weak);
  const borrowed = Object.values(completion.applied).some((field) => field.weak);
  if (!links.length || exact) return null;

  function accept(form: HTMLFormElement | null) {
    if (!form || !preview || disabled || borrowed) return;
    const input = form.elements.namedItem("identifier_value");
    if (!(input instanceof HTMLInputElement) || barcode(input.value)?.key !== code)
      return setNotice("条码已更改，未填入资料。");
    completion.receive(form, {
      source: "日版资料",
      candidate: preview,
      attempts: completion.result?.attempts,
      guidance: completion.result?.guidance,
    });
  }

  return (
    <details
      className="lookup-catalog"
      onToggle={(event) => {
        if (!event.currentTarget.open) {
          const input = event.currentTarget.querySelector("textarea");
          if (input) input.value = "";
          setPreview(undefined);
          setNotice("");
        }
      }}
    >
      <summary>从日本唱片店页面补全</summary>
      <p>
        点店名用 Google 搜索条码 {code}。Disk Union 从标题、Tower Records 从艺人开始，复制到 EAN 或
        SKU。保留换行和盘号，只粘贴一版。
      </p>
      <div className="lookup-actions">
        {links.map((link) => (
          <a key={link.url} href={link.url} target="_blank" rel="noopener noreferrer">
            {link.label} ↗
          </a>
        ))}
      </div>
      <textarea
        aria-label="日版商品页文字"
        rows={3}
        autoComplete="off"
        spellCheck={false}
        placeholder="粘贴商品页文字，仅在本机核对"
        disabled={disabled}
        onChange={(e) => {
          e.stopPropagation();
          const value = e.currentTarget.value;
          setNotice("");
          setPreview(value.trim() ? parseJapanVinyl(code, value).candidate : undefined);
        }}
      />
      {preview && (
        <div className="catalog-edition">
          <strong>{preview.title}</strong>
          <p>
            {[
              preview.creator,
              preview.publisher_or_label,
              preview.edition_note,
              preview.release_year,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <div className="lookup-actions">
            <button
              type="button"
              disabled={disabled || borrowed}
              onClick={(e) => accept(e.currentTarget.form)}
            >
              核对无误，补全空白项
            </button>
          </div>
        </div>
      )}
      <p role="status">
        {notice ||
          (borrowed
            ? "请先撤销借用的盘号资料，再补全日版。"
            : preview === null
              ? "未识别出唯一同码 LP，请核对页面是否包含标题、艺人、格式和完整条码。"
              : "")}
      </p>
    </details>
  );
}
