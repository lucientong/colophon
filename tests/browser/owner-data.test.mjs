import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { owner } from "./owner.mjs";

test("purchase inputs, private owner export and picture download on narrow screens", async (t) => {
  const { page, db, origin, click, button, field, errors, objects } = await owner(t);
  await page.goto(`${origin}/admin`);
  await click("添加收藏");
  await page.locator("[name=title]").fill("远山的灯");
  const section = page.getByText("购买记录 · 仅自己可见", { exact: true });
  await section.click();
  await field("购入币种").selectOption("JPY");
  await field("购入价").fill("30.01");
  await click("保存收藏");
  await page.getByText(/非负整数/).waitFor();
  await field("购入币种").selectOption("HKD");
  await field("运费").fill("0");
  await field("购入日期").fill("2025-02-10");
  await field("购入地点").fill("旧港口");
  await field("购入渠道").fill("灯塔书店");
  await click("保存收藏");
  const entry = page.locator(".book-entry").filter({ hasText: "远山的灯" });
  await entry.click();
  await section.click();
  await field("购入价").waitFor();
  assert.equal(await field("购入价").inputValue(), "30.01");
  assert.equal(await field("购入币种").inputValue(), "HKD");
  assert.equal(await field("运费").inputValue(), "0.00");
  assert.equal(await field("购入渠道").inputValue(), "灯塔书店");
  await page.locator(".purchase-fields").evaluate((el) => el.scrollIntoView({ block: "end" }));
  await page.setViewportSize({ width: 320, height: 568 });
  assert.ok(
    await page.locator(".editor-content").evaluate((el) => el.scrollWidth <= el.clientWidth),
  );
  await click("复制添加");
  await page.getByRole("heading", { name: "编辑藏品" }).waitFor({ state: "hidden" });
  await section.click();
  assert.equal(await field("购入价").inputValue(), "");
  await click("关闭");
  db.exec(
    `INSERT INTO item_images (id,item_id,image_type,r2_key,thumb_r2_key) VALUES ('img','back','cover','secret-full','secret-thumb')`,
  );
  const bytes = readFileSync("src/client/lamp.webp");
  objects.set("secret-full", bytes);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
    await button("导出").waitFor();
    assert.ok(await page.locator(".batch-bar").evaluate((el) => el.scrollWidth <= el.clientWidth));
  }
  await click("导出");
  await click("生成导出文件");
  await button("完整记录 JSON").waitFor();
  await page.getByText("下载图片 · WebP").click();
  await page.getByText(/下载 colophon-00001/).waitFor();
  await page.setViewportSize({ width: 320, height: 568 });
  assert.ok(
    await page
      .locator(".owner-export .editor-content")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  );
  async function readDownload(action) {
    const [download] = await Promise.all([page.waitForEvent("download"), action()]);
    const content = readFileSync(await download.path());
    await download.delete();
    return content;
  }
  const json = await readDownload(() => click("完整记录 JSON"));
  assert.doesNotMatch(json.toString(), /secret-full|secret-thumb|r2_key|api\/admin/);
  assert.equal(
    JSON.parse(json).items.find((i) => i.title === "远山的灯").purchase.price_minor,
    3001,
  );
  assert.equal(JSON.parse(json).items.length, 4);
  assert.match((await readDownload(() => click("收藏表 CSV"))).toString(), /"HKD","30.01","0.00"/);
  assert.match((await readDownload(() => click("图片清单 CSV"))).toString(), /colophon-00001.webp/);
  assert.deepEqual(await readDownload(() => page.getByText(/下载 colophon-00001/).click()), bytes);
  await click("关闭");
  assert.deepEqual(errors, []);
});
