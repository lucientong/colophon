import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";

let browser;
before(async () => {
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
});
after(async () => browser?.close());
const origin = "https://study.invalid";
const copy = {
  id: "sample-100001",
  title: "云朵练习",
  media_type: "book",
  creator: "木舟",
  status: "owned",
  visibility: "private",
  release_year: null,
  original_title: null,
  region: null,
  language: null,
  edition_note: null,
  publisher_or_label: null,
  shelf_location: "东侧",
  notes: "保留原笔记",
  signer_name: null,
  signer_names: [],
  signer_editable: true,
  identifier_value: "0-306-40615-2",
  identifier_norm: "9780306406157",
  revision: 1,
};
async function open(t, width = 390, { direct = false, replay = false, initial = [copy] } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 760 }, serviceWorkers: "block" });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const items = [...initial],
    writes = [],
    keys = [],
    lookups = [],
    errors = [],
    assets = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.context().route("**/*", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (url.origin === origin && !url.search) {
      if (req.method() === "GET") {
        if (path === "/admin" || path === "/admin/scan")
          return route.fulfill({ path: "dist/index.html" });
        if (/^\/(seal\.svg|assets\/[\w.-]+)$/.test(path)) {
          assets.push(path);
          return route.fulfill({ path: `dist${path}` });
        }
        if (path === "/api/admin/session")
          return route.fulfill({
            json: { csrfToken: "sample", expiresAt: Math.floor(Date.now() / 1000) + 900 },
          });
        if (path === "/api/admin/index") return route.fulfill({ json: { items } });
      }
      if (req.method() === "POST" && req.headers()["x-csrf-token"] === "sample") {
        if (path === "/api/admin/items") {
          const input = req.postDataJSON();
          writes.push(input);
          keys.push(req.headers()["idempotency-key"]);
          if (replay && keys.length === 2)
            return route.fulfill({ status: 409, json: { error: "scan_replayed" } });
          const item = {
            ...copy,
            ...input,
            id: "sample-100002",
            identifier_norm: input.identifier_value,
          };
          items.push(item);
          if (replay && keys.length === 1) return route.abort();
          return route.fulfill({ json: { item } });
        }
        if (path === "/api/admin/scan/lookup") {
          lookups.push(req.postDataJSON());
          return route.fulfill({
            json: {
              candidate: {
                title: "纸上的海",
                creator: "佚名",
                publisher_or_label: "纸页社",
                release_year: 2020,
              },
              source: "Open Library",
            },
          });
        }
      }
    }
    errors.push(req.url());
    return route.abort();
  });
  await page.goto(direct ? `${origin}/admin/scan` : `${origin}/admin`);
  const button = (name) => page.getByRole("button", { name, exact: true });
  if (!direct) await button("扫码").click();
  const input = page.getByLabel("扫描或输入条码");
  const scan = async (value) => {
    await page.keyboard.type(value);
    await page.keyboard.press("Enter");
    await page.locator(".scanner input:focus").waitFor();
  };
  await page.locator(".scanner input:focus").waitFor();
  t.after(() => assert.deepEqual(errors, []));
  return { page, button, scan, input, items, lookups, writes, assets, keys };
}

test("20 consecutive scans retain focus, skip duplicates and never write automatically", async (t) => {
  const { page, button, scan, writes, lookups, assets } = await open(t, 320);
  await scan("9780306406158");
  await page.getByText(/校验位有误/).waitFor();
  for (let i = 0; i < 20; i++) {
    const prefix = String(490123456700 + i);
    const sum = [...prefix].reduce((total, digit, j) => total + Number(digit) * (j % 2 ? 3 : 1), 0);
    await scan(prefix + ((10 - (sum % 10)) % 10));
  }
  await page.getByText("待核对 · 20").waitFor();
  await scan("0-306-40615-2");
  await scan("9780306406157");
  await page.getByText(/忽略重复/).waitFor();
  assert.equal(await page.locator(".scanner li").count(), 21);
  assert.ok(
    await page
      .locator(".scanner .editor-content")
      .evaluate((node) => node.scrollWidth <= node.clientWidth),
  );
  await button("查看已有").click();
  await page.getByText("编辑藏品", { exact: true }).waitFor();
  await button("关闭").click();
  await button("再收一件").click();
  assert.equal(await page.locator('[name="notes"]').inputValue(), "");
  assert.equal(await page.locator('[name="title"]').inputValue(), copy.title);
  await button("关闭").click();
  await page.keyboard.press("Escape");
  await button("扫码 (21)").waitFor();
  await page.locator(".scan-open:focus").waitFor();
  assert.deepEqual(writes, []);
  assert.deepEqual(lookups, []);
  assert.equal(
    assets.some((path) => path.includes("/decode-")),
    false,
  );
});

test("opt-in ISBN lookup only fills blanks and rechecks duplicates before private save", async (t) => {
  const { page, button, scan, writes, items, lookups } = await open(t);
  await scan("9780804429573");
  await button("核对登记").click();
  assert.equal(await page.locator("dialog select").first().locator("option").count(), 7);
  await page.locator('[name="creator"]').fill("木舟");
  assert.deepEqual(lookups, []);
  await button("查询书目").click();
  await page.getByText(/来源 · Open Library/).waitFor();
  assert.deepEqual(lookups, [{ isbn: "9780804429573" }]);
  assert.equal(await page.locator('[name="creator"]').inputValue(), "木舟");
  assert.equal(await page.locator('[name="title"]').inputValue(), "纸上的海");
  items.push({
    ...copy,
    id: "sample-100003",
    identifier_value: "0-8044-2957-X",
    identifier_norm: "9780804429573",
  });
  const prompts = [];
  page.on("dialog", async (dialog) => {
    prompts.push(dialog.message());
    if (prompts.length === 1) await dialog.dismiss();
    else await dialog.accept();
  });
  await button("保存藏品").click();
  await page.locator('.book-editor button[type="submit"]:enabled').waitFor();
  assert.match(prompts[0], /已有 1 件同码藏品/);
  assert.deepEqual(writes, []);
  await button("保存藏品").click();
  await page.getByText("待核对 · 0").waitFor();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].identifier_value, "9780804429573");
  assert.equal(writes[0].visibility, undefined);
});

test("permission denied leaves keyboard scanning available", async (t) => {
  const { page, button, scan } = await open(t);
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException("Denied", "NotAllowedError");
    };
  });
  await button("开启相机").click();
  await page.getByText(/无法使用相机/).waitFor();
  await scan("96385074");
  await page.getByText("待核对 · 1").waitFor();
});

test("decode synthetic EAN-13 locally and release tracks on close and background", async (t) => {
  const { page, button, writes, lookups } = await open(t);
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 480;
      canvas.height = 180;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, 480, 180);
      ctx.fillStyle = "black";
      // EAN-13 4006381333931, with quiet zones on both sides.
      const bits =
        "101 0001101 0100111 0101111 0111101 0001001 0110011 01010 1000010 1000010 1000010 1110100 1000010 1100110 101";
      [...bits.replaceAll(" ", "")].forEach((bit, i) => {
        if (bit === "1") ctx.fillRect(50 + i * 4, 0, 4, 180);
      });
      const stream = canvas.captureStream(10);
      window.track = stream.getTracks()[0];
      return stream;
    };
  });
  await button("开启相机").click();
  await page.getByText("4006381333931", { exact: true }).waitFor();
  await button("关闭").click();
  await page.waitForFunction(() => window.track.readyState === "ended");
  await button("扫码 (1)").click();
  await button("开启相机").click();
  await page.waitForFunction(() => window.track.readyState === "live");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForFunction(() => window.track.readyState === "ended");
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await button("扫码").click();
  await page.getByText("待核对 · 0").waitFor();
  assert.deepEqual(writes, []);
  assert.deepEqual(lookups, []);
});

test("a stream granted after leaving the scanner is stopped immediately", async (t) => {
  const { page, button } = await open(t);
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = () =>
      new Promise((resolve) => {
        window.grant = () => {
          const stream = document.createElement("canvas").captureStream(10);
          window.track = stream.getTracks()[0];
          resolve(stream);
        };
      });
  });
  await button("开启相机").click();
  await page.waitForFunction(() => typeof window.grant === "function");
  await button("关闭").click();
  await page.evaluate(() => window.grant());
  await page.waitForFunction(() => window.track.readyState === "ended");
  assert.equal(await page.locator("video").count(), 0);
});

test("direct scan waits for a camera click and reuses the queued UUID after a lost response", async (t) => {
  const { page, button, scan, keys, assets, items } = await open(t, 390, {
    direct: true,
    replay: true,
  });
  assert.equal(
    assets.some((path) => path.includes("/decode-")),
    false,
  );
  assert.equal(await page.locator("video").count(), 0);
  page.on("dialog", (dialog) => dialog.accept());
  await scan("96385074");
  await button("核对登记").click();
  await page.locator('[name="title"]').fill("纸星");
  await button("保存藏品").click();
  await page.getByText(/未能确认写入结果/).waitFor();
  await button("刷新收藏").click();
  await button("再收一件").click();
  await button("保存藏品").click();
  await page.getByText(/上次扫码已登记，未重复保存/).waitFor();
  assert.equal(await button("保存藏品").count(), 0);
  assert.equal(items.length, 2);
  assert.match(keys[0], /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(keys[1], keys[0]);
  await button("刷新收藏").click();
  await button("移除").click();
  await scan("96385074");
  await button("再收一件").click();
  await button("保存藏品").click();
  await page.getByText("待核对 · 0").waitFor();
  assert.ok(keys[2] && keys[2] !== keys[0]);
  await button("关闭").click();
  await button("登记藏品").click();
  await page.locator('[name="title"]').fill("手输藏品");
  await button("保存藏品").click();
  await page.getByText("已保存《手输藏品》").waitFor();
  assert.equal(keys.length, 4);
  assert.equal(keys[3], undefined);
});

test("JAN checks show each kit's progress locally and allow another box", async (t) => {
  const jan = "4901234567894";
  const initial = ["sealed", "completed", null].map((build_status, i) => ({
    ...copy,
    media_type: "model_kit",
    id: `kit-10000${i}`,
    metadata: { build_status },
    identifier_value: jan,
    identifier_norm: jan,
  }));
  const { page, button, scan, writes, lookups } = await open(t, 390, { initial });
  await scan(jan);
  function checkRows(rows) {
    assert.equal(rows.length, 3);
    assert.match(rows[0], /未拆盒 #100000/);
    assert.match(rows[1], /已完工 #100001/);
    assert.match(rows[2], /进度未登记 #100002/);
  }
  checkRows(await page.locator(".scanner li p").allTextContents());
  await button("查看已有").first().click();
  const field = page.getByLabel("JAN 码", { exact: true });
  const rows = page.locator("#kit-matches li");
  await field.focus();
  await field.blur();
  assert.equal(await rows.count(), 2);
  assert.doesNotMatch(await page.locator("#kit-matches").innerText(), /100000/);
  await button("关闭").click();
  await page.keyboard.press("Escape");
  await button("登记藏品").click();
  await page.locator("dialog select").first().selectOption("model_kit");
  await page.locator('[name="title"]').fill("云朵练习");
  const reads = [];
  page.on("request", (req) => reads.push(req.url()));
  await field.fill("４９０-1234567894");
  await field.press("Tab");
  checkRows(await rows.allTextContents());
  await field.fill("4901234567895");
  await field.blur();
  assert.equal(await rows.count(), 0);
  await field.fill(jan);
  await field.blur();
  assert.deepEqual(reads, []);
  assert.deepEqual(lookups, []);
  await button("保存藏品").click();
  await page.locator(".book-editor:not(.scanner)").waitFor({ state: "hidden" });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].identifier_value, jan);
});

test("owner filters keep their height and native arrows during index reload", async (t) => {
  const { page } = await open(t);
  await page.keyboard.press("Escape");
  const filters = page.locator(".media-filters select");
  const bar = page.locator(".batch-bar");
  const before = await bar.boundingBox();
  const gate = Promise.withResolvers();
  await page.route("**/api/admin/index", async (route) => {
    await gate.promise;
    await route.fallback();
  });
  await page.reload();
  await page.getByText("正在读取藏品…").waitFor();
  assert.equal(await page.locator(".media-filters select:disabled").count(), 4);
  assert.equal((await bar.boundingBox()).y, before.y);
  gate.resolve();
  await page.locator(".book-entry").waitFor();
  assert.equal((await bar.boundingBox()).y, before.y);
  assert.ok(
    await filters.evaluateAll((nodes) =>
      nodes.every((node) => {
        const style = getComputedStyle(node);
        return !node.disabled && style.appearance === "auto" && style.backgroundImage === "none";
      }),
    ),
  );
});

test("automatic lookup uses only opted-in new codes, skips copies and keeps the draft private", async (t) => {
  const { page, scan, button, lookups, writes } = await open(t);
  const mode = page.locator(".scan-mode select");
  await scan("4006381333931");
  await mode.selectOption("book");
  await scan("96385074");
  await scan("9780306406157");
  await scan("9780804429573");
  await page.locator(".scan-found").waitFor();
  await scan("0-8044-2957-X");
  assert.deepEqual(lookups, [{ isbn: "9780804429573" }]);
  await page.locator(".scanner li").first().getByRole("button", { name: "核对登记" }).click();
  assert.equal(await page.locator('[name="title"]').inputValue(), "纸上的海");
  await button("关闭").click();
  assert.equal(await mode.inputValue(), "");
  assert.deepEqual(writes, []);
});

test("vinyl with ISBN digits shows distinct releases and does not preselect a pressing", async (t) => {
  const { page, scan, writes } = await open(t);
  const bodies = [];
  await page.route("**/api/admin/scan/lookup", (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        source: "MusicBrainz",
        candidate: null,
        choices: ["甲", "乙"].map((region) => ({
          title: "海上灯火",
          creator: "林风",
          region,
          edition_note: `${region}版`,
        })),
      },
    });
  });
  await page.locator(".scan-mode select").selectOption("vinyl");
  await scan("9780804429573");
  await page.locator(".scan-choices button").last().waitFor();
  assert.deepEqual(bodies, [{ vinyl: "9780804429573" }]);
  assert.equal(await page.locator(".scan-found").count(), 0);
  await page.locator(".scan-choices button").last().click();
  assert.equal(await page.locator("dialog select").first().inputValue(), "vinyl");
  assert.equal(await page.locator('[name="region"]').inputValue(), "乙");
  assert.equal(await page.locator('[name="edition_note"]').inputValue(), "乙版");
  assert.deepEqual(writes, []);
});

test("an unavailable service stops automatic lookup until re-enabled", async (t) => {
  const { page, scan, writes } = await open(t);
  let calls = 0;
  await page.route("**/api/admin/scan/lookup", (route) => {
    calls++;
    return route.fulfill({ status: 503 });
  });
  const mode = page.locator(".scan-mode select");
  await mode.selectOption("vinyl");
  await scan("4006381333931");
  await page.getByText(/已暂停自动查询/).waitFor();
  assert.equal(await mode.inputValue(), "");
  await scan("9780804429573");
  assert.equal(calls, 1);
  assert.deepEqual(writes, []);
});

test("a local list enriches matching scans only and requires per-item confirmation", async (t) => {
  const { page, scan, button, lookups, writes } = await open(t, 320);
  const row = {
    media_type: "gacha",
    identifier_value: "4006381333931",
    title: "松林来客",
    metadata: { ip: "松林", variants: [{ id: "demo", name: "晚风", secret: false, qty: 1 }] },
  };
  const load = (rows) =>
    page.locator('input[accept*="json"]').setInputFiles({
      name: "sample.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(rows)),
    });
  await scan(row.identifier_value);
  await load([row, { ...row, identifier_value: "96385074", visibility: "public" }]);
  await page.getByText(/第 2 条/).waitFor();
  assert.equal(await page.locator(".scan-found").count(), 0);
  await load([row]);
  await page.locator(".scan-found").waitFor();
  await load([{ ...row, title: "不可覆盖" }]);
  await page.getByText("松林来客", { exact: true }).waitFor();
  assert.equal(await page.locator(".scanner li").count(), 1);
  await button("核对登记").click();
  assert.equal(await page.locator("dialog select").first().inputValue(), "gacha");
  assert.equal(await page.locator("[name=ip]").inputValue(), "松林");
  assert.equal(await page.getByLabel("已收 晚风").isChecked(), true);
  assert.deepEqual(writes, []);
  page.on("dialog", (dialog) => dialog.accept());
  await button("保存藏品").click();
  await page.getByText("待核对 · 0").waitFor();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].visibility, undefined);
  assert.equal(writes[0].metadata.variants[0].name, "晚风");
  assert.deepEqual(lookups, []);
});
