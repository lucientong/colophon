import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";

test("album and camera decode light-on-dark labels locally and discard late reads", async (t) => {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    serviceWorkers: "block",
  });
  page.setDefaultTimeout(6000);
  const origin = "https://study.invalid";
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.context().route("**/*", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (url.origin === origin && !url.search && req.method() === "GET") {
      if (path === "/admin/scan") return route.fulfill({ path: "dist/index.html" });
      if (/^\/(seal\.svg|assets\/[\w.-]+)$/.test(path))
        return route.fulfill({ path: `dist${path}` });
      if (path === "/api/admin/session")
        return route.fulfill({
          json: { csrfToken: "sample", expiresAt: Math.floor(Date.now() / 1000) + 900 },
        });
      if (path === "/api/admin/index") return route.fulfill({ json: { items: [] } });
    }
    errors.push(req.url());
    return route.abort();
  });
  await page.goto(`${origin}/admin/scan`);
  await page.locator(".scan-mode select").selectOption("");
  const button = (name) => page.getByRole("button", { name, exact: true });
  const choose = async (name) => {
    const picker = page.waitForEvent("filechooser");
    await button("从相册识码").click();
    const png = await page.evaluate((type) => window.label(type).toDataURL().split(",")[1], name);
    await (await picker).setFiles({
      name: "fixture.png",
      mimeType: "image/png",
      buffer: Buffer.from(png, "base64"),
    });
  };
  await page.evaluate(() => {
    window.label = (type) => {
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = type === "video" ? 240 : 960;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#151515";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (type === "blank") return canvas;
      ctx.translate(320, type === "video" ? 120 : type === "side" ? 490 : 845);
      ctx.rotate(type === "side" ? Math.PI / 2 : 0.12);
      ctx.fillStyle = "#eee";
      // Synthetic EAN-13 4006381333931.
      const bits =
        "101 0001101 0100111 0101111 0111101 0001001 0110011 01010 1000010 1000010 1000010 1110100 1000010 1100110 101";
      for (const [i, bit] of [...bits.replaceAll(" ", "")].entries()) {
        if (bit === "1") ctx.fillRect(-190 + i * 4, -50, 4, 100);
      }
      return canvas;
    };
    navigator.mediaDevices.getUserMedia = async () => window.label("video").captureStream(10);
  });
  await choose("blank");
  await page.getByText(/未读到商品条码/).waitFor();
  await choose("offset");
  await page.getByText("4006381333931", { exact: true }).waitFor();
  await choose("side");
  await page.getByText(/忽略重复/).waitFor();
  await button("移除").click();
  await button("开启相机").click();
  await page.getByText("4006381333931", { exact: true }).waitFor();
  await button("关闭相机").click();
  await button("移除").click();

  // Don't allow images decoded in an expired session to repopulate the scanner.
  await page.evaluate(() => {
    const decode = window.createImageBitmap;
    window.createImageBitmap = (file) =>
      new Promise((resolve) => {
        window.finish = async () => resolve(await decode(file));
      });
  });
  await choose("offset");
  await page.waitForFunction(() => typeof window.finish === "function");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.locator("dialog[open]").waitFor({ state: "hidden" });
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await button("从相册识码").waitFor();
  await page.evaluate(() => window.finish());
  await page.getByText("待核对 · 0").waitFor();
  assert.deepEqual(errors, []);
});
