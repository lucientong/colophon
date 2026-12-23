import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";

const origin = "https://study.invalid";
const media = ["book", "vinyl", "game", "model_kit", "figure", "gacha", "other"];
const items = Array.from({ length: 5000 }, (_, i) => ({
  id: `sample-${i}`,
  title: `远山来信 ${String(i + 1).padStart(4, "0")}`,
  media_type: media[i % media.length],
  creator: "江川",
  release_year: 2024,
  has_signed: i % 17 === 0,
  metadata: {},
  cover_id: null,
  publisher_or_label: null,
  original_title: null,
  region: null,
  language: null,
  edition_note: null,
}));

let browser;
before(async () => {
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
});
after(async () => browser?.close());

async function openLibrary(t, width, collection = items) {
  const page = await browser.newPage({
    viewport: { width, height: 844 },
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  t.after(() => page.close());
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.context().route("**/*", (route) => {
    const { origin: host, pathname } = new URL(route.request().url());
    if (host === origin && route.request().method() === "GET") {
      if (pathname === "/api/public/index") return route.fulfill({ json: { items: collection } });
      if (pathname.startsWith("/api/public/items/")) {
        const item = collection.find(({ id }) => pathname === `/api/public/items/${id}`);
        if (item)
          return route.fulfill({
            json: { item: { ...item, signatures: [], images: [] } },
          });
      }
      if (pathname === "/") return route.fulfill({ path: "dist/index.html" });
      if (/^\/(seal\.svg|assets\/[\w.-]+)$/.test(pathname))
        return route.fulfill({ path: `dist${pathname}` });
    }
    errors.push(`Unexpected request: ${pathname}`);
    return route.abort();
  });
  await page.goto(origin);
  return { page, errors };
}

async function checkLayout(page) {
  const boxes = await page.locator(".shelf-slot button").evaluateAll((buttons) =>
    buttons.map((button) => {
      const { left, right, top, bottom } = button.getBoundingClientRect();
      return { left, right, top, bottom };
    }),
  );
  assert.ok(boxes.length > 1 && boxes.length < 150, `${boxes.length} mounted buttons`);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  let pairs = 0;
  for (let i = 1; i < boxes.length; i++) {
    const prev = boxes[i - 1];
    const next = boxes[i];
    if (prev.bottom <= next.top) continue;
    pairs++;
    assert.ok(
      prev.right <= next.left,
      `Buttons ${i} and ${i + 1} overlap by ${prev.right - next.left}px`,
    );
  }
  assert.ok(pairs > 0, "Expected adjacent buttons in the same row");
}

for (const width of [320, 390, 1440]) {
  test(`5,000 mixed items at ${width}px`, async (t) => {
    const { page, errors } = await openLibrary(t, width);
    const button = (name) => page.getByRole("button", { name, exact: true });
    for (const view of [".study-shelves", ".catalog-window"]) {
      if (view === ".catalog-window") await button("目录").click();
      const grid = page.locator(view);
      // Switching views scrolls the selected item into view on the next frame.
      await grid.locator('button[aria-current="true"]').waitFor();
      await page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => {
              window.scrollTo(0, 0);
              done();
            }),
          ),
      );
      await grid.locator('[aria-setsize="5000"][aria-posinset="1"]').waitFor();
      await checkLayout(page);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const last = grid.locator('[aria-posinset="5000"] button');
      await last.waitFor();
      await checkLayout(page);
      const focused = (position) =>
        grid.locator(`[aria-posinset="${position}"] button:focus`).waitFor();
      async function closeAndCheck(position, scroll) {
        await page.locator("dialog[open]").waitFor();
        await page.keyboard.press("Escape");
        await focused(position);
        const restored = await page.evaluate(() => window.scrollY);
        assert.ok(Math.abs(restored - scroll) < 2, `Scroll changed from ${scroll} to ${restored}`);
      }
      const bottom = await page.evaluate(() => window.scrollY);
      await last.click();
      await closeAndCheck(5000, bottom);
      await page.keyboard.press("Shift+Tab");
      await focused(4999);
      const previous = await page.evaluate(() => window.scrollY);
      await page.keyboard.press("Enter");
      await closeAndCheck(4999, previous);
      await page.keyboard.press("Home");
      await focused(1);
    }
    await button("书房").click();
    await page
      .locator('.study-shelves [aria-posinset="4999"] button[aria-current="true"]')
      .waitFor();
    await button("拼装模型").click();
    await page.locator('[aria-setsize="714"]').first().waitFor();
    await button("全部").click();
    await page.locator('[aria-setsize="5000"]').first().waitFor();
    await button("仅亲签").click();
    await page.locator('[aria-setsize="295"]').first().waitFor();
    await button("仅亲签").click();
    await page.getByRole("searchbox").fill("0002");
    await page.locator('.study-shelves [aria-setsize="1"]').waitFor();
    assert.deepEqual(errors, []);
  });

  test(`Desk lamp with reduced motion at ${width}px`, async (t) => {
    const { page, errors } = await openLibrary(
      t,
      width,
      items.filter((item) => item.media_type === "book").slice(0, 3),
    );
    await page.locator('.study-scene[data-lit="true"]').waitFor();
    const lamp = page.locator(".study-lamp");
    await lamp.click();
    await page.locator('.study-scene[data-lit="false"]').waitFor();
    assert.equal(
      await page
        .locator(".study-scene")
        .evaluate((scene) => scene.getAnimations({ subtree: true }).length),
      0,
    );
    assert.equal(await page.locator(".study-scene[data-depth]").count(), 0);
    await lamp.press("Space");
    await page.locator('.study-scene[data-lit="true"]').waitFor();
    assert.deepEqual(errors, []);
  });
}
