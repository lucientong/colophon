import assert from "node:assert/strict";
import { test } from "node:test";
import { app } from "../../src/server/app.ts";
import { owner } from "./owner.mjs";

async function mockSource(page) {
  const sample = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 680;
    canvas.height = 980;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#19423f";
    ctx.fillRect(0, 0, 680, 980);
    ctx.fillStyle = "#ffdda7";
    ctx.beginPath();
    ctx.arc(340, 430, 138, 0, 2 * Math.PI);
    ctx.fill();
    ctx.font = "86px Georgia";
    ctx.fillText("T I D E", 180, 160);
    ctx.font = "26px Georgia";
    ctx.fillText("NOTES  ·  II", 262, 868);
    ctx.lineWidth = 3;
    for (let i = 0; i < 46; i++) {
      ctx.strokeStyle = i % 2 ? "#72aaa4" : "#28514e";
      ctx.beginPath();
      ctx.moveTo(0, 450 + 7 * i);
      ctx.bezierCurveTo(160, 360 + 7 * i, 440, 620 + 7 * i, 680, 463 + 7 * i);
      ctx.stroke();
    }
    return canvas.toDataURL("image/jpeg").split(",")[1];
  });
  const requests = [];
  await page.route("**/api/admin/scan/cover", (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({
      status: 200,
      headers: { "Content-Type": "image/jpeg", "X-Cover-Page": "1234", "X-Cover-License": "CC0" },
      body: Buffer.from(sample, "base64"),
    });
  });
  return requests;
}

test("owner cover suggestions", async (suite) => {
  const view = await owner(suite);
  await suite.test(
    "cover suggestions match equivalent ISBNs and never inherit sharing permissions",
    async () => {
      const { origin, page, db, env, click, button, errors, writes } = view;
      db.exec(`UPDATE items SET identifier_value='0-306-40615-2',identifier_norm='9780306406157',identifier_type='ISBN10' WHERE id='back';
  INSERT INTO items(id,media_type,title,identifier_value,identifier_norm,identifier_type,visibility) VALUES ('copy','book','潮汐手记复本','9780306406157','9780306406157','ISBN13','public')`);
      const requests = await mockSource(page);
      await page.goto(`${origin}/admin`);
      const choose = async (name) => {
        await page.locator(".book-entry").filter({ hasText: name }).click();
        await click("管理图片");
        await page.locator(".cover-lookup summary").click();
      };
      await choose(/#back/);
      assert.equal(requests.length, 0);
      await click("联网查找开放封面");
      const save = button("确认并保存私密封面");
      await save.waitFor();
      assert.deepEqual(requests, [{ code: "9780306406157", medium: "book" }]);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM item_images").get().n, 0);
      assert.equal(
        await page.getByRole("link", { name: /Wikimedia Commons/ }).getAttribute("href"),
        "https://commons.wikimedia.org/?curid=1234",
      );
      await page.getByLabel("说明（选填）").fill("只在第一本显示");
      await save.scrollIntoViewIfNeeded();
      await save.click();
      await page.getByText("已保存 1 张图片").waitFor();
      const source = db.prepare("SELECT * FROM item_images WHERE item_id='back'").get();
      assert.equal(source.is_public, 0);
      assert.match(source.caption, /CC0 · 1234/);
      await click("返回编辑");
      await click("关闭");
      await choose(/#copy/);
      await page.getByRole("button", { name: /查看《潮汐手记》/ }).click();
      await save.click();
      await page.getByText("已保存 1 张私密图片").waitFor();
      const copy = db.prepare("SELECT * FROM item_images WHERE item_id='copy'").get();
      assert.equal(copy.is_public, 0);
      assert.notEqual(copy.r2_key, source.r2_key);
      assert.match(source.caption, /只在第一本显示/);
      assert.equal(copy.caption, "封面来源 · Wikimedia Commons · CC0 · 1234");
      assert.equal(
        (await app.request(`/api/public/images/${copy.id}?size=full`, {}, env)).status,
        404,
      );
      assert.equal(requests.length, 1);
      assert.deepEqual(writes, ["/api/admin/items/back/images", "/api/admin/items/copy/images"]);
      assert.deepEqual(errors, []);
    },
  );

  await suite.test(
    "scan review only uploads the approved cover after saving, dropping it on an edition change",
    async () => {
      const { origin, page, db, click, field, errors } = view;
      const requests = await mockSource(page);
      await page.goto(`${origin}/admin`);
      await click("扫码");
      await page.locator(".scan-mode select").selectOption("");
      const input = field("扫描或输入条码");
      await input.fill("9780804429573");
      await input.press("Enter");
      await click("核对后添加");
      const pick = async () => {
        await page.locator(".cover-lookup summary").click();
        await click("联网查找开放封面");
        await click("确认选为私密封面");
      };
      assert.deepEqual(requests, []);
      await pick();
      await page.locator("dialog select").first().selectOption("vinyl");
      assert.equal(await page.getByText(/保存收藏时同时保存私密封面/).count(), 0);
      await page.locator("dialog select").first().selectOption("book");
      await pick();
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM item_images").get().n, 2);
      await page.locator("[name=title]").fill("潮汐拾遗");
      await click("保存收藏");
      await page
        .getByText(/已保存收藏和私密封面/)
        .first()
        .waitFor();
      const row = db
        .prepare(
          "SELECT caption, is_public FROM item_images WHERE item_id = (SELECT id FROM items WHERE title='潮汐拾遗')",
        )
        .get();
      assert.equal(row.is_public, 0);
      assert.match(row.caption, /CC0 · 1234/);
      assert.equal(requests.length, 2);
      assert.deepEqual(errors, []);
    },
  );
});
