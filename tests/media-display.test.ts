import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("the shared display keeps the lamp off detail views and omits absent details", async (t) => {
  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => vite.close());
  const { MediaDisplay } = await vite.ssrLoadModule("/src/client/public-media-display.tsx");
  function display(media_type: string, metadata = {}) {
    return renderToStaticMarkup(
      createElement(MediaDisplay, {
        book: { id: "demo", title: "云海", media_type, metadata },
      }),
    );
  }

  const plain = display("vinyl", { has_obi: false });
  assert.match(plain, /抽出唱片/);
  assert.match(plain, /record-disc/);
  assert.doesNotMatch(plain, /study-lamp|record-obi|侧标|data-lit="true"|<p>/);
  assert.doesNotMatch(display("vinyl"), /侧标|record-obi/);

  const withObi = display("vinyl", { has_obi: true, rpm: "33 RPM", color: "蓝" });
  assert.match(withObi, /record-obi/);
  assert.match(withObi, /33 RPM<\/span><span>蓝<\/span><span>有侧标/);

  const other = display("game");
  assert.match(other, /data-lit="false"/);
  assert.doesNotMatch(other, /study-lamp/);
});

test("thumbnails and details share shells and show only authorized artwork", async (t) => {
  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => vite.close());
  const { MediaDisplay, MediaShell } = await vite.ssrLoadModule(
    "/src/client/public-media-display.tsx",
  );
  const { PublicCover } = await vite.ssrLoadModule("/src/client/public-cover.tsx");
  const book = { id: "sample", title: "云海" };
  for (const [platform, style] of [
    ["Nintendo Switch", "switch"],
    ["ＰＳ５", "playstation"],
    ["Xbox Series X", "xbox"],
    ["PSV", "retro"],
    ["GBA", "retro"],
    ["未知", "neutral"],
  ] as const) {
    for (const component of [PublicCover, MediaDisplay]) {
      const html = renderToStaticMarkup(
        createElement(component, {
          book: { ...book, media_type: "game", metadata: { platform } },
        }),
      );
      assert.ok(html.includes(`data-platform="${style}"`));
      assert.match(html, /case-band/);
    }
  }
  for (const [media_type, shell] of [
    ["vinyl", "record-obi"],
    ["figure", "figure-plinth"],
    ["model_kit", "kit-plinth"],
    ["game", "case-band"],
    ["gacha", "media-shell"],
  ] as const) {
    for (const imageUrl of [undefined, "blob:demo", "https://example.invalid/private"]) {
      const html = renderToStaticMarkup(
        createElement(MediaShell, {
          book: { ...book, media_type, metadata: { has_obi: true, box_status: "私人记录" } },
          imageUrl,
        }),
      );
      if (imageUrl === "blob:demo" && media_type === "game") {
        assert.match(html, /data-platform=/);
        assert.doesNotMatch(html, /case-band/);
      } else if (imageUrl === "blob:demo" && media_type === "vinyl") {
        assert.doesNotMatch(html, /record-obi/);
      } else if (imageUrl === "blob:demo" && media_type === "figure") {
        assert.match(html, /figure-plate/);
        assert.doesNotMatch(html, /figure-plinth/);
      } else {
        assert.ok(html.includes(shell), media_type);
      }
      assert.equal(html.includes("object-photo"), imageUrl === "blob:demo");
      assert.doesNotMatch(html, /example.invalid|私人记录/);
    }
  }
  for (const [color, tone] of [
    ["透明钴蓝", "cobalt"],
    ["白色", "white"],
    ["乳白", "white"],
    ["透明白", "frost"],
    ["透明", "clear"],
    ["红色", "red"],
    ["绿色", "green"],
    ["黄色", "yellow"],
    ["琥珀", "amber"],
    ["泼墨", "splatter"],
    ["colored", "black"],
    ["url(private)", "black"],
  ] as const) {
    const vinyl = { ...book, media_type: "vinyl", metadata: { color } };
    const detail = renderToStaticMarkup(createElement(MediaDisplay, { book: vinyl }));
    assert.ok(detail.includes(`data-color="${tone}"`));
    const cover = renderToStaticMarkup(createElement(PublicCover, { book: vinyl }));
    assert.doesNotMatch(cover, /record-obi|url\(private\)/);
  }
});
