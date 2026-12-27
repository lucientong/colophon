import assert from "node:assert/strict";
import { test } from "node:test";
import { owner } from "./owner.mjs";

const product = "4006381333931";
const record = {
  title: "盐与薄雾",
  creator: "April Sound",
  artist_id: "discogs:771",
  publisher_or_label: "松间唱片",
  discogs_id: "891",
  sourceUrl: "https://www.discogs.com/release/891",
  release_year: 2018,
  region: "Japan",
  edition_note: "AP-01",
};
const editions = {
  candidate: null,
  source: "Discogs",
  choices: [
    { ...record, weak: true },
    {
      ...record,
      title: "盐与薄雾 · 再版",
      weak: true,
      discogs_id: "892",
      release_year: 2021,
      sourceUrl: "https://www.discogs.com/release/892",
    },
  ],
  attempts: [{ source: "Discogs", status: "weak" }],
};

test("vinyl identification and manual catalog review", async (suite) => {
  const view = await owner(suite);
  async function open(t, scan = true) {
    await view.page.unroute("**/api/admin/scan/lookup");
    await view.page.unroute("**/api/admin/scan/discogs");
    const { env, db, origin, page, click, field, errors } = view;
    env.DISCOGS_TOKEN = "fixture";
    db.prepare("UPDATE items SET creator=?,extra_metadata=? WHERE id='other'").run(
      "四月声",
      JSON.stringify({
        artist_id: record.artist_id,
        artist_credit: record.creator,
        artist_aliases: "春声",
      }),
    );
    await page.goto(`${origin}/admin`);
    if (scan) {
      await click("扫码");
      await page.locator(".scan-mode select").selectOption("");
      await click("唱片");
    }
    t.after(() => assert.deepEqual(errors, []));
    return {
      ...view,
      input: (name) => page.locator(`[name="${name}"]`),
      async read() {
        const code = field("扫描或输入条码");
        await code.fill(product);
        await code.press("Enter");
      },
    };
  }

  await suite.test(
    "requery can undo Discogs ID separately and cannot overwrite manual changes",
    async (t) => {
      const { page, read, click, input } = await open(t);
      await page.route("**/api/admin/scan/lookup", (route) =>
        route.fulfill({ json: { source: "Discogs", candidate: record } }),
      );
      await page.route("**/api/admin/scan/discogs", (route) => route.fulfill({ json: editions }));
      await read();
      await click("核对后添加");
      await page.getByLabel(/同时查 Wikidata/).check();
      await click("查询黑胶");
      await click("还原Discogs 发行 ID");
      assert.equal(await input("discogs_id").inputValue(), "");
      assert.equal(await input("artist_id").inputValue(), record.artist_id);
      await input("discogs_id").fill("100");
      await click("查询黑胶");
      await page.getByText("已保留现有填写，请核对候选资料。").waitFor();
      await page.locator(".lookup-catalog summary").click();
      await page.getByLabel("唱片编号").fill("AP-01");
      await click("查盘号");
      await page.getByText(/已有同码资料/).waitFor();
      assert.equal(await page.getByText("借用资料").count(), 0);
      await click("撤销补全");
      assert.equal(await input("discogs_id").inputValue(), "100");
      assert.equal(await input("creator").inputValue(), "");
      assert.equal(await input("artist_id").inputValue(), "");
      assert.equal(await input("artist_credit").inputValue(), "");
    },
  );

  await suite.test(
    "catalog numbers require a deliberate edition choice, keep input and never infer IDs",
    async (t) => {
      const { page, read, click, input, writes } = await open(t);
      const sent = [];
      await page.route("**/api/admin/scan/discogs", (route) => {
        sent.push(route.request().postDataJSON());
        return route.fulfill({ json: editions });
      });
      await read();
      await click("核对后添加");
      await input("creator").fill("手动艺名");
      await page.locator(".lookup-catalog summary").click();
      const code = page.getByLabel("唱片编号");
      await code.fill("ＡＰ－０１");
      assert.equal(sent.length, 0);
      await code.press("Enter");
      await page.getByText("盐与薄雾 · 再版").waitFor();
      assert.deepEqual(sent, [{ catalog: "AP-01" }]);
      assert.equal(await input("title").inputValue(), "");
      assert.deepEqual(writes, []);
      if (process.env.VINYL_PREVIEW)
        await page.screenshot({ path: `${process.env.VINYL_PREVIEW}/vinyl-catalog.png` });
      const buttons = page.getByRole("button", { name: "借用资料" });
      await buttons.nth(1).click();
      assert.equal(await input("title").inputValue(), "盐与薄雾 · 再版");
      assert.equal(await input("creator").inputValue(), "手动艺名");
      assert.equal(await input("publisher_or_label").inputValue(), record.publisher_or_label);
      for (const name of ["release_year", "edition_note", "region", "artist_id", "discogs_id"])
        assert.equal(await input(name).inputValue(), "");
      assert.equal(await buttons.count(), 0);
      assert.equal(await page.getByRole("button", { name: "查询黑胶" }).count(), 0);
      await click("撤销补全");
      assert.equal(await input("title").inputValue(), "");
      assert.equal(await input("creator").inputValue(), "手动艺名");
      await page.setViewportSize({ width: 320, height: 700 });
      assert.ok(
        await page
          .locator(".book-editor .editor-content")
          .evaluate((e) => e.scrollWidth <= e.clientWidth),
      );
    },
  );

  await suite.test(
    "private editor ignores late catalog results and never submits on Enter",
    async (t) => {
      const { page, click, input, writes } = await open(t, false);
      const gate = Promise.withResolvers(),
        launched = Promise.withResolvers();
      await page.route("**/api/admin/scan/discogs", async (route) => {
        launched.resolve();
        await gate.promise;
        await route.fulfill({ json: editions });
      });
      await page.locator(".book-entry").filter({ hasText: "雨中的港湾" }).click();
      await page.locator(".lookup-catalog summary").click();
      const code = page.getByLabel("唱片编号");
      await code.fill("AP-01");
      await code.press("Enter");
      await launched.promise;
      await code.fill("AP-02");
      gate.resolve();
      await page.locator(".lookup-catalog summary").click();
      assert.equal(await page.locator(".catalog-edition").count(), 0);
      assert.equal(await input("title").inputValue(), "雨中的港湾");
      await click("关闭");
      assert.deepEqual(writes, []);
    },
  );

  await suite.test(
    "changing a scanned code cancels an in-flight lookup and keeps manual IDs",
    async (t) => {
      const { page, input, read, click } = await open(t);
      const gate = Promise.withResolvers(),
        started = Promise.withResolvers();
      await page.route("**/api/admin/scan/lookup", async (route) => {
        started.resolve();
        await gate.promise;
        await route.fulfill({ json: { source: "Discogs", candidate: record } });
      });
      await read();
      await click("核对后添加");
      await input("discogs_id").fill("789");
      await page.getByLabel(/同时查 Wikidata/).check();
      await click("查询黑胶");
      await started.promise;
      await input("identifier_value").fill("123");
      await page.getByText(/条码已更改/).waitFor();
      gate.resolve();
      await input("identifier_value").fill(product);
      await page.getByRole("button", { name: "查询黑胶" }).waitFor();
      assert.equal(await input("discogs_id").inputValue(), "789");
      assert.equal(await input("title").inputValue(), "");
    },
  );
  await suite.test(
    "a unique same-code Discogs release follows the owner's artist spelling through save",
    async (t) => {
      const { page, read, click, input, db } = await open(t);
      await page.route("**/api/admin/scan/lookup", (route) => {
        const {
          sources: [source],
        } = route.request().postDataJSON();
        const matched = source === "Discogs";
        return route.fulfill({
          json: {
            attempts: [{ source, status: matched ? "matched" : "missing" }],
            ...(matched ? { source, candidate: record } : { candidate: null }),
          },
        });
      });
      await page.locator(".scan-mode select").selectOption("records");
      await read();
      await page.getByText(/四月声 · 松间唱片/).waitFor();
      await click("核对后添加");
      assert.equal(await input("creator").inputValue(), "四月声");
      assert.equal(await input("artist_credit").inputValue(), record.creator);
      assert.equal(await input("artist_id").inputValue(), record.artist_id);
      assert.equal(await input("discogs_id").inputValue(), record.discogs_id);
      assert.equal(await input("release_year").inputValue(), "");
      if (process.env.VINYL_PREVIEW)
        await page.screenshot({ path: `${process.env.VINYL_PREVIEW}/vinyl-match.png` });
      await click("保存收藏");
      await page.getByText("待核对 · 0").waitFor();
      const saved = db
        .prepare("SELECT creator,extra_metadata FROM items WHERE identifier_value=?")
        .get(product);
      assert.equal(saved.creator, "四月声");
      const metadata = JSON.parse(saved.extra_metadata);
      assert.equal(metadata.artist_id, record.artist_id);
      assert.equal(metadata.artist_credit, record.creator);
      assert.equal(metadata.discogs_id, record.discogs_id);
    },
  );
});
