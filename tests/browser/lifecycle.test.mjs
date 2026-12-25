import assert from "node:assert/strict";
import { test } from "node:test";
import { app } from "../../src/server/app.ts";
import { owner } from "./owner.mjs";

test("loans, gifts, sales and repurchases preserve private history and current counts", async (t) => {
  const { origin, env, db, page, errors, click, field } = await owner(t);
  const code = "4900000000009";
  db.exec(`INSERT INTO shelf_slots(id,code,name) VALUES ('slot','A-1','窗边书架');
    UPDATE items SET identifier_value='${code}', identifier_norm='${code}',identifier_type='EAN',shelf_slot_id='slot' WHERE id='front';`);
  const slot = () =>
    db.prepare("SELECT shelf_slot_id FROM items WHERE id='front'").get().shelf_slot_id;
  const publicIndex = async () => (await app.request(`${origin}/api/public/index`, {}, env)).text();
  const tab = (text) => page.locator(".book-tabs button").filter({ hasText: text });
  const item = page.locator(".book-entry").filter({ hasText: "灯塔守望者" });
  const status = field("收藏状态");
  await page.goto(`${origin}/admin`);
  await item.click();
  await status.selectOption("lent");
  await field("借阅人").fill("小舟");
  await field("借出日期").fill("2026-08-11");
  await click("保存状态");
  await item.getByText(/借给小舟/).waitFor();
  assert.equal(slot(), "slot");
  const visible = await publicIndex();
  assert.match(visible, /灯塔守望者/);
  assert.doesNotMatch(visible, /小舟|lent|2026-08-11/);
  await tab("已借出").click();
  await page.getByRole("button", { name: /归还《灯塔守望者》/ }).click();
  await page.getByText(/已归还《灯塔守望者》/).waitFor();
  await tab("全部").click();
  await item.getByText("已拥有").waitFor();
  assert.equal(slot(), "slot");
  assert.doesNotMatch(await item.innerText(), /小舟/);
  await item.click();
  await status.selectOption("gifted");
  assert.equal(await field("回收金额（元）").count(), 0);
  await field("赠予对象").fill("小屿");
  await field("赠出日期").fill("2026-09-16");
  await field("纪念备注").fill("启航纪念");
  await click("保存状态");
  await item.getByText(/赠给小屿/).waitFor();
  assert.equal(slot(), null);
  assert.doesNotMatch(await publicIndex(), /灯塔守望者|小屿|启航纪念/);
  assert.equal(
    await page.getByRole("button", { name: "批量公开", exact: true }).isDisabled(),
    true,
  );
  await item.click();
  assert.equal(await page.getByRole("button", { name: /分配格位|转为公开/ }).count(), 0);
  assert.equal(await field("纪念备注").inputValue(), "启航纪念");
  await click("关闭");
  await tab("全部").click();
  assert.equal(await item.count(), 0);
  await field("查找藏品").fill("小屿");
  await item.waitFor();
  await click("清除搜索");
  await click("扫码");
  await field("扫描或输入条码").fill(code);
  await click("加入");
  await page
    .locator(".scanner")
    .getByText(/赠给小屿/)
    .waitFor();
  await click("再收一件");
  assert.equal(await status.inputValue(), "owned");
  assert.equal(await field("赠予对象").count(), 0);
  await click("保存藏品");
  await page.locator("dialog.scanner[open]").waitFor();
  await click("关闭");
  await field("查找藏品").fill(code);
  await item.nth(1).waitFor();
  assert.match(await item.first().innerText(), /已拥有/);
  assert.match(await item.last().innerText(), /已赠出/);
  assert.equal(slot(), null);

  // A sold model retains its build record but no longer counts as backlog.
  db.exec(
    `INSERT INTO items(id,media_type,title,extra_metadata) VALUES ('kit','model_kit','雨燕','{"grade":"RG","build_status":"sealed"}')`,
  );
  await page.goto(`${origin}/admin`);
  await field("媒介").selectOption("model_kit");
  await page.getByText("堆积 1 盒").waitFor();
  const kit = page.locator(".book-entry").filter({ hasText: "雨燕" });
  await kit.click();
  await field("收藏状态").selectOption("sold");
  await field("回收金额（元）").fill("89.05");
  await field("转售日期").fill("2026-09-01");
  await click("保存修改");
  await kit.getByText(/回收 ¥89.05/).waitFor();
  await field("媒介").selectOption("model_kit");
  await page.getByText("堆积 0 盒").waitFor();
  await page.locator(".former-tabs button").filter({ hasText: "已赠出" }).click();
  assert.equal(await kit.count(), 0);
  await page.locator(".former-tabs button").filter({ hasText: "已转售" }).click();
  await kit.click();
  assert.equal(await field("回收金额（元）").inputValue(), "89.05");
  assert.equal(await page.locator('[name="build_status"]').inputValue(), "sealed");
  await click("再收一件");
  assert.equal(await field("收藏状态").inputValue(), "owned");
  assert.equal(await page.locator('[name="build_status"]').inputValue(), "");
  assert.deepEqual(errors, []);
});
