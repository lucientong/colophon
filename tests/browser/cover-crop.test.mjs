import assert from "node:assert/strict";
import { test } from "node:test";
import { owner } from "./owner.mjs";

test("same-edition links are read-only and local corrections require approval", async (t) => {
  const { origin, page, db, click, button, errors, writes } = await owner(t);
  db.exec(
    "UPDATE items SET identifier_value='0-306-40615-2',identifier_norm='9780306406157',identifier_type='ISBN10' WHERE id='back'",
  );
  const code = "9780306406157";
  const requests = [];
  let tiny = true;
  await page.route("**/api/admin/scan/cover", (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({
      json: { status: "reference", code, id: tiny ? "123" : "124", title: "潮汐手记" },
    });
  });
  const photo = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 600;
    c.height = 900;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#305a53";
    ctx.fillRect(0, 0, 600, 900);
    return c.toDataURL().split(",")[1];
  });
  await page.route(
    /^https:\/\/covers\.openlibrary\.org\/b\/id\/12[34]-M\.jpg\?default=false$/,
    (route) =>
      tiny
        ? route.fulfill({
            body: Buffer.from("R0lGODlhAQABAAAAACwAAAAAAQABAAA=", "base64"),
            contentType: "image/gif",
          })
        : route.fulfill({ body: Buffer.from(photo, "base64"), contentType: "image/png" }),
  );
  await page.goto(`${origin}/admin`);
  await page.locator(".book-entry").filter({ hasText: "潮汐手记" }).click();
  await click("管理图片");
  await page.locator(".cover-lookup summary").click();
  assert.deepEqual(requests, []);
  const link = await page.getByRole("link", { name: /按书名和作者查图/ }).getAttribute("href");
  assert.equal(new URL(link).searchParams.get("q"), "潮汐手记 封面");
  assert.equal(
    await page.getByRole("link", { name: /Google Books 核对/ }).getAttribute("href"),
    `https://books.google.com/books?vid=ISBN${code}&printsec=frontcover`,
  );
  await click("查同版书封");
  await page.getByText(/原站缩图太小|原站缩图不可用/).waitFor();
  assert.deepEqual(requests, [{ code, medium: "book", reference: "openlibrary" }]);
  tiny = false;
  await click("查同版书封");
  await page.getByText(/此图不保存/).waitFor();
  assert.equal(await button("确认并保存私密封面").count(), 0);
  await page.locator(".cover-lookup input[type=file]").setInputFiles({
    name: "private.png",
    mimeType: "image/png",
    buffer: Buffer.from(photo, "base64"),
  });
  const adjust = button("调整左上角");
  await adjust.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await adjust.boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width / 2 + 30, y + height / 2 + 30, { steps: 5 });
  await page.mouse.up();
  assert.doesNotMatch(await adjust.getAttribute("style"), /left: 0%/);
  await click("预览校正结果");
  await click("旋转 90°");
  const canvas = page.locator(".crop-stage canvas");
  assert.equal(await canvas.getAttribute("width"), "900");
  assert.deepEqual(writes, []);
  await click("确认并保存私密封面");
  await page.getByText("已保存 1 张图片").waitFor();
  const saved = db.prepare("SELECT is_public,caption FROM item_images WHERE item_id='back'").get();
  assert.equal(saved.is_public, 0);
  assert.equal(saved.caption, "封面来源 · 本地选图");
  assert.deepEqual(errors, []);
});
