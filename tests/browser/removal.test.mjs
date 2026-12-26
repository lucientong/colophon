import assert from "node:assert/strict";
import { test } from "node:test";
import { owner } from "./owner.mjs";

test("private image and signature conflicts guide deletion before and after a stale list", async (t) => {
  const { page, db, origin, click, button, errors } = await owner(t);
  await t.test(
    "server guards guide stale-list deletions and block advanced signatures",
    async () => {
      await page.goto(`${origin}/admin`);
      const back = page.locator(".book-entry").filter({ hasText: "潮汐手记" });
      const other = page.locator(".book-entry").filter({ hasText: "雨中的港湾" });
      await back.click();
      db.exec(`INSERT INTO item_images(id,item_id,image_type,r2_key,thumb_r2_key) VALUES ('photo','back','detail','full','thumb');
  INSERT INTO signatures(id,item_id,signer_name) VALUES ('archive','other','纸舟')`);
      await click("删除");
      await button("前往管理图片").waitFor();
      assert.ok(await button("删除").isDisabled());
      await click("关闭");
      await other.click();
      await click("删除");
      await button("查看签名档案").waitFor();
      assert.ok(await button("删除").isDisabled());
      await page.reload();
      await other.click();
      await page.getByText("删除前请先移除签名档案").waitFor();
      assert.ok(await button("删除").isDisabled());
      await click("查看签名档案");
      await page.locator(".autographs").getByText("纸舟").waitFor();

      assert.deepEqual(errors, [
        ["/api/admin/items/back", 409],
        ["/api/admin/items/other", 409],
      ]);
      errors.length = 0;
    },
  );
  await t.test("private photos disable deletion until the last one is removed", async () => {
    db.exec(`INSERT INTO items(id,media_type,title,visibility) VALUES ('sea','book','灯塔与海','private');
    INSERT INTO signatures(id,item_id,signer_name) VALUES ('manual:sea','sea','纸舟')`);
    await page.goto(`${origin}/admin`);
    const book = page.locator(".book-entry").filter({ hasText: "灯塔与海" });
    await book.click();
    assert.ok(await button("删除").isEnabled());
    await click("管理图片");
    await page.getByText("尚未添加图片").waitFor();
    await page.locator(".image-manager input[type=file]").setInputFiles("src/client/lamp.webp");
    await page.getByText("已保存 1 张图片").waitFor();
    await click("返回编辑");
    await button("前往管理图片").waitFor();
    assert.ok(await button("删除").isDisabled());
    await click("关闭");
    await book.click();
    await page.getByText("删除前请先移除关联图片").waitFor();
    assert.ok(await button("删除").isDisabled());
    await page.setViewportSize({ width: 320, height: 568 });
    assert.ok(
      await page
        .locator(".book-editor .editor-bottom")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    );
    await click("前往管理图片");
    await click("删除");
    await page.getByText("图片已删除").waitFor();
    await click("返回编辑");
    await button("保存修改").waitFor();
    assert.equal(await page.locator("#delete-reason").count(), 0);
    assert.ok(await button("删除").isEnabled());
    await click("删除");
    await book.waitFor({ state: "hidden" });
    assert.equal(db.prepare("SELECT id FROM items WHERE id='sea'").get(), undefined);
    assert.deepEqual(errors, []);
  });
});
