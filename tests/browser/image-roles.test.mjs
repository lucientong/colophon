import assert from "node:assert/strict";
import { test } from "node:test";
import { owner } from "./owner.mjs";

test("book photos can be assigned without uploading again and appear in the study", async (t) => {
  const { page, origin, click, errors, writes, objects, db } = await owner(t);
  await page.goto(`${origin}/admin`);
  const photos = await page.evaluate(() =>
    ["cover", "spine", "leaf"].map((kind) => {
      const paper = kind === "leaf";
      const canvas = document.createElement("canvas");
      const w = kind === "spine" ? 250 : 800;
      canvas.width = w;
      canvas.height = 1200;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = paper ? "#f6ecd6" : "#19423f";
      ctx.fillRect(0, 0, w, 1200);
      ctx.strokeStyle = ctx.fillStyle = paper ? "#19423f" : "#f6d89a";
      ctx.textAlign = "center";
      ctx.font = "80px serif";
      if (kind === "spine") {
        for (const [i, char] of [..."潮汐手记"].entries()) ctx.fillText(char, w / 2, 250 + i * 110);
        ctx.fillRect(0, 1030, w, 8);
      } else {
        ctx.fillText("潮 汐 手 记", w / 2, paper ? 470 : 248);
        ctx.font = "32px serif";
        ctx.fillText("T I D E   N O T E S", w / 2, paper ? 550 : 325);
        ctx.fillText("潮 汐 文 库", w / 2, 1080);
        if (!paper) {
          ctx.beginPath();
          ctx.arc(400, 610, 132, 0, 2 * Math.PI);
          ctx.fill();
          for (let i = 0; i < 28; i++) {
            ctx.strokeStyle = i % 2 ? "#8fa" : "#19423f";
            ctx.lineWidth = 5;
            ctx.beginPath();
            ctx.moveTo(0, 615 + i * 10);
            ctx.bezierCurveTo(240, 550 + i * 10, 570, 735 + i * 10, 800, 615 + i * 10);
            ctx.stroke();
          }
        }
      }
      return canvas.toDataURL("image/png").split(",")[1];
    }),
  );
  await page.locator(".book-entry").filter({ hasText: "潮汐手记" }).click();
  await click("管理图片");
  await page.getByText("尚未添加图片").waitFor();
  const picker = page.locator(".image-manager fieldset input[type=file]");
  const file = (i) => ({
    name: `page-${i}.png`,
    mimeType: "image/png",
    buffer: Buffer.from(photos[i], "base64"),
  });
  await click("实拍");
  await picker.setInputFiles([file(0), file(1)]);
  await page.getByText("已保存 2 张图片").waitFor();
  const before = [...objects.keys()];
  const role = (n) => page.getByLabel(`第 ${n} 张图片用途`);
  await role(1).selectOption("cover");
  await page.getByText("已改为封面").waitFor();
  await role(2).selectOption("spine");
  await page.getByText("已改为书脊").waitFor();
  assert.deepEqual([...objects.keys()], before);
  assert.equal(await role(2).locator("option[value=cover]").isDisabled(), true);
  assert.equal(await page.locator(".photo-roles [aria-pressed=true]").innerText(), "扉页");
  await picker.setInputFiles(file(2));
  await page.getByText("已保存 1 张图片").waitFor();
  await page.locator(".photo-grid img").nth(2).waitFor();
  assert.equal(await role(3).inputValue(), "title_page");
  assert.equal(writes.length, 3);
  if (process.env.ROLE_SCREENSHOT) await page.screenshot({ path: process.env.ROLE_SCREENSHOT });
  await page.setViewportSize({ width: 320, height: 568 });
  assert.ok(
    await page
      .locator(".image-manager .editor-content")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await click("返回编辑");
  await click("关闭");
  await click("书房");
  await page.locator(".owner-spine img").waitFor();
  await page.locator(".owner-spine").click();
  await click("翻开扉页");
  await page.locator('.leaf-mount img[alt="扉页"]').waitFor();
  await click("放大扉页");
  await page.locator('.image-viewer img[alt="扉页"]').waitFor();
  await click("关闭");
  await page.locator(".leaf-tabs").getByText("版本页").click();
  await page.locator(".edition-imprint").waitFor();
  assert.equal(db.prepare("SELECT count(*) n FROM item_images WHERE is_public=1").get().n, 0);
  assert.deepEqual(errors, []);
});
