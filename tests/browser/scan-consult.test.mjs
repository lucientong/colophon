import assert from "node:assert/strict";
import { test } from "node:test";
import { owner } from "./owner.mjs";

const code = "4006381333931";
const answer = {
  candidate: null,
  attempts: [{ source: "Gemini", status: "weak" }],
  guidance: {
    text: [
      "### 实物核对",
      "- **名称**：《松林》",
      "- *系列*：请核对 `ABC-123`",
      '<img src="https://invalid.example/photo">',
      "[商品](https://invalid.example)",
      "请核对包装上的名称。".repeat(40),
    ].join("\n"),
    links: [
      {
        label: "来源资料",
        url: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/sample",
      },
    ],
    searchEntry: '<a href="https://www.google.com/search?q=sample">搜索建议</a>',
  },
};

test("scan review and record formats", async (suite) => {
  const view = await owner(suite);
  async function setup(t, discogs = true) {
    await view.page.unroute("**/api/admin/scan/lookup");
    await view.page.unroute("**/api/admin/scan/gemini");
    view.page.removeAllListeners("dialog");
    view.page.on("dialog", (d) => d.accept());
    const { env, origin, page, click, field, errors } = view;
    env.DISCOGS_TOKEN = discogs ? "fixture" : undefined;
    env.GEMINI_API_KEY = "fixture";
    await page.goto(`${origin}/admin`);
    await click("扫码");
    await page.locator(".scan-mode select").selectOption("");
    t.after(() => assert.deepEqual(errors, []));
    return {
      ...view,
      field: (name) => page.getByLabel(name),
      manual: page.getByRole("button", { name: /单条智能补查/ }),
      mode: page.locator(".scan-mode select"),
      async read() {
        const input = field("扫描或输入条码");
        await input.fill(code);
        await input.press("Enter");
      },
    };
  }

  await suite.test(
    "local scan waits for a category and separate consent, showing a compact read-only reference",
    async (t) => {
      const { page, click, field, manual, read, writes } = await setup(t);
      const paid = [];
      await page.route("**/api/admin/scan/gemini", (route) => {
        paid.push(route.request().postDataJSON());
        return route.fulfill({ json: answer });
      });
      await page.getByText(/智能补查.*可能收费/).waitFor();
      await read();
      assert.equal(await manual.count(), 0);
      await field("藏品类别").selectOption("model_kit");
      assert.deepEqual(paid, []);
      page.removeAllListeners("dialog");
      page.once("dialog", async (d) => {
        assert.match(d.message(), /可能收费.*仅向 Gemini 和 Google 搜索发送条码.*媒介/);
        await d.dismiss();
      });
      await manual.click();
      assert.deepEqual(paid, []);
      page.once("dialog", (d) => d.accept());
      await manual.click();
      const box = page.locator(".lookup-guidance");
      await box.getByRole("heading", { name: "实物核对" }).waitFor();
      assert.equal(await box.locator("strong").innerText(), "名称");
      assert.equal(await box.locator("code").innerText(), "ABC-123");
      assert.equal(await box.locator("img").count(), 0);
      assert.equal(await box.getByRole("link").count(), 2);
      await box.getByRole("link", { name: "搜索建议" }).waitFor();
      assert.ok(
        await box.locator(".guidance-body").evaluate((el) => el.clientHeight < el.scrollHeight),
      );
      await box.locator("summary").click();
      assert.equal(await box.locator(".guidance-body").isVisible(), false);
      assert.equal(await manual.count(), 0);
      await click("核对后添加");
      await box.getByRole("heading", { name: "实物核对" }).waitFor();
      const title = page.locator("[name=title]");
      assert.equal(await title.inputValue(), "");
      const fieldBox = await title.boundingBox();
      const editor = await page.locator(".book-editor .editor-content").boundingBox();
      assert.ok(fieldBox.y >= editor.y && fieldBox.y + fieldBox.height <= editor.y + editor.height);
      assert.ok(fieldBox.x >= 0 && fieldBox.x + fieldBox.width <= 390);
      await click("关闭");
      await field("更改媒介").selectOption("game");
      assert.equal(await box.count(), 0);
      await field("更改媒介").selectOption("model_kit");
      assert.equal(await manual.count(), 0);
      await click("移除");
      await read();
      await field("藏品类别").selectOption("model_kit");
      assert.equal(await manual.count(), 0);
      await page.getByText(/未重复发送/).waitFor();
      assert.deepEqual(paid, [{ code, media: "model_kit" }]);
      assert.deepEqual(writes, []);
    },
  );

  await suite.test(
    "correcting a queued medium drops previous suggestions, aborts requests and retains the barcode",
    async (t) => {
      const { page, click, mode, field, read, manual } = await setup(t);
      const stalled = Promise.withResolvers();
      const paid = [];
      await page.route("**/api/admin/scan/lookup", async (route) => {
        const [source] = route.request().postDataJSON().sources;
        if (source === "Wikidata") await stalled.promise;
        return route.fulfill({
          json: {
            source,
            candidate: { title: "旧候选", creator: "旧署名" },
            attempts: [{ source, status: "matched" }],
          },
        });
      });
      const finish = Promise.withResolvers();
      await page.route("**/api/admin/scan/gemini", async (route) => {
        paid.push(route.request().postDataJSON());
        await finish.promise;
        return route.fulfill({ json: answer });
      });
      await click("唱片");
      await mode.selectOption("records");
      await page.getByLabel(/本轮智能补查/).check();
      const waiting = page.waitForRequest(
        (req) => req.url().endsWith("/scan/lookup") && req.postDataJSON().sources[0] === "Wikidata",
      );
      await read();
      await waiting;
      await page.locator(".scan-found").waitFor();
      await field("更改媒介").selectOption("game");
      stalled.resolve();
      assert.equal(await page.locator(".scan-found").count(), 0);
      assert.deepEqual(paid, []);
      const started = page.waitForRequest("**/api/admin/scan/gemini");
      await manual.click();
      await started;
      await field("更改媒介").selectOption("figure");
      finish.resolve();
      await field("更改媒介").selectOption("game");
      assert.equal(await manual.count(), 0);
      assert.equal(await page.locator(".lookup-guidance").count(), 0);
      assert.equal(await page.getByRole("button", { name: /重试全部/ }).count(), 0);
      await click("核对后添加");
      assert.equal(await page.locator("[name=title]").inputValue(), "");
      assert.equal(await page.locator("[name=identifier_value]").inputValue(), code);
      assert.deepEqual(paid, [{ code, media: "game" }]);
    },
  );

  await suite.test(
    "CD lookup uses the selected networks in parallel and retains the format without a match",
    async (t) => {
      const { page, click, mode, read, button } = await setup(t);
      const calls = [],
        paid = [];
      const together = Promise.withResolvers();
      await page.route("**/api/admin/scan/lookup", async (route) => {
        const body = route.request().postDataJSON();
        calls.push(body);
        if (calls.length === 2) together.resolve();
        await together.promise;
        return route.fulfill({
          json: { candidate: null, attempts: [{ source: body.sources[0], status: "missing" }] },
        });
      });
      await page.route("**/api/admin/scan/gemini", (route) => {
        paid.push(route.request().postDataJSON());
        return route.fulfill({ json: answer });
      });
      await click("唱片");
      await click("CD");
      await mode.selectOption("records");
      await page.getByLabel(/本轮智能补查/).check();
      await read();
      await page.locator(".lookup-guidance").waitFor();
      assert.deepEqual(calls.map((x) => x.sources[0]).sort(), ["Discogs", "MusicBrainz"]);
      for (const input of calls)
        assert.deepEqual(input, { cd: code, multi: true, sources: input.sources });
      assert.deepEqual(paid, [{ code, media: "vinyl", format: "cd" }]);
      await click("核对后添加");
      assert.equal(await page.locator("[name=record_format]").inputValue(), "cd");
      assert.equal(await page.locator("[name=title]").inputValue(), "");
      await click("关闭");
      assert.equal(await button("CD").getAttribute("aria-pressed"), "true");
    },
  );

  await suite.test(
    "CD without Discogs offers only MusicBrainz and resets incompatible consent",
    async (t) => {
      const { click, mode, page } = await setup(t, false);
      await click("唱片");
      await mode.selectOption("records");
      await page.getByLabel(/本轮智能补查/).check();
      await click("CD");
      assert.equal(await mode.inputValue(), "");
      assert.equal(await mode.locator('option[value="records"]').count(), 0);
      await mode.selectOption("vinyl");
      await page.getByText(/本轮仅发送.*MusicBrainz/).waitFor();
    },
  );

  await suite.test("a CD with exact structured data keeps its format on quick save", async (t) => {
    const { page, click, mode, read, db } = await setup(t);
    await page.route("**/api/admin/scan/lookup", (route) =>
      route.fulfill({
        json: {
          source: "MusicBrainz",
          candidate: { title: "松间", creator: "岛屿" },
          attempts: [{ source: "MusicBrainz", status: "matched" }],
        },
      }),
    );
    await click("唱片");
    await click("CD");
    await mode.selectOption("vinyl");
    await read();
    await click("确认添加");
    await page.getByText("待核对 · 0").waitFor();
    const item = db.prepare("SELECT media_type,extra_metadata FROM items WHERE title='松间'").get();
    assert.equal(item.media_type, "vinyl");
    assert.equal(JSON.parse(item.extra_metadata).format, "cd");
  });
});
