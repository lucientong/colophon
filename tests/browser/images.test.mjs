import assert from "node:assert/strict";
import { test } from "node:test";
import { app } from "../../src/server/app.ts";
import { owner } from "./owner.mjs";

test("public image manager adds a private cover, preserves alpha, then requires a separate grant", async (t) => {
  const { origin, env, db, page, errors, writes, objects, button, click } = await owner(t);
  await page.goto(`${origin}/admin`);
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 600;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#345064";
    ctx.fillRect(300, 150, 600, 300);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await page.locator(".book-entry").filter({ hasText: "灯塔守望者" }).click();
  await click("管理图片");
  await page.getByText("尚未添加图片").waitFor();
  const type = page.getByLabel("图片类型");
  assert.equal(await type.inputValue(), "cover");
  const picker = page.locator(".image-manager input[type=file]");
  assert.equal(await picker.evaluate((input) => input.multiple), false);
  await picker.setInputFiles({
    name: "private.png",
    mimeType: "image/png",
    buffer: Buffer.from(png, "base64"),
  });
  await page.getByText("已保存 1 张私密图片").waitFor();
  assert.equal(await type.inputValue(), "detail");
  assert.equal(await type.locator('option[value="cover"]').evaluate((el) => el.disabled), true);
  assert.equal(await picker.count(), 1);
  assert.equal(await button("删除").count(), 0);
  assert.equal(
    await page
      .locator(".image-manager .editor-content")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
    true,
  );
  const cover = db
    .prepare(
      "SELECT id,r2_key,thumb_r2_key,is_public FROM item_images WHERE item_id='front' AND image_type='cover'",
    )
    .get();
  assert.equal(cover.is_public, 0);
  assert.equal(objects.size, 2);
  const image = (size) =>
    app.request(`${origin}/api/public/images/${cover.id}?size=${size}`, {}, env);
  for (const [size, key, width] of [
    ["thumb", cover.thumb_r2_key, 360],
    ["full", cover.r2_key, 1000],
  ]) {
    assert.equal((await image(size)).status, 404);
    // Decode the exact bytes that passed the Worker validator into the private bucket.
    const actual = await page.evaluate(
      async (bytes) => {
        const bitmap = await createImageBitmap(
          new Blob([Uint8Array.from(bytes)], { type: "image/webp" }),
        );
        const canvas = document.createElement("canvas");
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        const alpha = (x, y) => ctx.getImageData(x, y, 1, 1).data[3];
        return [canvas.width, alpha(0, 0), alpha(canvas.width / 2, canvas.height / 2)];
      },
      Array.from(new Uint8Array(objects.get(key))),
    );
    assert.deepEqual(actual, [width, 0, 255]);
  }
  await click("管理公开内容");
  const publish = page.getByRole("checkbox", { name: "公开封面 1" });
  await publish.waitFor();
  assert.equal(await publish.isChecked(), false);
  await publish.check();
  await click("预览公开内容");
  assert.equal((await image("thumb")).status, 404);
  await click("确认更新授权");
  await page.locator("dialog.book-editor").waitFor({ state: "hidden" });
  assert.equal((await image("full")).status, 200);
  assert.deepEqual(writes, ["/api/admin/items/front/images"]);
  assert.deepEqual(errors, []);
});
