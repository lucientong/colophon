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
async function open(
  t,
  width = 390,
  {
    direct = false,
    automatic = false,
    replay = false,
    initial = [copy],
    googleBooks = false,
    discogs = false,
    gemini = false,
    touch = false,
    height = 760,
  } = {},
) {
  const page = await browser.newPage({
    viewport: { width, height },
    hasTouch: touch,
    serviceWorkers: "block",
  });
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
            json: {
              csrfToken: "sample",
              googleBooks,
              gemini,
              discogs,
              expiresAt: Math.floor(Date.now() / 1000) + 900,
            },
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
    if (touch) await input.tap();
    await page.keyboard.type(value);
    await page.keyboard.press("Enter");
    if (!touch) await page.locator(".scanner input:focus").waitFor();
  };
  await input.waitFor();
  if (!automatic) await page.locator(".scan-mode select").selectOption("");
  if (!touch) await page.locator(".scanner input:focus").waitFor();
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
  await button("核对后添加").click();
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
  await button("保存收藏").click();
  await page.locator('.book-editor button[type="submit"]:enabled').waitFor();
  assert.match(prompts[0], /已经收过 1 件同码藏品/);
  assert.deepEqual(writes, []);
  await button("保存收藏").click();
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
  await page.getByText("待核对 · 1").waitFor();
  await page.getByText("4006381333931", { exact: true }).waitFor();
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
  await page.getByLabel("藏品类别").selectOption("book");
  await button("核对后添加").click();
  await page.locator('[name="title"]').fill("纸星");
  await button("保存收藏").click();
  await page.getByText(/未能确认写入结果/).waitFor();
  await button("刷新收藏").click();
  await button("再收一件").click();
  await button("保存收藏").click();
  await page.getByText(/上次扫码已添加，未重复保存/).waitFor();
  assert.equal(await button("保存收藏").count(), 0);
  assert.equal(items.length, 2);
  assert.match(keys[0], /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(keys[1], keys[0]);
  await button("刷新收藏").click();
  await button("移除").click();
  await scan("96385074");
  await button("再收一件").click();
  await button("保存收藏").click();
  await page.getByText("待核对 · 0").waitFor();
  assert.ok(keys[2] && keys[2] !== keys[0]);
  await button("关闭").click();
  await button("添加收藏").click();
  await page.locator('[name="title"]').fill("手输藏品");
  await button("保存收藏").click();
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
    assert.match(rows[2], /进度未记录 #100002/);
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
  await button("添加收藏").click();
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
  await button("保存收藏").click();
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
  assert.equal(await page.locator(".scanner li").first().getByLabel("藏品类别").inputValue(), "");
  await scan("9780306406157");
  await scan("9780804429573");
  await page.locator(".scan-found").waitFor();
  await scan("0-8044-2957-X");
  assert.deepEqual(lookups, [{ isbn: "9780804429573" }]);
  await page.locator(".scanner li").first().getByRole("button", { name: "核对后添加" }).click();
  assert.equal(await page.locator('[name="title"]').inputValue(), "纸上的海");
  await button("关闭").click();
  assert.equal(await mode.inputValue(), "book");
  await button("关闭").click();
  await button("扫码 (4)").click();
  assert.equal(await mode.inputValue(), "");
  assert.deepEqual(lookups, [{ isbn: "9780804429573" }]);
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
  await page.locator(".scan-choices summary").click();
  assert.deepEqual(bodies, [{ vinyl: "9780804429573" }]);
  assert.equal(await page.locator(".scan-found b").innerText(), "海上灯火");
  assert.equal(await page.getByLabel(/选择添加/).count(), 0);
  assert.equal(await page.getByRole("button", { name: "确认添加", exact: true }).count(), 0);
  await page.locator(".scan-choices button").last().click();
  assert.equal(await page.locator("dialog select").first().inputValue(), "vinyl");
  assert.equal(await page.locator('[name="region"]').inputValue(), "乙");
  assert.equal(await page.locator('[name="edition_note"]').inputValue(), "乙版");
  assert.deepEqual(writes, []);
});

test("a failed lookup is retryable and does not interrupt the rest of the queue", async (t) => {
  const { page, scan, writes } = await open(t);
  const calls = [];
  await page.route("**/api/admin/scan/lookup", (route) => {
    calls.push(route.request().postDataJSON().vinyl);
    if (calls.length === 1) return route.fulfill({ status: 503 });
    return route.fulfill({ json: { source: "MusicBrainz", candidate: { title: "云岭" } } });
  });
  const mode = page.locator(".scan-mode select");
  await mode.selectOption("vinyl");
  await scan("4006381333931");
  await page.getByText("查询未完成").waitFor();
  assert.equal(await mode.inputValue(), "vinyl");
  await scan("9780804429573");
  await page.getByText("云岭", { exact: true }).waitFor();
  page.on("dialog", (d) => d.accept());
  await page.getByRole("button", { name: /重试全部失败项/ }).click();
  await page.getByText("云岭", { exact: true }).nth(1).waitFor();
  assert.deepEqual(calls, ["4006381333931", "9780804429573", "4006381333931"]);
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
  assert.equal(await page.getByLabel(/选择添加/).count(), 0);
  assert.equal(await page.getByRole("button", { name: "确认添加", exact: true }).count(), 0);
  await load([row]);
  await page.locator(".scan-found").waitFor();
  await load([{ ...row, title: "不可覆盖" }]);
  await page.getByText("松林来客", { exact: true }).waitFor();
  assert.equal(await page.locator(".scanner li").count(), 1);
  await button("核对后添加").click();
  assert.equal(await page.locator("dialog select").first().inputValue(), "gacha");
  assert.equal(await page.locator("[name=ip]").inputValue(), "松林");
  assert.equal(await page.getByLabel("已收 晚风").isChecked(), true);
  assert.deepEqual(writes, []);
  page.on("dialog", (dialog) => dialog.accept());
  await button("保存收藏").click();
  await page.getByText("待核对 · 0").waitFor();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].visibility, undefined);
  assert.equal(writes[0].metadata.variants[0].name, "晚风");
  assert.deepEqual(lookups, []);
});

test("a vinyl name preference stays editable and never replaces a manually entered name", async (t) => {
  const artist_id = "musicbrainz:12345678-9abc-4000-8000-123456789abc";
  const { page, scan, button, writes } = await open(t, 320, {
    initial: [
      {
        ...copy,
        media_type: "vinyl",
        creator: "夜舟",
        metadata: { artist_id, artist_credit: "Night-Jar", artist_aliases: "墨夜" },
      },
    ],
  });
  await page.route("**/api/admin/scan/lookup", (route) =>
    route.fulfill({
      json: {
        source: "MusicBrainz",
        candidate: { title: "另一片海", creator: "NIGHT JAR", artist_id },
      },
    }),
  );
  await scan("4006381333931");
  await page.getByLabel("藏品类别").selectOption("vinyl");
  await button("核对后添加").click();
  await button("查询黑胶").click();
  await page.getByText("原署名 · NIGHT JAR").waitFor();
  const name = page.locator('[name="creator"]');
  assert.equal(await name.inputValue(), "夜舟");
  await page.locator(".artist-fields summary").click();
  assert.equal(await page.locator('[name="artist_aliases"]').inputValue(), "墨夜");
  assert.equal(await page.locator('[name="artist_id"]').inputValue(), artist_id);
  assert.ok(
    await page
      .locator(".book-editor .editor-content")
      .evaluate((node) => node.scrollWidth <= node.clientWidth),
  );
  await name.fill("手动名称");
  await button("查询黑胶").click();
  await button("查询黑胶").waitFor();
  assert.equal(await name.inputValue(), "手动名称");
  page.on("dialog", (d) => d.accept());
  await button("保存收藏").click();
  await page.getByText("待核对 · 0").waitFor();
  assert.equal(writes[0].creator, "手动名称");
  assert.equal(writes[0].metadata.artist_credit, "NIGHT JAR");
  assert.equal(writes[0].metadata.artist_id, artist_id);
  assert.equal(writes[0].metadata.discogs_id, "");
});

test("multi-source book selection retains the chosen source and medium", async (t) => {
  const { page, scan, writes } = await open(t, 390);
  const bodies = [];
  await page.route("**/api/admin/scan/lookup", (route) => {
    const body = route.request().postDataJSON();
    bodies.push(body);
    const [source] = body.sources;
    return route.fulfill({
      json: {
        source,
        candidate: { title: source === "Wikidata" ? "雲海" : "云海" },
        attempts: [{ source, status: "matched" }],
      },
    });
  });
  await page.locator(".scan-mode select").selectOption("books");
  await scan("9780804429573");
  await page.locator(".scan-choices summary").click();
  await page.locator(".scan-choices button").filter({ hasText: "Wikidata" }).click();
  await page.getByText(/扫码 · 9780804429573 · Wikidata/).waitFor();
  assert.equal(await page.locator("dialog select").first().inputValue(), "book");
  assert.equal(await page.locator("[name=title]").inputValue(), "雲海");
  assert.deepEqual(
    bodies.sort((a, b) => a.sources[0].localeCompare(b.sources[0])),
    [
      { isbn: "9780804429573", multi: true, sources: ["Open Library"] },
      { isbn: "9780804429573", multi: true, sources: ["Wikidata"] },
    ],
  );
  assert.deepEqual(writes, []);
});
test("private catalog opt-in restores only a preference and reuses a series across scans", async (t) => {
  const { page, button, scan, lookups, writes } = await open(t, 320, { direct: true, initial: [] });
  const row = {
    media_type: "gacha",
    identifier_value: "4006381333931",
    title: "风筝",
    metadata: { variants: [{ name: "春风", secret: false, qty: 2, id: "local" }] },
  };
  let snapshot = { version: "", rows: [] };
  const puts = [];
  await page.route("**/api/admin/scan/catalog", (route) => {
    const request = route.request();
    if (request.method() === "PUT") {
      puts.push([request.headers()["x-csrf-token"], request.postDataJSON()]);
      snapshot = { version: "a".repeat(32), rows: request.postDataJSON().rows };
    }
    return route.fulfill({ json: snapshot });
  });
  await button("启用私有资料库").click();
  await button("添加资料").waitFor();
  page.on("dialog", (d) => d.accept());
  await page.getByLabel("选择私有资料库文件").setInputFiles({
    name: "demo.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify([row])),
  });
  await page.getByText("1 条", { exact: true }).waitFor();
  assert.equal(puts.length, 1);
  assert.equal(puts[0][0], "sample");
  assert.equal(puts[0][1].rows[0].metadata.variants[0].qty, 0);
  await page.reload();
  await page.getByText("1 条", { exact: true }).waitFor();
  assert.doesNotMatch(
    await page.evaluate(() => JSON.stringify(localStorage)),
    /风筝|4006381333931/,
  );
  await page.locator(".scan-mode select").first().selectOption("product");
  await scan(row.identifier_value);
  await page.getByText("风筝", { exact: true }).waitFor();
  assert.equal(
    await page
      .locator(".scanner .editor-content")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
    true,
  );
  await button("核对后添加").click();
  await page.getByText("常规 0/1 · 隐藏 0/0 · 合计 0 件").waitFor();
  await page.getByLabel("已收 春风").check();
  await button("保存收藏").click();
  await page.getByText("待核对 · 0").waitFor();
  await scan(row.identifier_value);
  await button("更新已收款式").click();
  await button("增加 春风").click();
  await page.getByText("常规 1/1 · 隐藏 0/0 · 合计 2 件").waitFor();
  assert.equal(writes.length, 1);
  assert.deepEqual(lookups, []);
});

test("a partial series can add only missing variants without inflating quantities", async (t) => {
  const a = { name: "春风", id: "one", secret: false, qty: 3 };
  const book = { ...copy, media_type: "gacha", metadata: { variants: [a] } };
  const { page, scan, button, writes } = await open(t, 390, { initial: [book] });
  await scan(book.identifier_value);
  await page.getByLabel("选择清单文件").setInputFiles({
    name: "list.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify([
        {
          media_type: "gacha",
          title: book.title,
          identifier_value: book.identifier_value,
          metadata: {
            variants: [
              { ...a, qty: 9 },
              { ...a, name: "夏雨", id: "two", secret: true },
            ],
          },
        },
      ]),
    ),
  });
  await page.getByText(/已载入 1 条/).waitFor();
  await button("更新已收款式").click();
  await page.getByText("同码资料里另有 1 个款名").click();
  await button("补入这些款式").click();
  await page.getByText("常规 1/1 · 隐藏 0/1 · 合计 3 件").waitFor();
  assert.equal(await page.getByLabel("已收 夏雨").isChecked(), false);
  assert.deepEqual(writes, []);
});

test("a product scan keeps the owner's category and reports a verified title only", async (t) => {
  const { page, scan, button, writes } = await open(t, 390);
  const requests = [];
  await page.route("**/api/admin/scan/product", (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        source: "UPCitemdb",
        candidate: { title: "晴空", source: "UPCitemdb" },
        attempts: [{ source: "UPCitemdb", status: "matched" }],
      },
    });
  });
  const select = page.locator(".scan-mode select");
  await select.selectOption("product");
  await button("游戏").click();
  assert.equal(await select.inputValue(), "product");
  await scan("4006381333931");
  await page.getByText("UPCitemdb 同码").waitFor();
  await button("核对后添加").click();
  assert.equal(await page.locator("dialog select").first().inputValue(), "game");
  assert.equal(await page.locator("[name=title]").inputValue(), "晴空");
  assert.deepEqual(requests, [{ code: "4006381333931" }]);
  assert.deepEqual(writes, []);
});

test("review agrees on title, leaves conflicts blank and undoes only untouched fields", async (t) => {
  const { page, button, scan, writes } = await open(t, 390, { googleBooks: true });
  const requests = [];
  await page.route("**/api/admin/scan/lookup", (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        source: "Open Library",
        candidate: null,
        choices: [
          {
            source: "Open Library",
            title: "无声的海",
            creator: "木舟",
            release_year: 2019,
            publisher_or_label: "短波社",
          },
          {
            source: "Wikidata",
            title: "无声的海",
            creator: "木舟",
            release_year: 2021,
            publisher_or_label: "短波社",
          },
          {
            source: "Google Books",
            title: "无声之海",
            creator: "远山",
            weak: true,
            sourceUrl: "https://books.google.com/books?id=sample",
          },
        ],
      },
    });
  });
  await scan("9780804429573");
  await button("核对后添加").click();
  await page.locator(".lookup-providers summary").click();
  for (const name of ["Google Books", "Wikidata"])
    await page.getByLabel(name, { exact: true }).check();
  await button("查询书目").click();
  await button("撤销补全").waitFor();
  assert.deepEqual(requests, [
    { isbn: "9780804429573", multi: true, sources: ["Open Library", "Wikidata", "Google Books"] },
  ]);
  const input = (name) => page.locator(`[name="${name}"]`);
  assert.equal(await input("title").inputValue(), "无声的海");
  assert.equal(await input("release_year").inputValue(), "");
  await button("2021 · Wikidata").click();
  assert.equal(await input("release_year").inputValue(), "2021");
  await button("还原出版年").click();
  assert.equal(await input("release_year").inputValue(), "");
  await button("精装").click();
  await input("creator").fill("馆主手填");
  await page.locator(".lookup-sources summary").click();
  assert.equal(
    await page.locator(".lookup-sources a").last().getAttribute("href"),
    "https://books.google.com/books?id=sample",
  );
  await button("撤销补全").click();
  assert.equal(await input("title").inputValue(), "");
  assert.equal(await input("publisher_or_label").inputValue(), "");
  assert.equal(await input("creator").inputValue(), "馆主手填");
  assert.equal(await input("edition_note").inputValue(), "精装");
  assert.ok(
    await page.locator("dialog .editor-content").evaluate((el) => el.scrollWidth <= el.clientWidth),
  );
  assert.deepEqual(writes, []);
});

test("queued vinyl offers physical fields only as choices and preserves artist edits", async (t) => {
  const { page, scan, button } = await open(t, 320);
  await page.route("**/api/admin/scan/lookup", (route) =>
    route.fulfill({
      json: {
        candidate: null,
        source: "MusicBrainz",
        choices: ["甲", "乙"].map((region) => ({
          title: "早春",
          creator: "北风",
          region,
          edition_note: `${region}版`,
          release_year: 2010,
        })),
      },
    }),
  );
  await page.locator(".scan-mode select").selectOption("vinyl");
  await scan("4006381333931");
  await page.locator(".scan-choices summary").waitFor();
  await button("核对后添加").click();
  assert.equal(await page.locator('[name="title"]').inputValue(), "早春");
  for (const field of ["edition_note", "region", "release_year"])
    assert.equal(await page.locator(`[name="${field}"]`).inputValue(), "");
  await button("乙 · MusicBrainz").click();
  assert.equal(await page.locator('[name="region"]').inputValue(), "乙");
  await page.locator('[name="creator"]').fill("北风乐队");
  await button("撤销补全").click();
  assert.equal(await page.locator('[name="region"]').inputValue(), "");
  assert.equal(await page.locator('[name="creator"]').inputValue(), "北风乐队");
});

test("media lock works locally, including ambiguous audio ISBNs, without enabling external requests", async (t) => {
  const { page, button, scan, lookups } = await open(t, 390);
  await button("唱片").click();
  const prefix = "978788000123";
  const sum = Array.from(prefix).reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
  await scan(prefix + ((10 - (sum % 10)) % 10));
  await page.getByText(/可能为黑胶/).waitFor();
  assert.equal(await page.locator(".scan-mode option[value=books]").count(), 0);
  await button("核对后添加").click();
  assert.equal(await page.locator("dialog select").first().inputValue(), "vinyl");
  await button("关闭").click();
  await button("唱片").waitFor();
  assert.equal(await button("黑胶").getAttribute("aria-pressed"), "true");
  assert.equal(await button("唱片").getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator(".scan-mode select").inputValue(), "");
  assert.deepEqual(lookups, []);
});

test("retry sends only the failed provider and preserves a previous result", async (t) => {
  const { page, scan, writes } = await open(t, 390, { googleBooks: true });
  const sent = [];
  await page.route("**/api/admin/scan/lookup", (route) => {
    const body = route.request().postDataJSON();
    const [source] = body.sources;
    const retried = sent.some((req) => req.sources[0] === source);
    sent.push(body);
    return route.fulfill({
      json:
        source === "Google Books"
          ? {
              source,
              candidate: {
                title: "林中",
                creator: "初夏",
                publisher_or_label: "纸页社",
                release_year: 2020,
              },
              attempts: [{ source, status: "matched" }],
            }
          : {
              candidate: null,
              attempts: [
                { source, status: source === "Wikidata" && !retried ? "timeout" : "missing" },
              ],
            },
    });
  });
  await page.locator(".scan-mode select").selectOption("booksGoogle");
  await scan("9780804429573");
  await page.getByText(/Wikidata 超时/).waitFor();
  await page.getByRole("button", { name: "确认添加", exact: true }).waitFor();
  page.on("dialog", (d) => d.accept());
  await page.getByRole("button", { name: /重试全部失败项/ }).click();
  await page.getByText(/Wikidata 无匹配/).waitFor();
  await page.getByRole("button", { name: "确认添加", exact: true }).waitFor();
  assert.equal(await page.locator(".scan-found b").innerText(), "林中");
  assert.deepEqual(
    sent
      .slice(0, 3)
      .map((body) => body.sources[0])
      .sort(),
    ["Google Books", "Open Library", "Wikidata"],
  );
  assert.deepEqual(sent.slice(3), [{ isbn: "9780804429573", multi: true, sources: ["Wikidata"] }]);
  assert.equal(writes.length, 0);
});

test("batch saves only selected clean drafts after confirmation and skips a concurrent copy", async (t) => {
  const { page, scan, writes, keys, items } = await open(t, 320, { initial: [] });
  await page.locator(".scan-mode select").selectOption("book");
  await scan("9780804429573");
  await scan("9780306406157");
  await page
    .getByLabel(/选择添加/)
    .nth(1)
    .waitFor();
  await page.getByLabel(/全选可添加项/).check();
  const confirm = page.getByRole("button", { name: /批量添加/ });
  assert.ok(
    await page
      .locator(".scanner .editor-content")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  );
  page.once("dialog", (d) => d.dismiss());
  await confirm.click();
  assert.equal(writes.length, 0);
  items.push(copy);
  page.once("dialog", (d) => d.accept());
  await confirm.click();
  await page.getByText(/已加入私密收藏 1 件/).waitFor();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].identifier_value, "9780804429573");
  assert.equal(writes[0].visibility, undefined);
  assert.ok(keys[0]);
  await page.getByText("待核对 · 1").waitFor();
  await page.getByRole("button", { name: "查看已有" }).waitFor();
});

test("switching back to local cancels a lookup until explicitly retried", async (t) => {
  const { page, scan, writes } = await open(t, 390);
  const mode = page.locator(".scan-mode select");
  let count = 0;
  await page.route("**/api/admin/scan/lookup", (route) => {
    count++;
    if (count === 1) return;
    return route.fulfill({
      json: { source: "Open Library", candidate: { title: "山海之间", creator: "白露" } },
    });
  });
  await mode.selectOption("book");
  const started = page.waitForRequest("**/api/admin/scan/lookup");
  await scan("9780804429573");
  await started;
  await mode.selectOption("");
  await page.getByText(/查询已中断/).waitFor();
  const retry = page.getByRole("button", { name: /重试全部失败项/ });
  page.once("dialog", (d) => d.dismiss());
  await retry.click();
  assert.equal(count, 1);
  page.once("dialog", (d) => d.accept());
  await retry.click();
  await page.getByText("山海之间", { exact: true }).waitFor();
  assert.equal(count, 2);
  assert.equal(await mode.inputValue(), "");
  assert.deepEqual(writes, []);
});

test("touch layout keeps camera, album, entry and compact media in the first viewport without input focus", async (t) => {
  for (const [width, height] of [
    [320, 640],
    [390, 844],
  ]) {
    const { page, scan, input, button, lookups } = await open(t, width, { touch: true, height });
    const area = page.locator(".scanner .editor-content");
    const box = await area.boundingBox();
    assert.equal(await area.evaluate((el) => el.scrollTop), 0);
    assert.equal(await input.evaluate((el) => document.activeElement === el), false);
    const lock = await page.locator(".scan-lock").boundingBox();
    assert.ok(lock.height <= 100);
    assert.ok(await button("拼装模型 / 积木").evaluate((el) => el.scrollWidth <= el.clientWidth));
    for (const item of [button("开启相机"), button("从相册识码"), input]) {
      const b = await item.boundingBox();
      assert.ok(b.y >= box.y && b.y + b.height <= lock.y && b.y + b.height <= box.y + box.height);
    }
    await button("游戏").tap();
    assert.equal(await input.evaluate((el) => document.activeElement === el), false);
    await scan("4901234567894");
    assert.equal(await input.evaluate((el) => document.activeElement === el), false);
    assert.equal(
      await area.evaluate((el) => el.scrollWidth),
      await area.evaluate((el) => el.clientWidth),
    );
    assert.deepEqual(lookups, []);
  }
});

test("an unknown JAN stays unclassified both locally and after an empty product lookup", async (t) => {
  const { page, scan, button, writes, lookups } = await open(t, 390, { touch: true, height: 844 });
  const requests = [];
  await page.route("**/api/admin/scan/product", (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({
      json: { candidate: null, attempts: [{ source: "UPCitemdb", status: "missing" }] },
    });
  });
  const mode = page.locator(".scan-mode select");
  for (const source of ["", "product"]) {
    await mode.selectOption(source);
    await scan("4901234567894");
    if (source) await page.getByText(/UPCitemdb 无匹配/).waitFor();
    const category = page.getByLabel("藏品类别");
    assert.equal(await category.inputValue(), "");
    assert.equal(await button("核对后添加").isDisabled(), true);
    await category.selectOption("model_kit");
    await button("核对后添加").click();
    assert.equal(await page.locator("dialog select").first().inputValue(), "model_kit");
    await button("关闭").click();
    await page.getByText("待核对 · 1").waitFor();
    assert.equal(await mode.inputValue(), source);
    await button("移除").click();
  }
  assert.deepEqual(requests, [{ code: "4901234567894" }]);
  assert.deepEqual(lookups, []);
  assert.deepEqual(writes, []);
});

test("UPCitemdb names including multiple choices require a deliberate category", async (t) => {
  const { page, scan, button, writes } = await open(t, 390);
  let multiple = false;
  await page.route("**/api/admin/scan/product", (route) =>
    route.fulfill({
      json: {
        source: "UPCitemdb",
        attempts: [{ source: "UPCitemdb", status: "matched" }],
        ...(multiple
          ? { candidate: null, choices: [{ title: "青山" }, { title: "绿水" }] }
          : { candidate: { title: "青山" } }),
      },
    }),
  );
  const mode = page.locator(".scan-mode select");
  await mode.selectOption("product");
  for (const several of [false, true]) {
    multiple = several;
    await scan("4901234567894");
    await page.getByText(/UPCitemdb 同码/).waitFor();
    assert.equal(await button("核对后添加").isDisabled(), true);
    assert.equal(await page.locator(".scan-choices").count(), 0);
    assert.equal(
      await page
        .locator(".scan-found")
        .getByText(/其他|盲盒/)
        .count(),
      0,
    );
    await page.getByLabel("藏品类别").selectOption("game");
    if (several) {
      await page.locator(".scan-choices summary").click();
      await page.locator(".scan-choices button").first().click();
    } else await button("核对后添加").click();
    assert.equal(await page.locator("dialog select").first().inputValue(), "game");
    assert.equal(await page.locator("[name=title]").inputValue(), "青山");
    await button("关闭").click();
    await button("移除").click();
  }
  assert.deepEqual(writes, []);
});

test("one verified draft needs explicit confirmation and keeps this round's mode after saving", async (t) => {
  const { page, scan, button, writes, lookups } = await open(t, 390, { touch: true, height: 844 });
  const mode = page.locator(".scan-mode select");
  await button("书籍").tap();
  await mode.selectOption("book");
  await scan("9780804429573");
  const confirm = button("确认添加");
  await confirm.waitFor();
  const rect = await confirm.boundingBox();
  const area = await page.locator(".scanner .editor-content").boundingBox();
  assert.ok(rect.y + rect.height <= area.y + area.height);
  assert.match(await page.locator(".scan-found").innerText(), /纸页社.*2020/);
  assert.equal(writes.length, 0);
  page.once("dialog", (d) => d.dismiss());
  await confirm.click();
  assert.equal(writes.length, 0);
  page.once("dialog", (d) => d.accept());
  await confirm.click();
  await page.getByText(/已加入私密收藏 1 件/).waitFor();
  assert.deepEqual(lookups, [{ isbn: "9780804429573" }]);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].visibility, undefined);
  assert.equal(await mode.inputValue(), "book");
  assert.equal(await button("书籍").getAttribute("aria-pressed"), "true");
  await button("唱片").tap();
  assert.equal(await mode.inputValue(), "");
});

test("Discogs streams an early result and a late conflicting source cannot write an edition", async (t) => {
  const { page, scan, writes, button } = await open(t, 390, { discogs: true });
  const gate = Promise.withResolvers();
  const sent = [];
  await page.route("**/api/admin/scan/lookup", async (route) => {
    const { vinyl, sources } = route.request().postDataJSON();
    assert.equal(vinyl, "4006381333931");
    assert.equal(sources.length, 1);
    const [source] = sources;
    sent.push(source);
    if (source === "MusicBrainz") await gate.promise;
    const candidate =
      source === "Discogs"
        ? { title: "海风", creator: "海鸥", sourceUrl: "https://www.discogs.com/release/123" }
        : source === "MusicBrainz"
          ? { title: "山风", creator: "海鸥" }
          : null;
    return route.fulfill({
      json: {
        candidate,
        source,
        attempts: [{ source, status: candidate ? "matched" : "missing" }],
      },
    });
  });
  await page.locator(".scan-mode select").selectOption("records");
  await scan("4006381333931");
  await page.getByText("海风", { exact: true }).waitFor();
  await page.getByText(/Wikidata 无匹配/).waitFor();
  await page.getByText(/MusicBrainz 查询中/).waitFor();
  assert.deepEqual(sent.sort(), ["Discogs", "MusicBrainz", "Wikidata"]);
  assert.equal(
    await page.locator(".discogs-lookup").getAttribute("href"),
    "https://www.discogs.com/release/123",
  );
  assert.equal(await button("确认添加").count(), 0);
  gate.resolve();
  await page.getByText(/MusicBrainz 同码/).waitFor();
  await button("核对后添加").click();
  assert.equal(await page.locator("[name=title]").inputValue(), "");
  await button("海风 · Discogs").click();
  assert.equal(await page.locator("[name=title]").inputValue(), "海风");
  assert.deepEqual(writes, []);
});

test("a partial lookup keeps verified fields and only retries the interrupted source", async (t) => {
  const { page, scan, writes } = await open(t);
  const calls = [];
  await page.route("**/api/admin/scan/lookup", (route) => {
    const [source] = route.request().postDataJSON().sources;
    const first = !calls.includes(source);
    calls.push(source);
    if (source === "Wikidata" && first) return;
    const candidate =
      source === "Open Library"
        ? { title: "潮声", creator: "木舟" }
        : { title: "潮声", publisher_or_label: "南岸社" };
    return route.fulfill({
      json: { source, candidate, attempts: [{ source, status: "matched" }] },
    });
  });
  const mode = page.locator(".scan-mode select");
  await mode.selectOption("books");
  await scan("9780804429573");
  await page.getByText("潮声", { exact: true }).waitFor();
  await mode.selectOption("");
  await page.getByText(/查询已中断/).waitFor();
  assert.equal(await page.getByRole("button", { name: "确认添加", exact: true }).count(), 0);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: /重试全部失败项/ }).click();
  await page
    .locator(".scan-found")
    .getByText(/木舟.*南岸社/)
    .waitFor();
  assert.deepEqual(calls.sort(), ["Open Library", "Wikidata", "Wikidata"]);
  assert.deepEqual(writes, []);
});

test("Gemini is opt-in, skips existing or complete scans, and stays out of bulk retry and inputs", async (t) => {
  const { page, button, scan, writes } = await open(t, 390, { gemini: true });
  const mode = page.locator(".scan-mode select");
  const smart = page.getByLabel(/本轮智能补查/);
  const paid = [];
  await page.route("**/api/admin/scan/lookup", (route) => {
    const {
      isbn,
      sources: [source],
    } = route.request().postDataJSON();
    const candidate =
      isbn === "9780804429573" && source === "Open Library"
        ? { title: "纸上的海", creator: "木舟", publisher_or_label: "潮声社", release_year: 2022 }
        : null;
    return route.fulfill({
      json: {
        source,
        candidate,
        attempts: [{ source, status: candidate ? "matched" : "missing" }],
      },
    });
  });
  await page.route("**/api/admin/scan/gemini", (route) => {
    paid.push(route.request().postDataJSON());
    assert.equal(route.request().headers()["x-csrf-token"], "sample");
    return route.fulfill({
      json: { candidate: null, attempts: [{ source: "Gemini", status: "timeout" }] },
    });
  });
  await mode.selectOption("books");
  assert.equal(await smart.isChecked(), false);
  await smart.check();
  await scan("9780306406157");
  await scan("9780804429573");
  await button("确认添加").waitFor();
  assert.deepEqual(paid, []);
  await scan("9780140328721");
  await page.getByText(/Gemini 超时/).waitFor();
  assert.deepEqual(paid, [{ code: "9780140328721", media: "book" }]);
  assert.equal(await page.getByRole("button", { name: /重试全部失败项/ }).count(), 0);
  await page.locator(".scanner li").first().getByRole("button", { name: "核对后添加" }).click();
  assert.equal(await page.locator("[name=title]").inputValue(), "");
  await button("关闭").click();
  assert.equal(await smart.isChecked(), true);
  await button("关闭").click();
  await button("扫码 (3)").click();
  await mode.selectOption("books");
  assert.equal(await smart.isChecked(), false);
  assert.deepEqual(writes, []);
});

test("withdrawing consent during a slow product search cancels paid fallback even after re-enabling", async (t) => {
  const { page, button, scan, writes } = await open(t, 390, { gemini: true });
  const smart = page.getByLabel(/本轮智能补查/);
  const gate = Promise.withResolvers();
  await page.route("**/api/admin/scan/product", async (route) => {
    await gate.promise;
    return route.fulfill({
      json: { candidate: null, attempts: [{ source: "UPCitemdb", status: "missing" }] },
    });
  });
  await page.locator(".scan-mode select").selectOption("product");
  assert.equal(await smart.count(), 0);
  await button("游戏").click();
  await smart.check();
  const started = page.waitForRequest("**/api/admin/scan/product");
  await scan("4006381333931");
  await started;
  await smart.uncheck();
  await smart.check();
  gate.resolve();
  await page.getByText(/UPCitemdb 无匹配/).waitFor();
  await button("核对后添加").click();
  assert.equal(await page.locator("[name=title]").inputValue(), "");
  assert.deepEqual(writes, []);
});

test("an optional Gemini reference stays visible for review but never populates the form or triggers another paid call", async (t) => {
  const { page, button, scan, writes } = await open(t, 390, {
    gemini: true,
    touch: true,
    height: 844,
  });
  const paid = [];
  const guidance = {
    text: "可能是《潮汐花园》模型，尚未核实完整条码。请比对盒侧比例与厂商。",
    searchEntry: '<a href="https://www.google.com/search?q=sample">搜索建议</a>',
    links: [
      {
        url: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/sample",
        label: "样例模型目录",
      },
    ],
  };
  let free = 0;
  await page.route("**/api/admin/scan/product", (route) =>
    route.fulfill({
      json: {
        candidate: null,
        attempts: [{ source: "UPCitemdb", status: free++ === 0 ? "timeout" : "missing" }],
      },
    }),
  );
  await page.route("**/api/admin/scan/gemini", (route) => {
    paid.push(route.request().postDataJSON());
    return route.fulfill({
      json: { candidate: null, attempts: [{ source: "Gemini", status: "weak" }], guidance },
    });
  });
  await button("拼装模型 / 积木").tap();
  await page.locator(".scan-mode select").selectOption("product");
  await page.getByLabel(/本轮智能补查/).check();
  await scan("4901234567894");
  await page.getByText(guidance.text).waitFor();
  assert.equal(
    await page.getByRole("link", { name: "搜索建议" }).getAttribute("href"),
    "https://www.google.com/search?q=sample",
  );
  assert.equal(await page.locator(".scan-found").count(), 0);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: /重试全部失败项/ }).click();
  await page.getByText(/UPCitemdb 无匹配/).waitFor();
  assert.equal(await page.getByText(guidance.text).count(), 1);
  await button("核对后添加").click();
  await page.getByText(guidance.text).waitFor();
  assert.equal(await page.locator("[name=title]").inputValue(), "");
  assert.deepEqual(paid, [{ code: "4901234567894", media: "model_kit" }]);
  assert.deepEqual(writes, []);
});

test("a structured draft can be confirmed while optional Gemini reference is still pending", async (t) => {
  const { page, button, scan, writes } = await open(t, 390, { gemini: true });
  const gate = Promise.withResolvers();
  await page.route("**/api/admin/scan/lookup", (route) => {
    const [source] = route.request().postDataJSON().sources;
    const candidate = source === "Wikidata" ? { title: "潮汐花园", creator: "潮声" } : null;
    return route.fulfill({
      json: {
        source,
        candidate,
        attempts: [{ source, status: candidate ? "matched" : "missing" }],
      },
    });
  });
  await page.route("**/api/admin/scan/gemini", (route) => gate.resolve(route));
  await page.locator(".scan-mode select").selectOption("books");
  await page.getByLabel(/本轮智能补查/).check();
  await scan("9780804429573");
  await page.getByText(/Gemini 查询中/).waitFor();
  const route = await gate.promise;
  page.once("dialog", (d) => d.accept());
  await button("确认添加").click();
  await page.getByText(/已加入私密收藏 1 件/).waitFor();
  await route.fulfill({
    json: { candidate: null, attempts: [{ source: "Gemini", status: "timeout" }] },
  });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].title, "潮汐花园");
  assert.equal(await page.getByText(/Gemini 超时/).count(), 0);
});

test("reviewing an early result stops late sources from overwriting manual edits", async (t) => {
  const { page, button, scan, writes } = await open(t);
  const gate = Promise.withResolvers();
  await page.route("**/api/admin/scan/lookup", (route) => {
    const [source] = route.request().postDataJSON().sources;
    if (source === "Open Library") return gate.resolve(route);
    return route.fulfill({
      json: {
        source,
        candidate: { title: "潮汐花园", creator: "潮声" },
        attempts: [{ source, status: "matched" }],
      },
    });
  });
  await page.locator(".scan-mode select").selectOption("books");
  await scan("9780804429573");
  await page.getByText("潮汐花园", { exact: true }).waitFor();
  await page.getByText(/Open Library 查询中/).waitFor();
  const route = await gate.promise;
  await button("核对后添加").click();
  const title = page.locator("[name=title]");
  await title.fill("自定书名");
  await route.fulfill({ json: { candidate: { title: "晚到的资料" }, source: "Open Library" } });
  assert.equal(await title.inputValue(), "自定书名");
  assert.deepEqual(writes, []);
});

test("Japanese store text stays local, needs exact JAN and confirmation, and never overwrites manual edits", async (t) => {
  const { page, scan, button, writes, lookups } = await open(t, 390, { discogs: true });
  await page.locator(".scan-lock").getByRole("button", { name: "唱片", exact: true }).click();
  const jan = "4901234567894";
  await scan(jan);
  await button("核对后添加").click();
  const input = (name) => page.locator(`[name="${name}"]`);
  await input("creator").fill("海边的歌者");
  await page.getByText("从日本唱片店页面补全", { exact: true }).click();
  const paste = page.getByLabel("日版商品页文字");
  const data =
    "海与灯塔\nThe Sea\nレーベル 潮音\nフォーマット LP(レコード)\n規格番号 SE-1\n発売日 2025年02月01日\nEAN ";
  await paste.fill(`${data}4901234567895`);
  await page.getByText(/未识别出唯一同码/).waitFor();
  await paste.fill(data + jan);
  const accept = button("核对无误，补全空白项");
  await accept.waitFor();
  assert.equal(await input("title").inputValue(), "");
  if (process.env.VINYL_PREVIEW)
    await page.screenshot({ path: `${process.env.VINYL_PREVIEW}/vinyl-japan.png` });
  await accept.click();
  assert.equal(await input("title").inputValue(), "海与灯塔");
  assert.equal(await input("creator").inputValue(), "海边的歌者");
  assert.equal(await input("publisher_or_label").inputValue(), "潮音");
  for (const field of ["discogs_id", "edition_note", "release_year"])
    assert.equal(await input(field).inputValue(), "");
  await button("2025 · 日版资料").click();
  assert.equal(await input("release_year").inputValue(), "2025");
  await input("identifier_value").fill("4006381333931");
  assert.equal(await input("creator").inputValue(), "海边的歌者");
  assert.equal(await input("title").inputValue(), "");
  assert.equal(await input("release_year").inputValue(), "");
  assert.deepEqual(writes, []);
  assert.deepEqual(lookups, []);
});

test("confirmed vinyl quick save uses the displayed preferred artist and both Discogs IDs", async (t) => {
  const artist_id = "discogs:73";
  const { page, scan, button, writes } = await open(t, 390, {
    discogs: true,
    initial: [
      {
        ...copy,
        media_type: "vinyl",
        creator: "海风",
        metadata: { artist_credit: "Sea Breeze", artist_id },
      },
    ],
  });
  await page.route("**/api/admin/scan/lookup", (route) => {
    const source = route.request().postDataJSON().sources[0];
    const matched = source === "Discogs";
    return route.fulfill({
      json: {
        source,
        attempts: [{ source, status: matched ? "matched" : "missing" }],
        candidate: matched
          ? {
              title: "岛屿",
              creator: "Sea Breeze",
              publisher_or_label: "微光",
              artist_id,
              discogs_id: "82",
              sourceUrl: "https://www.discogs.com/release/82",
            }
          : null,
      },
    });
  });
  await page.locator(".scan-mode select").selectOption("records");
  await scan("4006381333931");
  await page.getByText(/海风 · 微光/).waitFor();
  page.once("dialog", (d) => d.accept());
  await button("确认添加").click();
  await page.getByText("待核对 · 0").waitFor();
  assert.equal(writes[0].creator, "海风");
  assert.deepEqual(writes[0].metadata, {
    artist_id,
    discogs_id: "82",
    artist_credit: "Sea Breeze",
  });
});

test("default scan finds the book immediately, keeps one private save in reach and skips copies", async (t) => {
  const { page, scan, button, writes } = await open(t, 390, {
    automatic: true,
    googleBooks: true,
    gemini: true,
    touch: true,
    height: 844,
  });
  const requests = [];
  await page.route("**/api/admin/scan/lookup", (route) => {
    const { isbn, sources } = route.request().postDataJSON();
    assert.equal(isbn, "9780804429573");
    assert.equal(sources.length, 1);
    const [source] = sources;
    requests.push(source);
    return route.fulfill({
      json: {
        source,
        candidate:
          source === "Wikidata"
            ? null
            : {
                title: "The Long Night",
                creator: "Jane",
                publisher_or_label: "Elm",
                release_year: 2020,
              },
      },
    });
  });
  await scan("9780804429573");
  const save = button("加入私密收藏");
  await save.waitFor();
  const rect = await save.boundingBox();
  const area = await page.locator(".scanner .editor-content").boundingBox();
  assert.ok(rect.y + rect.height <= area.y + area.height, JSON.stringify({ rect, area }));
  assert.deepEqual(writes, []);
  await save.tap();
  await page.getByText(/已加入私密收藏 1 件/).waitFor();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].title, "The Long Night");
  await scan("9780306406157");
  await page
    .getByText(/已经收过/)
    .first()
    .waitFor();
  assert.deepEqual(requests.sort(), ["Google Books", "Open Library", "Wikidata"]);
});

test("Google alone works, returning from a source preserves the queue only for the same session", async (t) => {
  const { page, scan, button, writes } = await open(t, 390, { automatic: true, googleBooks: true });
  const requests = [];
  await page.route("**/api/admin/scan/lookup", (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        candidate: null,
        source: "Google Books",
        choices: [{ source: "Google Books", title: "水中月", creator: "小木", weak: true }],
      },
    });
  });
  await page.locator(".scan-mode select").selectOption("google");
  await scan("9780804429573");
  await button("用这份资料填写").click();
  await page.locator('input[name="title"]').waitFor();
  const switchTab = async () => {
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { value: true, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.getByText("正在验证身份…").waitFor();
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    });
  };
  await switchTab();
  await button("用这份资料填写").waitFor();
  assert.match(await page.locator(".scan-recommend").innerText(), /水中月/);
  await page.route("**/api/admin/session", (route) =>
    route.fulfill({
      json: { csrfToken: "changed", expiresAt: Math.floor(Date.now() / 1000) + 900 },
    }),
  );
  await switchTab();
  await button("扫码").click();
  await page.getByText("待核对 · 0").waitFor();
  assert.deepEqual(requests, [{ isbn: "9780804429573", multi: true, sources: ["Google Books"] }]);
  assert.deepEqual(writes, []);
});
