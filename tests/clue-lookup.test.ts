import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { app } from "../src/server/app.ts";
import { gemini } from "../src/server/gemini.ts";
import { maxClueBytes, maxClueLength, validClue } from "../src/shared/clues.ts";
import type { LookupResult } from "../src/shared/lookup.ts";

const env = { GEMINI_API_KEY: "test-key" };
const init = (body: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json", Cookie: "private-notes" },
  body: JSON.stringify(body),
});
const ask = (body: unknown) => gemini.request("/scan/clue", init(body), env);
const read = async (response: Response) => (await response.json()) as LookupResult;
const code = "4006381333931";
const generated = "示例玩具，需进一步核对。";
const response = () =>
  Response.json({
    candidates: [{ finishReason: "STOP", content: { parts: [{ text: generated }] } }],
  });

// An 8 x 8 solid grey JPEG. A single block uses two one-bit Huffman codes.
const segment = (tag: number, ...data: number[]) => [0xff, tag, 0, data.length + 2, ...data];
const codeLengths = [1, ...Array(15).fill(0)];
const jpeg = (width = 8, height = 8, meta: number[] = []) =>
  String.fromCharCode(
    0xff,
    0xd8,
    ...meta,
    ...segment(0xdb, 0, ...Array(64).fill(1)),
    ...segment(0xc0, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0),
    ...segment(0xc4, 0, ...codeLengths, 0, 0x10, ...codeLengths, 0),
    ...segment(0xda, 1, 1, 0, 0, 63, 0),
    0x3f,
    0xff,
    0xd9,
  );
const image = btoa(jpeg());
let clock = Date.now();
function intercept(reply = response) {
  mock.method(Date, "now", () => clock);
  clock += 5000;
  return mock.method(globalThis, "fetch", async (_url: string, _init: RequestInit) => reply());
}

afterEach(() => mock.restoreAll());

test("clues support models, nonstandard numbers, feature hints or a photo alone", () => {
  for (const clue of [
    "15049",
    "261008",
    "作品名 扭蛋 蓝衣",
    "RG 1/144",
    "系".repeat(maxClueLength),
  ])
    assert.ok(validClue(clue, false));
  assert.ok(validClue("", true));
  for (const clue of [
    "",
    "  ",
    "\n",
    "线索\t文本",
    "\0",
    "x".repeat(maxClueLength + 1),
    code,
    "4 006381-333931",
    "example@test.invalid",
    "https://example.invalid",
    "防伪码 123",
  ])
    assert.equal(validClue(clue, false), false);
  assert.equal(validClue(code, true), false);
  assert.equal(validClue("商品 4 006381-333931", true), false);
  assert.equal(validClue("ISBN 978-0-8044-2957-3", false), false);
});

test("clue endpoint rejects unauthenticated, unbounded and unexpected payloads without forwarding", async () => {
  const fetcher = intercept();
  const path = "/api/admin/scan/clue";
  const denied = await app.request(path, init({ clue: "线索", image }));
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("cache-control"), "no-store");
  assert.equal(
    (
      await gemini.request(
        "/scan/clue",
        { ...init({ clue: "线索" }), headers: { "content-type": "text/plain" } },
        env,
      )
    ).status,
    400,
  );
  for (const bad of [
    null,
    [],
    {},
    { image },
    { clue: null, image },
    { clue: "" },
    { clue: code, image },
    { clue: "商品", notes: "私密" },
    { clue: "商品", media: "game" },
    { clue: "商品", saveCover: true },
    { clue: "商品", image: [image] },
    { clue: "商品", image: null },
  ]) {
    assert.equal((await ask(bad)).status, 400);
  }
  assert.equal((await ask({ clue: "", image: "A".repeat(maxClueBytes * 2) })).status, 413);
  assert.equal(
    (await gemini.request("/scan/gemini", init({ code, media: "game", image }), env)).status,
    400,
  );
  assert.equal(
    (await read(await gemini.request("/scan/clue", init({ clue: "商品" }), {}))).attempts?.[0]
      ?.status,
    "unavailable",
  );
  assert.equal(fetcher.mock.callCount(), 0);
});

test("invalid, oversized, truncated, multi-image and non-JPEG uploads cannot reach the provider", async () => {
  const fetcher = intercept();
  for (const value of [
    "not base64",
    "",
    `data:image/jpeg;base64,${image}`,
    btoa("not jpeg"),
    btoa(jpeg(0)),
    btoa(jpeg(1025)),
    btoa(jpeg(8, 1025)),
    btoa(jpeg().slice(0, -2)),
    btoa(jpeg().replace("\x3f\xff\xd9", "\xff\xd9")),
    btoa(jpeg().repeat(2)),
    btoa("\xff\xd8\xff\xd9"),
    btoa("x".repeat(maxClueBytes + 1)),
  ]) {
    assert.equal((await ask({ clue: "玩具", image: value })).status, 400);
  }
  assert.equal(fetcher.mock.callCount(), 0);
});

test("only a single metadata-free JPEG is sent, and the clue is reference-only", async () => {
  const fetcher = intercept();
  const secret = Array.from("Exif\0\0location", (c) => c.charCodeAt(0));
  const incoming = btoa(jpeg(8, 8, [...segment(0xe1, ...secret), ...segment(0xfe, ...secret)]));
  for (const clue of ["", "模拟 123"]) {
    clock += 2000;
    const result = await read(await ask({ clue, image: incoming }));
    assert.equal(result.guidance?.text, generated);
    assert.equal(result.candidate, null);
    assert.equal(result.attempts?.[0]?.status, "weak");
    const [url, request] = fetcher.mock.calls.at(-1)?.arguments ?? [];
    assert.ok(url && request);
    assert.equal(new URL(String(url)).hostname, "generativelanguage.googleapis.com");
    assert.equal(request.redirect, "error");
    assert.ok(request.signal);
    const headers = new Headers(request.headers);
    assert.equal(headers.get("x-goog-api-key"), env.GEMINI_API_KEY);
    assert.equal(headers.get("Cookie"), null);
    const sent = JSON.parse(String(request.body));
    assert.deepEqual(sent.tools, [{ google_search: {} }]);
    assert.equal(sent.contents.length, 1);
    const parts = sent.contents[0].parts;
    assert.equal(parts.length, 2);
    assert.ok(parts[0].text.includes(JSON.stringify(clue)));
    assert.deepEqual(parts[1], { inlineData: { mimeType: "image/jpeg", data: image } });
  }
});

test("text-only clues and barcodes never attach a photo and share the paid throttle", async () => {
  const fetcher = intercept();
  const result = await read(await ask({ clue: "短关键词" }));
  assert.equal(result.guidance?.text, generated);
  const barcode = () => gemini.request("/scan/gemini", init({ code, media: "game" }), env);
  assert.equal((await read(await barcode())).attempts?.[0]?.status, "limited");
  assert.equal(fetcher.mock.callCount(), 1);
  clock += 2000;
  await barcode();
  assert.equal(fetcher.mock.callCount(), 2);
  for (const call of fetcher.mock.calls) {
    const sent = JSON.parse(String(call.arguments[1]?.body));
    assert.deepEqual(sent.tools, [{ google_search: {} }]);
    const parts = sent.contents[0].parts;
    assert.equal(parts.length, 1);
    assert.deepEqual(Object.keys(parts[0]), ["text"]);
  }
  assert.ok(!String(fetcher.mock.calls[1]?.arguments[1]?.body).includes("短关键词"));
});

test("clue sources are separate from optional search suggestions and model text", async () => {
  const url = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/fixture";
  const source = { web: { uri: url, title: "产品目录" } };
  const text = "https://example.invalid/answer";
  let chunks: unknown[] = [source, source, { web: { uri: "https://example.invalid/other" } }];
  const fetcher = intercept(() =>
    Response.json({
      candidates: [
        {
          finishReason: "STOP",
          content: { parts: [{ text }] },
          groundingMetadata: { webSearchQueries: ["query fixture"], groundingChunks: chunks },
        },
      ],
    }),
  );
  const withSource = await read(await ask({ clue: "测试玩具" }));
  assert.equal(withSource.guidance?.text, text);
  assert.deepEqual(withSource.guidance?.links, [{ url, label: "产品目录" }]);
  assert.equal(withSource.guidance?.searchEntry, "");
  assert.equal(JSON.stringify(withSource).includes("query fixture"), false);
  chunks = [];
  clock += 2000;
  const noSource = await read(await ask({ clue: "测试玩具" }));
  assert.equal(noSource.guidance?.searchReported, true);
  assert.deepEqual(noSource.guidance?.links, []);
  assert.equal(noSource.candidate, null);
  assert.equal(fetcher.mock.callCount(), 2);
});
