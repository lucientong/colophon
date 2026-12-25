import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { barcode } from "../shared/barcode.ts";
import type { LookupAttempt, LookupResult } from "../shared/lookup.ts";
import { isMedia, type Media, mediaNames, type RecordFormat, record } from "../shared/media.ts";
import type { AccessEnv } from "./access.ts";
import { failureStatus, isbn13 } from "./lookup-source.ts";

const endpoint =
  "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent";
const instruction =
  "请调用 Google 搜索一次。查询词只用带英文双引号的完整条码数字，不加类别或国家。查阅各语言的商品页、发行目录和专业零售商。用简体中文给收藏者一段不超过120字的核对参考。只引用检索结果明确列有该条码且媒介匹配的页面，给出标题（保留原名）、作者或品牌、出版社或厂牌、规格。分清作品和发行版本，盲盒只查系列，不推断内款、数量或概率。没有同码证据请直说未确认，禁止猜测。纯文本，不要输出链接。";

function result(
  status: LookupAttempt["status"],
  guidance?: LookupResult["guidance"],
): LookupResult {
  return {
    candidate: null,
    attempts: [{ source: "Gemini", status }],
    ...(guidance ? { guidance } : {}),
  };
}

// The model's answer, support segments, and even the submitted query may echo
// the GTIN. None is a provider record. Keep the entire answer out of drafts.
export function reference(data: unknown): LookupResult {
  if (!record(data) || !Array.isArray(data.candidates)) return result("unavailable");
  const c = data.candidates[0];
  if (
    !record(c) ||
    c.finishReason !== "STOP" ||
    !record(c.content) ||
    !Array.isArray(c.content.parts)
  )
    return result("unavailable");
  const text = c.content.parts
    .filter(record)
    .filter((p) => !p.thought && typeof p.text === "string")
    .map((p) => p.text)
    .join("");
  if (!text.trim() || text.length > 2400) return result("unavailable");
  const m = c.groundingMetadata;
  if (!record(m)) return result("weak", { text, searchEntry: "", links: [] });
  const searchEntry = record(m.searchEntryPoint) && m.searchEntryPoint.renderedContent;
  if (typeof searchEntry !== "string" || !searchEntry.trim() || searchEntry.length > 50000)
    return result("unavailable");
  const links = [];
  if (Array.isArray(m.groundingChunks)) {
    for (const chunk of m.groundingChunks) {
      if (!record(chunk) || !record(chunk.web)) continue;
      const { uri, title } = chunk.web;
      if (
        typeof uri !== "string" ||
        uri.length > 4096 ||
        !/^https:\/\/vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\/[\w.~-]+[=]*$/.test(
          uri,
        )
      )
        continue;
      links.push({
        url: uri,
        label:
          typeof title === "string" && title.length > 0 && title.length < 300 ? title : "参考来源",
      });
    }
  }
  return result("weak", { text, searchEntry, links });
}

export async function consult(
  code: string,
  media: Media,
  key: string,
  format: RecordFormat = "vinyl",
): Promise<LookupResult> {
  const signal = AbortSignal.timeout(8000);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      signal,
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                text: `${instruction}\n${media === "vinyl" ? (format === "cd" ? "CD 光盘" : "黑胶") : mediaNames[media]} ${code}`,
              },
            ],
          },
        ],
        tools: [{ google_search: {} }],
        generationConfig: { maxOutputTokens: 550, thinkingConfig: { thinkingLevel: "minimal" } },
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return result(response.status === 429 ? "limited" : "unavailable");
    }
    return reference(await response.json());
  } catch (error) {
    return result(signal.aborted ? "timeout" : failureStatus(error));
  }
}

export const gemini = new Hono<{ Bindings: Pick<AccessEnv["Bindings"], "GEMINI_API_KEY"> }>();
// Courtesy limits per Worker instance. No persistent barcode or answer cache.
let next = 0;
gemini.post(
  "/scan/gemini",
  bodyLimit({ maxSize: 512, onError: (c) => c.json({ error: "invalid_input" }, 413) }),
  async (c) => {
    const data = /^application\/json(?:;|$)/i.test(c.req.header("content-type") ?? "")
      ? await c.req.json<unknown>().catch(() => null)
      : null;
    if (
      !record(data) ||
      Object.keys(data).length !== (data.media === "vinyl" && data.format === "cd" ? 3 : 2) ||
      typeof data.code !== "string" ||
      !/^\d{13}$/.test(data.code) ||
      barcode(data.code)?.key !== data.code ||
      !isMedia(data.media) ||
      (data.media === "book" && !isbn13(data.code))
    )
      return c.json({ error: "invalid_input" }, 400);
    const key = c.env?.GEMINI_API_KEY?.trim();
    if (!key) return c.json(result("unavailable"));
    if (Date.now() < next) return c.json(result("limited"));
    next = Date.now() + 1100;
    return c.json(await consult(data.code, data.media, key, data.format === "cd" ? "cd" : "vinyl"));
  },
);
