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

async function openLibrary(t, width, collection = items, { motion = "reduce", detail } = {}) {
  const page = await browser.newPage({
    viewport: { width, height: 844 },
    reducedMotion: motion,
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
        if (item && detail) return detail(route, item);
        if (item)
          return route.fulfill({
            json: { item: { ...item, signatures: [], images: [] } },
          });
      }
      if (
        pathname === "/api/public/images/sample-cutout" ||
        pathname === "/api/public/images/sample-leaf"
      )
        return route.fulfill({ path: "src/client/lamp.webp" });
      if (pathname === "/api/public/images/sample-cover")
        return route.fulfill({ path: "src/client/wood.webp" });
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
    await button("模型 / 积木").click();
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

  test(`Desk lamp and book with reduced motion at ${width}px`, async (t) => {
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
    await page.locator(".study-open").click();
    await page.locator(".edition-heading").waitFor();
    assert.equal(
      await page.locator(".edition-lid").evaluate((lid) => lid.getAnimations().length),
      0,
    );
    assert.deepEqual(errors, []);
  });
}

test("a slow book opens only once through retry, and opens again after closing", async (t) => {
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  let requests = 0;
  const { page, errors } = await openLibrary(t, 390, [items[0]], {
    motion: "no-preference",
    async detail(route, item) {
      if (++requests === 1) await first.promise;
      if (requests === 2) {
        await second.promise;
        return route.fulfill({ status: 503 });
      }
      const signatures = [{ signer_name: "墨舟", inscription: "给远行的人" }];
      return route.fulfill({ json: { item: { ...item, cover_id: "sample-cover", signatures } } });
    },
  });
  await page.evaluate(() => {
    window.openings = 0;
    document.addEventListener("animationstart", (event) => {
      if (event.animationName === "edition-open") window.openings++;
    });
  });
  const trigger = page.locator(".study-volume");
  const countOpenings = () =>
    page.locator(".edition-lid").evaluate(async (lid) => {
      await Promise.all(lid.getAnimations().map((animation) => animation.finished));
      return window.openings;
    });
  await trigger.click();
  await page.locator("dialog [role=status]").waitFor();
  assert.equal(await countOpenings(), 1);
  first.resolve();
  const signed = page.locator('.edition-paper[aria-label="亲签扉页"]');
  await signed.waitFor();
  assert.equal(await countOpenings(), 1);
  await page.locator(".album-tabs").getByRole("button", { name: "版本页" }).click();
  const edition = page.locator(".edition-heading");
  await edition.waitFor();
  await page.getByRole("button", { name: "查看封面" }).click();
  await page.locator(".public-book-photo").waitFor();
  await edition.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "返回书页" }).click();
  await edition.waitFor();
  await page.locator(".edition-close button:focus").waitFor();
  assert.equal(await countOpenings(), 1);
  await page.keyboard.press("Escape");
  await page.locator(".study-volume:focus").waitFor();
  await trigger.press("Enter");
  await page.locator("dialog [role=status]").waitFor();
  assert.equal(await countOpenings(), 2);
  second.resolve();
  await page.getByRole("button", { name: "重试" }).click();
  await signed.waitFor();
  assert.equal(await countOpenings(), 2);
  assert.equal(requests, 3);
  assert.deepEqual(errors, []);
});

const displaySamples = [
  ["book", "潮声与山色", {}],
  ["book", "夏日通信", {}],
  ["vinyl", "潮汐夜曲", { color: "透明钴蓝", has_obi: true, rpm: "33" }],
  ["game", "海底历险记 暮色灯塔", { platform: "Nintendo Switch" }],
  ["figure", "灯塔守望者", { ip: "海岸小镇", line: "典藏系列", manufacturer: "松间工坊" }],
  ["model_kit", "MG 灯塔号 Ver.3.0", { grade: "MG", scale: "1/100", series: "星河航行" }],
  ["gacha", "岛屿奇遇记 第 1 弹", { wave: "第一弹" }],
  ["other", "夏日入场券", {}],
].map(([media_type, title, metadata], i) => ({
  ...items[i],
  media_type,
  title,
  metadata,
  creator: null,
  has_signed: false,
  release_year: null,
}));

for (const width of [390, 1440]) {
  test(`theme, search and mixed gallery at ${width}px`, async (t) => {
    const { page, errors } = await openLibrary(t, width, displaySamples);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const search = page.getByRole("searchbox");
    await search.waitFor();
    assert.equal(await search.getAttribute("placeholder"), "名称、创作者、平台、角色");
    await button("模型 / 积木").click();
    assert.equal(await search.getAttribute("placeholder"), "名称、机体、套装编号");
    await button("全部").click();
    for (const [value, text] of [
      ["dark", "夜间"],
      ["light", "日间"],
      ["auto", "自动"],
    ]) {
      await page.getByLabel("主题", { exact: true }).selectOption(value);
      const label = page.locator(".theme span");
      assert.equal(await label.textContent(), text);
      assert.ok(
        await label.evaluate(
          (el) => el.offsetHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1,
        ),
      );
    }
    await page.getByLabel("主题", { exact: true }).selectOption("light");
    const wall = page.locator(".study-shelves");
    await wall.locator(".record-obi").waitFor();
    await wall.locator(".figure-plinth").waitFor();
    const cloth = await wall
      .locator("[data-cloth]")
      .evaluateAll((nodes) => nodes.map((n) => n.dataset.cloth));
    assert.equal(cloth.length, 2);
    assert.notEqual(cloth[0], cloth[1]);
    // Use rendered line boxes, including when word boundaries split the text into spans.
    for (const type of ["game", "gacha"]) {
      const title = wall.locator(`[data-medium="${type}"] .object-print strong`);
      const lines = await title.evaluate((node) => {
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        const rows = new Map();
        const range = document.createRange();
        for (let text = walker.nextNode(); text; text = walker.nextNode()) {
          for (let i = 0; i < text.length; i++) {
            if (!text.data[i].trim()) continue;
            range.setStart(text, i);
            range.setEnd(text, i + 1);
            // Perspective tilts each baseline slightly across the jacket.
            const { top, height } = range.getBoundingClientRect();
            const y = [...rows.keys()].find((prev) => Math.abs(prev - top) < height / 2) ?? top;
            rows.set(y, (rows.get(y) ?? "") + text.data[i]);
          }
        }
        return [...rows.values()];
      });
      assert.ok(lines.length && lines.every((line) => line.length > 1), JSON.stringify(lines));
    }
    for (const index of [3, 4, 7]) {
      await wall.locator(`[aria-posinset="${index}"] button`).click();
      const dialog = page.locator("dialog[open]");
      await dialog.locator(".media-display").waitFor();
      assert.equal(await dialog.locator(".study-lamp").count(), 0);
      if (index === 3) {
        await button("抽出唱片").click();
        await dialog.locator('.record-disc[data-color="cobalt"]').waitFor();
        await button("收回唱片").click();
      }
      if (index === 4) await dialog.locator('[data-platform="switch"] .case-band').waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
    }
    await button("目录").click();
    const grid = page.locator(".catalog-window");
    await grid.locator(".figure-plinth").waitFor();
    assert.match(await grid.innerText(), /海岸小镇|松间工坊|典藏系列/);
    const rows = await grid
      .locator(".shelf-slot button")
      .evaluateAll((buttons) =>
        buttons.map((b) => [
          b.getBoundingClientRect().top,
          b.querySelector(":scope > strong").getBoundingClientRect().top,
        ]),
      );
    for (const [i, [top, y]] of rows.entries()) {
      const prev = rows[i - 1];
      if (prev && Math.abs(prev[0] - top) < 1) assert.ok(Math.abs(prev[1] - y) < 2);
    }
    await checkLayout(page);
    assert.deepEqual(errors, []);
  });
}

test("authorized photos retain the medium shell and a full view of display objects", async (t) => {
  const collection = displaySamples.map((book) => ({ ...book, cover_id: "sample-cover" }));
  const { page, errors } = await openLibrary(t, 1440, collection);
  await page.getByRole("button", { name: "目录", exact: true }).click();
  for (const selector of [
    ".kit-case",
    ".media-shell[data-medium=figure]",
    ".media-shell[data-medium=gacha]",
    ".media-shell[data-medium=game]",
    ".media-shell[data-medium=vinyl]",
  ]) {
    const container = page.locator(`.catalog-window ${selector}`);
    await container.scrollIntoViewIfNeeded();
    const img = container.locator("img.object-photo");
    await img.waitFor();
    await img.evaluate((image) => image.decode());
    if (selector.includes("figure") || selector.includes("kit"))
      assert.equal(await img.evaluate((image) => getComputedStyle(image).objectFit), "contain");
  }
  assert.deepEqual(errors, []);
});

test("closing a pending public detail ignores a late response without reopening it", async (t) => {
  const pending = Promise.withResolvers();

  const { page, errors } = await openLibrary(t, 390, displaySamples, {
    async detail(route, item) {
      if (item.id === displaySamples[0].id) {
        await pending.promise;
      }
      return route.fulfill({ json: { item: { ...item, signatures: [] } } });
    },
  });
  const wall = page.locator(".study-shelves");
  await Promise.all([
    page.waitForRequest(`${origin}/api/public/items/${displaySamples[0].id}`),
    wall.locator('[aria-posinset="1"] button').click(),
  ]);

  await page.keyboard.press("Escape");
  await wall.locator('[aria-posinset="4"] button').click();
  await page.locator("dialog[open] .media-display").waitFor();
  pending.resolve();
  await page.keyboard.press("Escape");
  await page.locator("dialog[open]").waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
});

test("photo shells respect artwork proportions, transparency and explicit kit choices", async (t) => {
  const collection = [
    ...displaySamples.map((sample) => ({ ...sample, cover_id: "sample-cover" })),
    { ...displaySamples[4], id: "cutout", cover_id: "sample-cutout" },
    { ...displaySamples[5], id: "completed", cover_id: "sample-cutout" },
    {
      ...displaySamples[5],
      id: "forced-case",
      cover_id: "sample-cover",
      metadata: { display_style: "case" },
    },
    {
      ...displaySamples[5],
      id: "forced-box",
      cover_id: "sample-cutout",
      metadata: { display_style: "box" },
    },
  ];
  const { page, errors } = await openLibrary(t, 390, collection);
  const slot = (i) => page.locator(`.study-shelves [data-index="${i}"]`);
  const show = async (i, selector) => {
    await slot(i).scrollIntoViewIfNeeded();
    await slot(i).locator(selector).waitFor();
    assert.equal(await slot(i).locator(".study-object-label").innerText(), collection[i].title);
  };
  await show(3, '[data-platform="switch"] img');
  assert.equal(await slot(3).locator(".case-band").count(), 0);
  await show(4, ".figure-plate");
  assert.equal(await slot(4).locator(".figure-plinth").count(), 0);
  await show(5, '.kit-case[data-style="box"]');
  const ratio = await slot(5)
    .locator(".kit-glass img")
    .evaluate((img) =>
      Math.abs(img.offsetHeight - (img.offsetWidth * img.naturalHeight) / img.naturalWidth),
    );
  assert.ok(ratio < 2, `box face deviates from photo by ${ratio}px`);
  await slot(5).locator("button").click();
  const box = page.locator('dialog .kit-case[data-style="box"]');
  await box.waitFor();
  assert.ok(
    await box.evaluate((node) => {
      const stage = node.parentElement.getBoundingClientRect();
      const face = node.getBoundingClientRect();
      return (
        face.top >= stage.top &&
        face.bottom <= stage.bottom &&
        face.bottom > stage.top + stage.height * 0.6
      );
    }),
  );
  await page.getByRole("button", { name: "查看封面" }).click();
  const zoom = page.getByRole("img", { name: "高清照片" });
  await zoom.waitFor();
  assert.deepEqual(
    await zoom.evaluate((img) => [getComputedStyle(img).objectFit, getComputedStyle(img).filter]),
    ["contain", "none"],
  );
  await page.keyboard.press("Escape");
  await page.locator('dialog[open] .kit-case[data-style="box"]').waitFor();
  await page.keyboard.press("Escape");
  await page.locator("dialog[open]").waitFor({ state: "hidden" });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await show(8, ".object-photo + .figure-plinth");
  await show(9, '.kit-case[data-style="case"][data-cutout="true"]');
  await show(10, '.kit-case[data-style="case"][data-cutout="false"]');
  await show(11, '.kit-case[data-style="box"][data-cutout="true"]');
  assert.deepEqual(errors, []);
});

test("detail borrows a mounted thumbnail only until full photo access is withdrawn", async (t) => {
  const collection = displaySamples.map((book) => ({ ...book, cover_id: "sample-cover" }));
  const { page, errors } = await openLibrary(t, 390, collection);
  const slot = page.locator('.study-shelves [data-index="3"]');
  await slot.scrollIntoViewIfNeeded();
  const thumb = await slot.locator("img.object-photo").getAttribute("src");
  const full = `${origin}/api/public/images/sample-cover?size=full`;
  const pending = Promise.withResolvers();
  await page.route(full, (route) => pending.resolve(route));
  await slot.locator("button").click();
  const request = await pending.promise;
  assert.equal(await page.locator("dialog[open] img.object-photo").getAttribute("src"), thumb);
  await request.fulfill({ status: 404 });
  await page.getByText("这张照片已不再公开。").waitFor();
  assert.equal(await page.locator("dialog[open]").count(), 0);
  assert.deepEqual(errors, []);
});

test("CD and LP shells keep their relative size, art and cover action across mobile views", async (t) => {
  const records = Array.from({ length: 6 }, (_, i) => ({
    ...items[1],
    id: `record-${i}`,
    title: `${i < 2 ? "潮汐" : "林海"} ${i}`,
    cover_id: i < 2 ? "sample-cover" : null,
    metadata:
      i % 2
        ? { size: "12 inch", has_obi: true, color: "乳白" }
        : { format: "cd", packaging: "Jewel Case" },
  }));
  const pending = Promise.withResolvers();
  const { page, errors } = await openLibrary(t, 390, records, {
    detail: async (route, item) => {
      if (item.id === "record-1") await pending.promise;
      return route.fulfill({ json: { item: { ...item, signatures: [], images: [] } } });
    },
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const height = (locator) => locator.evaluate((node) => node.offsetHeight);
  function checkRatio(cd, lp) {
    assert.ok(cd / lp >= 0.65 && cd / lp <= 0.75, `CD ${cd}px vs LP ${lp}px`);
  }
  let original;
  for (const [mode, selector] of [
    ["书房", ".study-shelves"],
    ["目录", ".catalog-window"],
    ["书房", ".study-shelves"],
  ]) {
    await button(mode).click();
    const tiles = page.locator(selector);
    const cd = tiles.locator(".record-front[data-cd]").first();
    const vinyl = tiles.locator(".record-front:not([data-cd])").first();
    await vinyl.locator("img").waitFor();
    const art = cd.locator("img");
    assert.equal(await art.evaluate((node) => getComputedStyle(node).objectFit), "cover");
    const src = await art.getAttribute("src");
    original ??= src;
    assert.equal(src, original);
    assert.equal(await vinyl.locator(".record-obi").count(), 0);
    checkRatio(await height(cd), await height(vinyl));
  }
  const dialog = page.locator("dialog[open]");
  const jacket = dialog.locator(".record-jacket");
  const zoom = button("查看封面");
  await page.locator(".record-front").nth(1).click();
  await zoom.waitFor();
  assert.ok(await zoom.isDisabled());
  pending.resolve();
  await dialog.locator("button:enabled").filter({ hasText: "查看封面" }).waitFor();
  await dialog.locator('.record-disc[data-color="white"]').waitFor();
  assert.match(await dialog.innerText(), /有侧标/);
  assert.equal(await dialog.locator(".record-obi").count(), 0);
  const lp = await height(jacket);
  await button("抽出唱片").click();
  const lpOpen = await height(jacket);
  await button("关闭详情").click();
  await page.locator(".record-front").first().click();
  await dialog.locator(".record-front img").waitFor();
  checkRatio(await height(jacket), lp);
  await button("抽出唱片").click();
  checkRatio(await height(jacket), lpOpen);
  await button("关闭详情").click();
  const desk = await openLibrary(t, 390, records.slice(0, 2));
  const cdHeight = await height(
    desk.page.locator('.study-volume[data-side="0"] .record-front[data-cd="jewel"]'),
  );
  await desk.page.getByRole("button", { name: "下一件" }).click();
  checkRatio(
    cdHeight,
    await height(desk.page.locator('.study-volume[data-side="0"] .record-front:not([data-cd])')),
  );
  assert.deepEqual(desk.errors, []);
  assert.deepEqual(errors, []);
});

test("a granted spine on the wall opens the granted title page, keeping the cover distinct", async (t) => {
  const collection = items.filter((item) => item.media_type === "book").slice(0, 6);
  collection[0] = { ...collection[0], cover_id: "sample-cover", spine_id: "sample-cutout" };
  const { page, errors } = await openLibrary(t, 390, collection, {
    detail: (route, item) =>
      route.fulfill({
        json: {
          item: {
            ...item,
            signatures: [],
            images: [
              { id: "sample-cutout", image_type: "spine" },
              { id: "sample-leaf", image_type: "title_page" },
            ],
          },
        },
      }),
  });
  await page.locator(".study-spine img").click();
  await page.locator('[aria-label="放大扉页"] img').waitFor();
  await page.getByRole("button", { name: "查看封面" }).click();
  await page.locator(".public-book-photo").waitFor();
  assert.deepEqual(errors, []);
});
