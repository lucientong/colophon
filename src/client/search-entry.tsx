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

// Deliberately small Markdown subset. All model text remains React text nodes.
// Links, images, embedded HTML and unsupported markup stay literal. Only the
// separately validated grounding links and Google suggestions are interactive.
function inline(text: string) {
  return text.split(/(\*\*[^*]+\*\*|__[^_]+__|\*[^*]+\*|`[^`]+`)/).map((part, i) => {
    if (i % 2 === 0) return part;
    const key = part + i;
    if (part.startsWith("`")) return <code key={key}>{part.slice(1, -1)}</code>;
    if (part.startsWith("**") || part.startsWith("__"))
      return <strong key={key}>{part.slice(2, -2)}</strong>;
    return <em key={key}>{part.slice(1, -1)}</em>;
  });
}

function Answer({ text }: { text: string }) {
  return text.split(/\r?\n/).map((line, i) => {
    const key = line + i;
    const heading = /^#{1,6}\s+(.+)/.exec(line);
    if (heading) return <h4 key={key}>{inline(heading[1] ?? "")}</h4>;
    const bullet = /^\s*[-*+]\s+(.+)/.exec(line);
    if (bullet)
      return (
        <p key={key} className="guidance-point">
          {inline(bullet[1] ?? "")}
        </p>
      );
    if (line.startsWith("> ")) return <blockquote key={key}>{inline(line.slice(2))}</blockquote>;
    return line ? <p key={key}>{inline(line)}</p> : <br key={key} />;
  });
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
    <details open className="lookup-guidance">
      <summary>
        {failed
          ? "无法安全显示搜索建议"
          : guidance.links.length
            ? `Gemini 联网参考 · ${guidance.links.length} 个来源`
            : guidance.searchReported
              ? "已检索，未提供可核对的链接 · 仅供参考"
              : "Gemini 未返回检索记录 · 仅供参考"}
      </summary>
      {!failed && (
        <>
          <div className="guidance-body">
            <Answer text={guidance.text} />
          </div>
          <div className="guidance-links">
            {guidance.links.map(({ url, label }, i) => (
              <a key={url + String(i)} href={url} target="_blank" rel="noopener noreferrer">
                {label} ↗
              </a>
            ))}
          </div>
        </>
      )}
      <div style={{ contain: "paint", isolation: "isolate" }} ref={root} />
    </details>
  );
}
