import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";

async function open(t, width = 320) {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 740 } });
  page.setDefaultTimeout(5000);
  const origin = "https://study.invalid";
  const writes = [];
  const items = [];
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
      if (path === "/api/admin/index") return route.fulfill({ json: { items } });
      if (path === "/api/admin/items" && req.method() === "POST") {
        const input = req.postDataJSON();
        writes.push(input);
        const item = {
          id: "sample",
          status: "owned",
          visibility: "private",
          revision: 1,
          signer_names: [],
          signer_editable: true,
          signer_name: null,
          title: "季风来信",
          creator: null,
          original_title: null,
          publisher_or_label: null,
          region: null,
          language: null,
          edition_note: null,
          release_year: null,
          shelf_location: null,
          notes: null,
          identifier_value: null,
          ...input,
          identifier_norm: input.identifier_value ?? null,
        };
        items.push(item);
        return route.fulfill({ json: { item } });
      }
      if (path === "/api/admin/items/sample" && req.method() === "PATCH") {
        const input = req.postDataJSON();
        writes.push(input);
        const item = items[0];
        item.metadata = { ...item.metadata, ...input.metadata };
        item.revision++;
        return route.fulfill({ json: { item } });
      }
    }
    unexpected.push(req.url());
    return route.abort();
  });
  await page.goto(`${origin}/admin`);
  const button = (name) => page.getByRole("button", { name, exact: true });
  t.after(() => assert.deepEqual(unexpected, []));
  return { button, page, writes };
}

test("mobile variant album checks pasted names and preserves duplicate quantities", async (t) => {
  const { button, page, writes } = await open(t);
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
});

test("scan a partial series, increment one variant and complete its checklist", async (t) => {
  const { button, page, writes } = await open(t, 390);
  await button("登记藏品").click();
  await page.locator("dialog select").first().selectOption("gacha");
  await page.locator("[name=title]").fill("风声");
  await page.locator("[name=identifier_value]").fill("4006381333931");
  await page.locator("[name=manufacturer]").fill("纸船");
  await page.locator("[name=line]").fill("旅途");
  await button("只记手中这一款").click();
  await page.getByLabel("款式 1", { exact: true }).fill("千帆");
  await page.getByLabel("千帆 私人短备注").fill("卧室");
  await button("返回图鉴").click();
  await page.getByText("已收 1 款（1 件）").waitFor();
  await button("保存藏品").click();
  await page.locator("dialog.book-editor").waitFor({ state: "hidden" });
  const initial = writes[0].metadata;
  assert.equal(initial.partial_album, true);
  assert.equal(initial.manufacturer, "纸船");
  assert.equal(initial.line, "旅途");
  await button("扫码").click();
  const input = page.getByLabel("扫描或输入条码");
  await input.fill("4006381333931");
  await input.press("Enter");
  await button("更新已收款式").click();
  await page.getByRole("heading", { name: "快速选款" }).waitFor();
  assert.equal(await button("保存修改").isDisabled(), true);
  await button("增加 千帆").click();
  await page.getByText("已收 1 款（2 件）").waitFor();
  await page.getByText("批量添加款式").click();
  await page.getByLabel(/每行一款/).fill("* 日出");
  await button("加入图鉴").click();
  await page.getByText("完善整套图鉴").click();
  await button("已列出全部款式").click();
  await page.getByText("常规 1/1 · 隐藏 0/1 · 合计 2 件").waitFor();
  assert.equal(
    await page
      .locator(".book-editor .editor-content")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
    true,
  );
  assert.equal(writes.length, 1);
  await button("保存修改").click();
  await page.getByText("待核对 · 0").waitFor();
  const patch = writes[1];
  assert.equal(patch.revision, 1);
  assert.equal(patch.metadata.partial_album, false);
  assert.deepEqual(patch.metadata.variants[0], { ...initial.variants[0], qty: 2, note: "卧室" });
  assert.equal(patch.metadata.variants[1].qty, 0);
  assert.equal(patch.metadata.variants[1].secret, true);
  assert.equal(patch.metadata.manufacturer, undefined);
});
