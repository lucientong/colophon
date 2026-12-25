import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";

const album = {
  media_type: "vinyl",
  title: "落日之前的序曲",
  creator: "暮色合唱团",
  publisher_or_label: "Evening Light Records",
  region: "日本",
  edition_note: "限定发行纪念版",
  release_year: 2026,
};
const blocks = {
  kit_type: "lego",
  manufacturer: "LEGO",
  series: "建筑系列",
  set_number: "10316",
  piece_count: 6167,
};
const items = [
  { ...album, metadata: { format: "cd", packaging: "Jewel Case", has_obi: true } },
  { ...album, metadata: { rpm: "33", has_obi: true } },
  { media_type: "model_kit", title: "山间的旧书房", metadata: blocks },
  { ...album, metadata: { format: "cd", packaging: "纸套" } },
  {
    media_type: "model_kit",
    title: "灯塔",
    cover_id: "sample-cutout",
    metadata: {
      ...blocks,
      set_number: "00012",
      display_style: "case",
      build_status: "completed",
      techniques: ["painting"],
    },
  },
  { media_type: "model_kit", title: "海燕号", metadata: { grade: "MG", scale: "1/100" } },
].map((item, index) => ({
  id: `sample-${index}`,
  original_title: null,
  creator: null,
  publisher_or_label: null,
  release_year: null,
  region: null,
  language: null,
  edition_note: null,
  has_signed: false,
  cover_id: null,
  ...item,
}));

test("CD, vinyl, blocks and plastic models share the mobile library", async (t) => {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  page.setDefaultTimeout(6000);
  const origin = "https://study.invalid";
  await page.route("**/*", (route) => {
    const { origin: host, pathname } = new URL(route.request().url());
    if (host !== origin) return route.abort();
    if (pathname === "/api/public/index") return route.fulfill({ json: { items } });
    const item = items.find(({ id }) => pathname === `/api/public/items/${id}`);
    if (item) return route.fulfill({ json: { item: { ...item, signatures: [], images: [] } } });
    if (pathname === "/api/public/images/sample-cutout")
      return route.fulfill({ path: "src/client/lamp.webp" });
    if (pathname === "/") return route.fulfill({ path: "dist/index.html" });
    if (/^\/(seal\.svg|assets\/[\w.-]+)$/.test(pathname))
      return route.fulfill({ path: `dist${pathname}` });
    return route.abort();
  });
  await page.goto(origin);
  await page.getByRole("button", { name: "目录", exact: true }).click();
  const cards = page.locator(".catalog-window .shelf-slot button");
  const dialog = page.locator("dialog[open]");
  const close = () => dialog.getByRole("button", { name: "关闭详情" }).click();
  await cards.nth(5).waitFor();
  const width = (selector) =>
    page
      .locator(selector)
      .first()
      .evaluate((el) => el.getBoundingClientRect().width);
  assert.ok(
    (await width('.record-front[data-cd="jewel"]')) < (await width(".record-front:not([data-cd])")),
  );
  const titles = await cards
    .locator(":scope > strong")
    .evaluateAll((nodes) => nodes.slice(0, 2).map((node) => [node.clientHeight, node.clientWidth]));
  assert.equal(titles.length, 2);
  assert.deepEqual(titles[0], titles[1]);
  await cards.first().click();
  await dialog.locator('[data-cd="jewel"] .record-obi').waitFor();
  await dialog.getByRole("button", { name: "抽出唱片" }).click();
  const disc = dialog.locator('.record-disc[data-color="silver"]');
  await disc.waitFor();
  assert.equal(await disc.innerText(), "");
  for (const width of [390, 320, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    const bounds = await dialog.locator(".collector-stage").boundingBox();
    const jacket = await dialog.locator(".record-jacket").boundingBox();
    const rect = await disc.boundingBox();
    assert.ok(jacket.x >= bounds.x && jacket.x + jacket.width <= rect.x);
    assert.ok(rect.x + rect.width <= bounds.x + bounds.width);
    assert.ok(rect.y >= bounds.y && rect.y + rect.height <= bounds.y + bounds.height);
    assert.equal(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
    assert.doesNotMatch(
      await dialog
        .locator(".metadata-line")
        .allInnerTexts()
        .then((text) => text.join("\n")),
      /^\s*·/m,
    );
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await dialog.getByRole("button", { name: "收回唱片" }).click();
  await close();
  await cards.nth(1).click();
  await dialog.locator('.record-disc[data-color="black"]').waitFor();
  assert.match(await dialog.innerText(), /33 RPM/);
  await close();
  await cards.nth(2).click();
  await dialog.locator('[data-style="box"] .stud-plan').waitFor();
  assert.match(await dialog.locator(".kit-plinth").innerText(), /LEGO #10316/);
  assert.match(await dialog.innerText(), /6167 颗/);
  await close();
  await cards.nth(3).locator('[data-cd="paper"]').waitFor();
  await cards.nth(4).click();
  await dialog.locator('.kit-case[data-style="case"][data-cutout="true"]').waitFor();
  assert.doesNotMatch(await dialog.innerText(), /已完工|喷涂|completed|painting/);
  await close();
  await cards.nth(5).locator(".kit-plan").waitFor();
  const search = page.getByRole("searchbox");
  for (const [term, count] of [
    ["落日之前", 3],
    ["黑胶", 1],
    ["CD", 2],
    ["积木 #10316 6167", 1],
  ]) {
    await search.fill(term);
    await page.locator(`.catalog-window [aria-setsize="${count}"]`).first().waitFor();
    assert.equal(await cards.count(), count);
  }
});
