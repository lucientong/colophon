import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { filterPublicBooks, type PublicBook, publicMedia } from "../src/client/public-books.ts";
import {
  type KitStatus,
  type KitTechnique,
  kitStatuses,
  kitTechniques,
} from "../src/shared/media.ts";

const status: KitStatus = "completed";
const technique: KitTechnique = "panel_lining";
const kit: PublicBook = {
  id: "kit",
  media_type: "model_kit",
  title: "远洋巡航型",
  creator: null,
  original_title: null,
  publisher_or_label: null,
  language: null,
  region: null,
  edition_note: null,
  release_year: null,
  has_signed: false,
  metadata: {
    grade: "MG",
    scale: "1/100",
    subject: "海燕七号",
    series: "晨星计划",
    manufacturer: "纸舟社",
    build_status: status,
    techniques: [technique],
  },
};

test("visitor filters are derived from public items and search uses only public kit metadata", () => {
  const book = { ...kit, media_type: undefined, metadata: undefined };
  assert.deepEqual(publicMedia([]), []);
  assert.deepEqual(publicMedia([kit, kit]), ["model_kit"]);
  assert.deepEqual(publicMedia([kit, book]), ["book", "model_kit"]);
  for (const term of [
    "机体不存在",
    status,
    technique,
    kitStatuses[status],
    kitTechniques[technique],
  ]) {
    assert.deepEqual(filterPublicBooks([kit], term, false), []);
  }
  for (const term of ["拼装模型", "晨星 纸舟 海燕", "ＭＧ １／１００", "mg1/100"]) {
    assert.deepEqual(filterPublicBooks([kit], term, false, "model_kit"), [kit]);
  }
  assert.deepEqual(filterPublicBooks([kit], "", false, "figure"), []);
  assert.deepEqual(filterPublicBooks([kit], "", true), []);
});
test("glass cases keep owner work logs private and use a sprue when the image is absent", async (t) => {
  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => vite.close());
  const visitor = await vite.ssrLoadModule("/src/client/public-media-display.tsx");
  const owner = await vite.ssrLoadModule("/src/client/media-display.tsx");
  const display = (component: typeof visitor.MediaDisplay, imageUrl?: string, book = kit) =>
    renderToStaticMarkup(createElement(component, { book, imageUrl }));
  const fallback = display(visitor.MediaDisplay);
  assert.match(fallback, /kit-plan/);
  assert.match(fallback, /kit-plinth/);
  assert.match(
    fallback,
    /晨星计划<\/span><span>海燕七号<\/span><span>纸舟社<\/span><span>MG 1\/100/,
  );
  assert.doesNotMatch(fallback, /制作进度|制作工艺|kit-work/);
  const photo = display(visitor.MediaDisplay, "blob:demo");
  assert.match(photo, /class="object-photo" src="blob:demo"/);
  assert.doesNotMatch(photo, /kit-plan/);
  assert.match(display(visitor.MediaDisplay, "https://example.invalid/photo"), /kit-plan/);
  const work = display(owner.MediaDisplay);
  for (const label of [kitStatuses[status], kitTechniques[technique]]) {
    assert.ok(work.includes(label));
    assert.ok(!fallback.includes(label));
  }
  assert.doesNotMatch(
    display(owner.MediaDisplay, undefined, { ...kit, metadata: {} }),
    /kit-work|undefined/,
  );
});
