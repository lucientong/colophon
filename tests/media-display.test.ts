import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("the shared display keeps the lamp out of vinyl and omits absent details", async (t) => {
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
  assert.match(withObi, /33 RPM · 蓝 · 有侧标/);

  const other = display("game");
  assert.match(other, /data-lit="false"/);
  assert.match(other, /<button[^>]*hidden[^>]*study-lamp/);
});
