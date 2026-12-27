import assert from "node:assert/strict";
import { test } from "node:test";
import { owner } from "./owner.mjs";

test("owner opts into private scan recovery, verifies defaults and retries without paying again", async (t) => {
  const { page, db, env, origin, click, button, field, errors } = await owner(t);
  env.GEMINI_API_KEY = "fixture";
  const code = "9780306406157";
  const slot = crypto.randomUUID();
  db.prepare("INSERT INTO shelf_slots(id,code,name) VALUES(?, 'E-1', '北墙')").run(slot);
  let lookup = 0,
    paid = 0;
  await page.route("**/api/admin/scan/lookup", (route) => {
    lookup++;
    const source = "Open Library";
    return route.fulfill({
      json:
        lookup === 1
          ? { candidate: null, attempts: [{ source, status: "timeout" }] }
          : {
              candidate: { title: "北风", creator: "林青", publisher_or_label: "北海" },
              source,
              attempts: [{ source, status: "matched" }],
            },
    });
  });
  await page.route("**/api/admin/scan/gemini", (route) => {
    paid++;
    return route.fulfill({
      json: {
        candidate: null,
        attempts: [{ source: "Gemini", status: "weak" }],
        guidance: { text: "仅此会话可见", searchEntry: "", links: [] },
      },
    });
  });
  const open = async () => {
    await page.goto(`${origin}/admin`);
    await click("扫码");
  };
  const organize = () => click("批次与暂存");
  const synced = () => page.getByText(/已同步 ·/).waitFor();
  const latest = () =>
    JSON.parse(db.prepare("SELECT parsed_payload FROM ingestion_drafts").get().parsed_payload);
  await open();
  await page.locator(".scan-mode select").selectOption("book");
  await field("扫描或输入条码").fill(code);
  await click("加入");
  await page.getByRole("button", { name: /单条智能补查/ }).click();
  await page.getByText("仅此会话可见").waitFor();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ingestion_drafts").get().n, 0);
  await organize();
  await page.getByRole("combobox", { name: "默认格位" }).selectOption(slot);
  await field("默认标签").fill("自然，散文");
  await click("开启自动暂存");
  await synced();
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.getByText("正在验证身份…").waitFor();
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await synced();
  await page.getByText(/未重复发送/).waitFor();
  assert.equal(await page.getByText("仅此会话可见").count(), 0);
  const first = latest();
  assert.ok(!JSON.stringify(first).includes("仅此会话可见"));
  assert.equal(first.entries[0].value, code);
  assert.deepEqual(first.defaults.tags, ["自然", "散文"]);
  await open();
  await page.getByText("待核对 · 0").waitFor();
  await organize();
  await click("恢复待整理");
  await synced();
  await page.getByText(/未重复发送/).waitFor();
  assert.equal(lookup, 1);
  assert.equal(paid, 1);
  await page.getByRole("button", { name: /重试全部失败项/ }).click();
  await button("确认添加").waitFor();
  await synced();
  assert.equal(lookup, 2);
  assert.equal(paid, 1);
  assert.equal(first.entries[0].scanId, latest().entries[0].scanId);
  await open();
  await organize();
  await click("恢复待整理");
  await button("确认添加").waitFor();
  await organize();
  assert.equal(await page.getByRole("combobox", { name: "默认格位" }).inputValue(), slot);
  await page.route("**/api/admin/items", (route) =>
    route.request().method() === "POST" ? route.abort() : route.fallback(),
  );
  await click("确认添加");
  await button("重试未确认写入").waitFor();
  await synced();
  assert.equal(latest().entries[0].warning, true);
  await open();
  await organize();
  await click("恢复待整理");
  await page.unroute("**/api/admin/items");
  assert.equal(latest().entries[0].scanId, first.entries[0].scanId);
  await click("重试未确认写入");
  await page.getByText(/已加入私密收藏 1 件/).waitFor();
  await synced();
  assert.equal(latest().entries.length, 0);
  assert.equal(lookup, 2);
  assert.equal(paid, 1);
  const item = db.prepare("SELECT id,shelf_slot_id,visibility FROM items WHERE title='北风'").get();
  assert.equal(item.shelf_slot_id, slot);
  assert.equal(item.visibility, "private");
  assert.equal(db.prepare("SELECT COUNT(*) as n FROM item_tags WHERE item_id=?").get(item.id).n, 2);
  await organize();
  await click("清空暂存并停用");
  await page.getByText("已停止暂存。").waitFor();
  assert.deepEqual(errors, []);
});
