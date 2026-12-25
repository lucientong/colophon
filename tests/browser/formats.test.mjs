import assert from "node:assert/strict";
import { test } from "node:test";
import { owner } from "./owner.mjs";

test("phone editor formats", async (t) => {
  const { origin, db, page, errors, click, field } = await owner(t);
  await t.test("vinyl and CD editions remain independently filterable", async () => {
    await page.goto(`${origin}/admin`);
    const album = page.locator(".book-entry").filter({ hasText: "雨中的港湾" });
    await album.click();
    assert.equal(await page.locator("[name=record_format]").inputValue(), "vinyl");
    await click("复制添加");
    await field("转速 (RPM)").fill("33");
    await page.locator("[name=discogs_id]").fill("1234");
    await page.locator("[name=record_format]").selectOption("cd");
    assert.equal(await field("转速 (RPM)").count(), 0);
    await page.locator("[name=packaging]").selectOption("Jewel Case");
    await field("带侧标（OBI）").check();
    await click("保存收藏");
    await album.nth(1).waitFor();
    const cd = JSON.parse(
      db
        .prepare("SELECT extra_metadata FROM items WHERE id <> 'other' AND media_type = 'vinyl'")
        .get().extra_metadata,
    );
    assert.equal(cd.format, "cd");
    assert.equal(cd.packaging, "Jewel Case");
    assert.equal(cd.has_obi, true);
    assert.equal(cd.rpm, undefined);
    assert.ok(!cd.discogs_id);
    await field("查找藏品").fill("雨中的港湾");
    await field("媒介").selectOption("vinyl");
    assert.equal(await album.count(), 2);
    for (const [format, label] of [
      ["cd", "CD"],
      ["vinyl", "黑胶"],
    ]) {
      await field("筛选唱片介质").selectOption(format);
      assert.equal(await album.count(), 1);
      assert.match(await album.innerText(), new RegExp(label));
    }
    assert.deepEqual(errors, []);
  });

  await t.test("duplicate sets preserve individual progress and share backlog", async () => {
    db.exec(`INSERT INTO items(id,media_type,title,extra_metadata) VALUES
    ('kit','model_kit','雨燕','{"grade":"RG","build_status":"sealed"}'),
    ('set','model_kit','山谷','{"kit_type":"lego","set_number":"10316","build_status":"completed"}')`);
    await page.goto(`${origin}/admin`);
    await click("添加收藏");
    const editor = page.locator("dialog.book-editor");
    await editor.locator("select").first().selectOption("model_kit");
    assert.equal(await page.locator("[name=kit_type]").inputValue(), "plastic_model");
    await page.locator("[name=kit_type]").selectOption("lego");
    assert.equal(await field("等级").count(), 0);
    await editor.locator("[name=title]").fill("山谷积木");
    await field("套装编号").fill("１０３１６");
    await editor.getByText(/已有 1 盒/).waitFor();
    await editor.getByText(/已完工 #/).waitFor();
    await field("颗粒数").fill("6167");
    await field("品牌").fill("LEGO");
    await field("主题系列").fill("山谷");
    await page.locator("[name=build_status]").selectOption("opened");
    await click("保存收藏");
    await page.locator(".book-entry").filter({ hasText: "山谷积木" }).waitFor();
    await field("媒介").selectOption("model_kit");
    await page.getByText("堆积 2 盒").waitFor();
    await field("筛选模型类型").selectOption("lego");
    await page.getByText("堆积 1 盒").waitFor();
    await field("查找藏品").fill("10316");
    await page.getByText(/同条码或套装编号/).waitFor();
    assert.equal(await page.locator(".book-entry").count(), 2);
    await field("筛选拼装进度").selectOption("backlog");
    assert.equal(await page.locator(".book-entry").count(), 1);
    await page.locator(".book-entry").click();
    assert.equal(await field("颗粒数").inputValue(), "6167");
    assert.equal(await field("套装编号").inputValue(), "10316");
    assert.equal(await page.locator("[name=build_status]").inputValue(), "opened");
    assert.deepEqual(errors, []);
  });
});
