import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";

test("mobile variant album checks pasted names and preserves duplicate quantities", async (t) => {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 740 } });
  page.setDefaultTimeout(5000);
  const origin = "https://study.invalid";
  const writes = [];
  const unexpected = [];
  await page.route("**/*", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (url.origin === origin) {
      if (path === "/admin") return route.fulfill({ path: "dist/index.html" });
      if (/^\/(seal\.svg|assets\/[\w.-]+)$/.test(path))
        return route.fulfill({ path: `dist${path}` });
      if (path === "/api/admin/session")
        return route.fulfill({
          json: { csrfToken: "sample", expiresAt: Math.floor(Date.now() / 1000) + 900 },
        });
      if (path === "/api/admin/index") return route.fulfill({ json: { items: [] } });
      if (path === "/api/admin/items" && req.method() === "POST") {
        const input = req.postDataJSON();
        writes.push(input);
        return route.fulfill({ json: { item: { ...input, id: "sample" } } });
      }
    }
    unexpected.push(req.url());
    return route.abort();
  });
  await page.goto(`${origin}/admin`);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("登记藏品").click();
  await page.locator("dialog select").first().selectOption("gacha");
  await page.locator("[name=title]").fill("季风来信");
  await page.getByText("批量添加款式").click();
  const paste = page.getByLabel(/每行一款/);
  await paste.fill("晚风\n 晚风");
  await button("加入图鉴").click();
  await page.getByText(/已存在/).waitFor();
  assert.equal(await page.locator(".variant-card").count(), 0);
  await button("保存藏品").click();
  assert.deepEqual(writes, []);
  await paste.fill(Array.from({ length: 201 }, (_, i) => String(i)).join("\n"));
  await button("加入图鉴").click();
  await page.getByText(/最多 200/).waitFor();
  assert.equal(await page.locator(".variant-card").count(), 0);
  await paste.fill("晚风\n月光\n＊ 流星");
  await button("加入图鉴").click();
  await page.getByLabel("已收 晚风").check();
  await button("增加 晚风").click();
  await button("增加 流星").click();
  await page.getByText("常规 1/2 · 隐藏 1/1 · 合计 3 件").waitFor();
  await button("减少 流星").click();
  assert.equal(await button("减少 流星").isDisabled(), true);
  await button("编辑款式").click();
  await button("＋ 添加款式").click();
  await page.getByLabel("款式 4", { exact: true }).fill("   ");
  assert.equal(await button("返回图鉴").isDisabled(), true);
  await page.getByLabel("款式 4", { exact: true }).fill("潮水");
  await button("移除 潮水").click();
  await page.getByLabel("款式 2", { exact: true }).fill("秋月");
  await page.getByLabel("秋月 数量").fill("2");
  await button("返回图鉴").click();
  await page.getByText("常规 2/2 · 隐藏 0/1 · 合计 4 件").waitFor();
  assert.equal(
    await page.locator(".editor-content").evaluate((node) => node.scrollWidth <= node.clientWidth),
    true,
  );
  assert.deepEqual(writes, []);
  await button("保存藏品").click();
  await page.locator("dialog.book-editor").waitFor({ state: "hidden" });
  assert.equal(writes.length, 1);
  const variants = writes[0].metadata.variants;
  assert.equal(new Set(variants.map((row) => row.id)).size, 3);
  assert.deepEqual(
    variants.map(({ name, secret, qty }) => [name, secret, qty]),
    [
      ["晚风", false, 2],
      ["秋月", false, 2],
      ["流星", true, 0],
    ],
  );
  assert.deepEqual(unexpected, []);
});
