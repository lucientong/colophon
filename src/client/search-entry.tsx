import { useLayoutEffect, useRef, useState } from "react";
import type { LookupResult } from "../shared/lookup.ts";

// Google supplies the suggestions as a styled fragment. Keep its styles local,
// and reject unexpected active content before mounting any part of the answer.
function suggestions(html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const el of template.content.querySelectorAll("*")) {
    if (!["style", "div", "span", "svg", "path", "circle", "g", "rect", "a"].includes(el.localName))
      return;
    for (const { name, value } of el.attributes) {
      if (name === "href" && el.localName === "a") {
        if (!/^https:\/\/www\.google\.com\/search\?/.test(value)) return;
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noopener noreferrer");
      } else if (
        !/^(?:class|id|role|aria-[a-z-]+|tabindex|target|rel|style|xmlns|width|height|viewBox|fill|fill-rule|clip-rule|stroke|stroke-width|stroke-linecap|stroke-linejoin|cx|cy|r|d|transform|x|y|rx|ry|focusable)$/i.test(
          name,
        )
      )
        return;
      if (name !== "href" && /(?:url\s*\(|@import|image-set|\\)/i.test(value)) return;
    }
    if (el.localName === "style" && /(?:url\s*\(|@import|image-set|\\)/i.test(el.textContent ?? ""))
      return;
  }
  return template.content;
}

export function SearchEntry({ result }: { result?: LookupResult }) {
  const root = useRef<HTMLDivElement>(null);
  const guidance = result?.guidance;
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    const host = root.current;
    if (!host || !guidance) return;
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    const fragment = suggestions(guidance.searchEntry);
    shadow.replaceChildren(...(fragment ? [fragment] : []));
    setFailed(!fragment);
  }, [guidance]);
  if (!guidance) return null;
  return (
    <aside className="lookup-guidance">
      <strong>
        {failed
          ? "无法安全显示搜索建议"
          : guidance.links.length
            ? "Gemini 联网参考 · 请对照实物"
            : "Gemini 未提供可验证来源 · 仅供参考"}
      </strong>
      {!failed && (
        <>
          <p>{guidance.text}</p>
          {guidance.links.map(({ url, label }, i) => (
            <a key={url + String(i)} href={url} target="_blank" rel="noopener noreferrer">
              {label} ↗
            </a>
          ))}
        </>
      )}
      <div style={{ contain: "paint", isolation: "isolate" }} ref={root} />
    </aside>
  );
}
