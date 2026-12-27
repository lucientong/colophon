import assert from "node:assert/strict";
import { test } from "node:test";
import { owner } from "./owner.mjs";

const entry = "没条码？输线索/拍照查";
const sendText = "仅查文字 · 可能收费";
const sendImage = "附图查询 · 可能收费";
const reference = "松林小屋 · 核对系列";
async function sample(page) {
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1920;
    canvas.height = 1280;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#e7dfcf";
    ctx.fillRect(0, 0, 1920, 1280);
    ctx.fillStyle = "#345047";
    ctx.fillRect(230, 170, 1460, 940);
    ctx.font = "bold 205px Georgia";
    ctx.fillStyle = "#efdeb4";
    ctx.fillText("PINE", 680, 640);
    ctx.font = "96px Georgia";
    ctx.fillText("S E T    0 1 7", 660, 848);
    return canvas.toDataURL().split(",")[1];
  });
  return { name: "not-shared.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") };
}

test("private clue review on a phone", async (t) => {
  const { origin, env, db, page, click, button, field, writes, errors } = await owner(t);
  env.GEMINI_API_KEY = "fixture";
  await page.goto(`${origin}/admin`);
  await button("扫码").waitFor();
  const calls = [];
  const photo = await sample(page);
  const choose = async () => {
    await page.locator(".clue-panel input[type=file]").setInputFiles(photo);
    await page.locator(".clue-photo img").waitFor();
  };
  const clue = field("商品线索");
  const title = page.locator("[name=title]");
  const cover = page.getByLabel(/同时存为封面/);
  const attach = page.getByLabel(/附图查询 · 最长边/);
  const result = page.getByText(reference);
  const transmitted = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/scan/clue")) transmitted.push(request.postDataJSON());
  });
  // The real guarded Worker routes handle the browser requests. Only the external service is a fixture.
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (!String(url).startsWith("https://generativelanguage.googleapis.com/"))
      throw Error("unexpected network");
    calls.push(JSON.parse(init.body));
    return Response.json({
      candidates: [
        {
          finishReason: "STOP",
          content: { parts: [{ text: reference }] },
          ...(calls.length === 2
            ? {
                groundingMetadata: {
                  webSearchQueries: ["样例"],
                  groundingChunks: [
                    {
                      web: {
                        uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/fixture",
                        title: "产品目录",
                      },
                    },
                  ],
                },
              }
            : {}),
        },
      ],
    });
  });
  await t.test(
    "short model number survives the scanner and never silently sends a selected image",
    async () => {
      await click("扫码");
      const input = field("扫描或输入条码");
      await input.fill("01765");
      await click("查询");
      await page.getByText(/条码格式或校验位有误/).waitFor();
      await page.locator(".scan-settings summary").click();
      await click("拼装模型 / 积木");
      await click(entry);
      assert.equal(await clue.inputValue(), "01765");
      assert.equal(await page.locator("[name=kit_type]").inputValue(), "plastic_model");
      await choose();
      assert.equal(await attach.isChecked(), false);
      assert.equal(await cover.isChecked(), false);
      await cover.check();
      await clue.press("Enter");
      assert.equal(writes.length, 0);
      await title.fill("手填名称");
      await page.locator("[name=notes]").fill("私人笔记");
      await click(sendText);
      await result.waitFor();
      await page.getByText(/未返回检索记录/).waitFor();
      assert.equal(await page.locator(".guidance-links a").count(), 0);
      assert.equal(await title.inputValue(), "手填名称");
      assert.deepEqual(transmitted, [{ clue: "01765" }]);
      assert.equal(calls[0].contents[0].parts.length, 1);
      assert.ok(!JSON.stringify(calls).includes("私人笔记"));
      await click("保存收藏");
      await page.getByText("已保存收藏和私密封面", { exact: true }).first().waitFor();
      const row = db
        .prepare(
          "SELECT i.visibility, i.identifier_value, p.is_public FROM items i JOIN item_images p ON i.id=p.item_id WHERE i.title='手填名称' AND p.image_type='cover'",
        )
        .get();
      assert.deepEqual({ ...row }, { visibility: "private", identifier_value: null, is_public: 0 });
      await click("关闭");
    },
  );
  await t.test(
    "photo-only lookup needs permission, uses one small JPEG and never adds a cover implicitly",
    async () => {
      await click("添加收藏");
      await click(entry);
      await choose();
      await clue.fill("4006381333931");
      await attach.check();
      assert.equal(await button(sendImage).isDisabled(), true);
      await clue.fill("");
      assert.equal(await cover.isChecked(), false);
      page.removeAllListeners("dialog");
      page.once("dialog", async (d) => {
        assert.match(d.message(), /1 张压缩图.*Gemini.*可能收费/);
        await d.dismiss();
      });
      await click(sendImage);
      assert.equal(transmitted.length, 1);
      page.on("dialog", (d) => d.accept());
      await page.waitForTimeout(1150);
      await click(sendImage);
      await result.waitFor();
      await page.getByText(/联网参考 · 1 个来源/).waitFor();
      const source = page.getByRole("link", { name: /产品目录/ });
      assert.equal(
        await source.getAttribute("href"),
        "https://vertexaisearch.cloud.google.com/grounding-api-redirect/fixture",
      );
      assert.equal(transmitted.length, 2);
      const { clue: hint, image } = transmitted[1];
      assert.equal(hint, "");
      assert.deepEqual(Object.keys(transmitted[1]).sort(), ["clue", "image"]);
      assert.ok(Buffer.from(image, "base64").length <= 512 * 1024);
      assert.equal(
        await page.evaluate(async (data) => {
          const img = new Image();
          img.src = `data:image/jpeg;base64,${data}`;
          await img.decode();
          return Math.max(img.width, img.height);
        }, image),
        960,
      );
      assert.equal(calls[1].contents[0].parts[1].inlineData.mimeType, "image/jpeg");
      assert.equal(await title.inputValue(), "");
      await title.fill("冬夜");
      await click("保存收藏");
      await page.getByText("已保存《冬夜》").first().waitFor();
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM item_images").get().n, 1);
    },
  );
  await t.test(
    "removal clears both permissions, cover failure never creates a second item",
    async () => {
      await page.setViewportSize({ width: 320, height: 680 });
      await click("添加收藏");
      await click(entry);
      await choose();
      await attach.check();
      await cover.check();
      await click("移除照片");
      await choose();
      assert.equal(await cover.isChecked(), false);
      assert.equal(await attach.isChecked(), false);
      await cover.check();
      const panel = page.locator(".editor-content");
      assert.ok(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth));
      await title.fill("晨星");
      await page.route("**/api/admin/items/*/images", (route) => route.abort());
      await click("保存收藏");
      await page
        .getByText(/收藏已保存，封面未确认/)
        .first()
        .waitFor();
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM items WHERE title='晨星'").get().n, 1);
      assert.equal(writes.filter((path) => path === "/api/admin/items").length, 3);
      assert.equal(transmitted.length, 2);
      assert.deepEqual(errors, []);
    },
  );
});
