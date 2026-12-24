import assert from "node:assert/strict";
import { test } from "node:test";
import { app } from "../../src/server/app.ts";
import { owner } from "./owner.mjs";

test("owner can locate mixed media in both directions without sharing a location or shelf photo", async (t) => {
  const { origin, env, db, page, errors, writes, objects, button, click, field, dropNextResponse } =
    await owner(t);
  const slots = () =>
    db
      .prepare(
        "SELECT id, shelf_slot_id AS slot FROM items WHERE shelf_slot_id IS NOT NULL ORDER BY id",
      )
      .all()
      .map((row) => [row.id, row.slot]);
  async function create(code, name) {
    await click("新建格位");
    await field("编号").fill(code);
    await field("名称").fill(name);
    await field("房间").fill("北窗书房");
    await field("备注").fill("私密格位备注");
    await click("保存格位");
    await button("编辑格位").waitFor();
    return db.prepare("SELECT id FROM shelf_slots WHERE code=?").get(code).id;
  }
  await page.goto(`${origin}/admin`);
  await click("格位");
  const b = await create("B-2", "西侧书架");
  await click("返回格位列表");
  const a = await create("A-1", "靠窗的第一格");
  await click("分配藏品");
  await field("按手填位置搜索").fill("旧柜东侧");
  for (const name of [/潮汐手记/, /灯塔守望者/]) await page.getByRole("checkbox", { name }).check();
  assert.equal(await page.getByRole("checkbox", { name: /雨中的港湾/ }).count(), 0);
  await click("分配到此格位");
  await button("编辑格位").waitFor();
  assert.deepEqual(slots(), [
    ["back", a],
    ["front", a],
  ]);
  const dialog = page.locator("dialog[open]").last();
  await dialog.getByText("潮汐手记", { exact: true }).waitFor();
  await dialog.getByText("灯塔守望者", { exact: true }).waitFor();
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await dialog.locator('input[type="file"]').setInputFiles("src/client/lamp.webp");
  await button("移除照片").waitFor();
  assert.equal(objects.size, 2);
  for (const path of ["index", "items", "items/front"]) {
    const res = await app.request(`${origin}/api/public/${path}`, {}, env);
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.match(body, /灯塔守望者/);
    assert.doesNotMatch(body, /潮汐手记|shelf_|旧柜东侧|北窗书房|A-1|私密格位备注|靠窗的第一格/);
    assert.ok(!body.includes(a));
  }
  for (const [root, status] of [
    ["admin", 403],
    ["public", 404],
  ]) {
    const res = await app.request(`${origin}/api/${root}/shelves/${a}/photo?size=full`, {}, env);
    assert.equal(res.status, status);
  }
  await dialog.getByText("放大查看").click();
  const pan = dialog.locator(".shelf-photo-pan");
  await pan.locator("img").evaluate((img) => img.decode());
  assert.ok(await pan.evaluate((box) => box.scrollWidth > box.clientWidth));
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await dialog.getByText("收起照片").click();
  await click("移除照片");
  await button("上传照片").waitFor();
  assert.equal(objects.size, 0);
  await dialog.getByText("潮汐手记", { exact: true }).click();
  await click("查看所在格位");
  await button("编辑格位").waitFor();
  await click("关闭");
  await click("移动格位");
  await page.getByRole("combobox", { name: "目标格位" }).selectOption(b);
  await click("确认移动");
  await button("查看所在格位").waitFor();
  assert.deepEqual(slots(), [
    ["back", b],
    ["front", a],
  ]);
  await click("查看所在格位");
  await click("删除格位");
  await button("新建格位").waitFor();
  assert.deepEqual(slots(), [["front", a]]);
  assert.equal(
    db.prepare("SELECT shelf_location FROM items WHERE id='back'").get().shelf_location,
    "旧柜东侧",
  );
  assert.equal(writes.filter((path) => path === "/api/admin/shelves/assign").length, 2);
  await click("关闭");
  const book = page.locator(".book-entry").filter({ hasText: "潮汐手记" });
  const archive = "/api/admin/items/back/signatures";
  // Leaving the archive cancels an unfinished read without writing.
  const gate = Promise.withResolvers();
  await page.route(
    origin + archive,
    async (route) => {
      await gate.promise;
      await route.fallback();
    },
    { times: 1 },
  );
  const started = page.waitForRequest(origin + archive);
  const cancelled = page.waitForEvent("requestfailed", (req) => req.url() === origin + archive);
  await click("签名档案");
  await started;
  await click("返回");
  assert.equal((await cancelled).method(), "GET");
  gate.resolve();
  await click("签名档案");
  await field("签名人 *").fill("纸舟");
  await click("保存签名");
  await book.getByText(/纸舟/).waitFor();
  assert.equal(
    db.prepare("SELECT signer_name FROM signatures WHERE item_id='back'").get().signer_name,
    "纸舟",
  );
  await book.click();
  await click("签名档案");
  await click("新增签名");
  await field("签名人 *").fill("晚风");
  dropNextResponse(archive);
  await click("保存签名");
  await page.getByText(/提交结果未确认/).waitFor();
  await click("刷新核对");
  await book.getByText(/晚风/).waitFor();
  assert.equal(writes.filter((path) => path === archive).length, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM signatures WHERE item_id='back'").get().n, 2);

  await click("格位");
  await dialog.getByText("靠窗的第一格").click();
  await click("分配藏品");
  await page.getByRole("checkbox", { name: /潮汐手记/ }).check();
  dropNextResponse("/api/admin/shelves/assign");
  await click("分配到此格位");
  await page.getByText(/未能确认写入结果/).waitFor();
  await click("刷新格位与藏品");
  await dialog.getByText("靠窗的第一格").click();
  await dialog.getByText("潮汐手记", { exact: true }).waitFor();
  assert.equal(writes.filter((path) => path === "/api/admin/shelves/assign").length, 3);
  assert.deepEqual(slots(), [
    ["back", a],
    ["front", a],
  ]);
  assert.deepEqual(errors, []);
});
