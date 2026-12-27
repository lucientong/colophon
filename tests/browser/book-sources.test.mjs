import assert from "node:assert/strict";
import { test } from "node:test";
import { owner } from "./owner.mjs";

async function mockBooks(page, requests) {
  await page.route("**/api/admin/scan/lookup", (route) => {
    const data = route.request().postDataJSON();
    requests.push(data);
    const source = data.sources?.[0] ?? "Open Library";
    if (source === "Wikidata")
      return route.fulfill({
        json: { candidate: null, attempts: [{ source, status: "missing" }] },
      });
    return route.fulfill({
      json:
        source === "Google Books"
          ? {
              source,
              attempts: [{ source, status: "weak" }],
              candidate: null,
              choices: [
                {
                  source,
                  title: "潮汐之門",
                  creator: "北風",
                  weak: true,
                  publisher_or_label: "清風",
                  release_year: 2024,
                  sourceUrl: "https://books.google.com/books?id=fixture",
                },
              ],
            }
          : {
              source,
              attempts: [{ source, status: "matched" }],
              candidate: {
                title: "Chao Xi Zhi Men",
                creator: "Bei Feng",
                publisher_or_label: "Qing Feng",
                release_year: 2014,
              },
            },
    });
  });
}

test("book source selection", async (suite) => {
  const { page, db, env, origin, click, field, errors, writes } = await owner(suite);
  const isbn = "9780123456786";
  env.GOOGLE_BOOKS_API = "fixture";
  db.exec(`UPDATE items SET title='Chao Xi Zhi Men', creator='Bei Feng',
    identifier_value='${isbn}', identifier_norm='${isbn}', identifier_type='ISBN13',
    publisher_or_label='Qing Feng', release_year=2014 WHERE id='back'`);
  const requests = [];
  const dialogs = [];
  page.on("dialog", (dialog) => dialogs.push(dialog.message()));
  await mockBooks(page, requests);
  await suite.test(
    "saved books preview independent lookups, protect manual edits, and restore saved values on undo",
    async () => {
      await page.goto(`${origin}/admin`);
      await page.locator(".book-entry").filter({ hasText: "Chao Xi Zhi Men" }).click();
      const input = (name) => page.locator(`[name="${name}"]`);
      await click("查询书目");
      await page.locator(".lookup-books").waitFor();
      await page.locator(".lookup-providers summary").click();
      await field("Open Library").uncheck();
      await field("Google Books").check();
      await click("查询书目");
      const google = page.locator(".lookup-books button").filter({ hasText: "Google Books" });
      await google.waitFor();
      assert.deepEqual(requests, [{ isbn }, { isbn, multi: true, sources: ["Google Books"] }]);
      assert.equal(await input("title").inputValue(), "Chao Xi Zhi Men");
      assert.equal(await page.locator(".lookup-books a").count(), 0);
      assert.equal(await page.locator(".lookup-sources a:visible").count(), 0);
      assert.match(await google.innerText(), /未返回 ISBN/);
      await input("creator").fill("手填作者");
      await input("release_year").fill("");
      await google.click();
      assert.match(dialogs[0], /书名 · Chao Xi Zhi Men → 潮汐之門/);
      assert.doesNotMatch(dialogs[0], /作者|出版年/);
      assert.equal(await input("title").inputValue(), "潮汐之門");
      assert.equal(await input("publisher_or_label").inputValue(), "清風");
      assert.equal(await input("creator").inputValue(), "手填作者");
      assert.equal(await input("release_year").inputValue(), "");
      await page.locator(".lookup-books button").filter({ hasText: "Open Library" }).click();
      assert.equal(await input("title").inputValue(), "Chao Xi Zhi Men");
      await google.click();
      await click("撤销补全");
      assert.equal(await input("title").inputValue(), "Chao Xi Zhi Men");
      assert.equal(await input("publisher_or_label").inputValue(), "Qing Feng");
      assert.equal(await input("creator").inputValue(), "手填作者");
      assert.equal(await input("release_year").inputValue(), "");
      assert.deepEqual(writes, []);
      assert.deepEqual(errors, []);
    },
  );

  await suite.test(
    "the scanner offers an unverified original only for explicit review and can switch back without refetching",
    async () => {
      requests.length = 0;
      await page.setViewportSize({ width: 320, height: 700 });
      await page.goto(`${origin}/admin`);
      await click("扫码");
      await page.locator(".scan-mode select").selectOption("auto");
      await field("扫描或输入条码").fill("9780804429573");
      await click("查询");
      const suggestion = page.locator(".scan-recommend");
      await suggestion.waitFor();
      assert.match(await suggestion.innerText(), /潮汐之門/);
      assert.match(await suggestion.innerText(), /未返回 ISBN/);
      assert.equal(await page.getByRole("button", { name: "确认添加" }).count(), 0);
      await suggestion.getByRole("button").click();
      const input = (name) => page.locator(`[name="${name}"]`);
      assert.equal(await input("title").inputValue(), "潮汐之門");
      assert.equal(await input("release_year").inputValue(), "2024");
      assert.match(await page.locator(".lookup-applied").innerText(), /未返回 ISBN/);
      await input("creator").fill("手填作者");
      await input("publisher_or_label").fill("");
      await page.locator(".lookup-switch summary").click();
      await page.locator(".lookup-books button").filter({ hasText: "Open Library" }).click();
      assert.equal(await input("title").inputValue(), "Chao Xi Zhi Men");
      assert.equal(await input("release_year").inputValue(), "2014");
      assert.equal(await input("creator").inputValue(), "手填作者");
      assert.equal(await input("publisher_or_label").inputValue(), "");
      await page.locator(".lookup-books button").filter({ hasText: "Google Books" }).click();
      assert.equal(await input("title").inputValue(), "潮汐之門");
      assert.equal(await input("creator").inputValue(), "手填作者");
      assert.equal(await input("publisher_or_label").inputValue(), "");
      assert.ok(
        await page
          .locator("dialog .editor-content")
          .evaluate((el) => el.scrollWidth <= el.clientWidth),
      );
      assert.equal(requests.length, 3);
      assert.deepEqual(writes, []);
      assert.deepEqual(errors, []);
    },
  );
});
