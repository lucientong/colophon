import assert from "node:assert/strict";
import { test } from "node:test";
import { owner } from "./owner.mjs";

test("catalog search reports each failure distinctly and offers a manual lookup only for the submitted number", async (t) => {
  const { origin, page, env, click, field, writes, errors } = await owner(t);
  env.DISCOGS_TOKEN = "fixture";
  await page.goto(`${origin}/admin`);
  await page.locator(".book-entry").filter({ hasText: "雨中的港湾" }).click();
  await page.locator(".lookup-catalog summary").click();
  const code = field("唱片编号");
  const link = page.getByRole("link", { name: /在 Discogs 按盘号核对/ });
  const attempts = [];
  let outcome;
  await page.route("**/api/admin/scan/discogs", (route) => {
    attempts.push(route.request().postDataJSON());
    if (outcome === "error") return route.abort();
    return route.fulfill({
      json: { candidate: null, attempts: [{ source: "Discogs", status: outcome }] },
    });
  });
  await code.fill("RAIN 832");
  assert.equal(await link.count(), 0);
  for (const [status, pattern] of [
    ["limited", /过于频繁/],
    ["timeout", /查询超时/],
    ["unavailable", /暂不可用/],
    ["missing", /未找到盘号/],
    ["error", /盘号请求未完成/],
  ]) {
    outcome = status;
    await click("查盘号");
    await page.getByText(pattern).waitFor();
    assert.equal(
      await link.getAttribute("href"),
      "https://www.discogs.com/search/?type=release&catno=RAIN%20832&format=Vinyl",
    );
  }
  await code.fill("RAIN 833");
  assert.equal(await link.count(), 0);
  assert.deepEqual(attempts, Array(5).fill({ catalog: "RAIN 832" }));
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});
