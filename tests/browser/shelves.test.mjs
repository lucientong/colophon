import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { chromium } from "playwright-core";
import { app } from "../../src/server/app.ts";

// Exercise the built client and the actual guarded routes against isolated bindings.
function bindings(t) {
  const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
  t.after(() => db.close());
  for (const file of readdirSync("migrations")
    .filter((x) => x.endsWith(".sql"))
    .sort()) {
    db.exec(readFileSync(`migrations/${file}`, "utf8"));
  }
  db.exec(`INSERT INTO items(id,media_type,title,shelf_location,visibility) VALUES
    ('back','book','潮汐手记','旧柜东侧','private'),
    ('front','figure','灯塔守望者','旧柜东侧','public'),
    ('other','vinyl','雨中的港湾','唱片箱','private')`);
  const DB = {
    prepare(sql) {
      const stmt = db.prepare(sql);
      let args = [];
      return {
        bind(...values) {
          args = values;
          return this;
        },
        async all() {
          return { results: stmt.all(...args) };
        },
      };
    },
    async batch(batch) {
      db.exec("BEGIN");
      try {
        const rows = [];
        for (const stmt of batch) rows.push(await stmt.all());
        db.exec("COMMIT");
        return rows;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
  const objects = new Map();
  const PHOTOS = {
    async put(k, v) {
      objects.set(k, v);
      return { key: k };
    },
    async get(k) {
      return objects.has(k) ? { body: new Blob([objects.get(k)]).stream() } : null;
    },
    async delete(k) {
      objects.delete(k);
    },
  };
  return { db, DB, objects, PHOTOS };
}

test("owner can locate mixed media in both directions without sharing a location or shelf photo", async (t) => {
  const origin = "https://study.invalid";
  const { db, DB, objects, PHOTOS } = bindings(t);
  const env = {
    DB,
    PHOTOS,
    ADMIN_ORIGIN: origin,
    ACCESS_TEAM_DOMAIN: "example.cloudflareaccess.com",
    ACCESS_AUD: "sample",
    OWNER_EMAIL: "owner@example.invalid",
    CSRF_SECRET: crypto.randomUUID(),
  };
  const issuer = `https://${env.ACCESS_TEAM_DOMAIN}`;
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url, `${issuer}/cdn-cgi/access/certs`);
    return Response.json({ keys: [{ ...jwk, kid: "sample" }] });
  });
  const jwt = await new SignJWT({
    iss: issuer,
    aud: [env.ACCESS_AUD],
    sub: "sample",
    type: "app",
    email: env.OWNER_EMAIL,
  })
    .setProtectedHeader({ alg: "RS256", kid: "sample" })
    .setExpirationTime("5m")
    .sign(privateKey);
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    serviceWorkers: "block",
  });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => d.accept());
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) {
      if (url.pathname === "/admin") return route.fulfill({ path: "dist/index.html" });
      if (/^\/(seal\.svg|assets\/[\w.-]+)$/.test(url.pathname)) {
        return route.fulfill({ path: `dist${url.pathname}` });
      }
      if (url.pathname.startsWith("/api/admin/")) {
        const res = await app.request(
          url.href,
          {
            method: request.method(),
            headers: { ...request.headers(), "Cf-Access-Jwt-Assertion": jwt },
            body: request.postDataBuffer() ?? undefined,
          },
          env,
        );
        if (!res.ok || res.headers.get("cache-control") !== "no-store")
          errors.push([url.pathname, res.status]);
        return route.fulfill({
          status: res.status,
          headers: Object.fromEntries(res.headers),
          body: Buffer.from(await res.arrayBuffer()),
        });
      }
    }
    errors.push(url.pathname);
    return route.abort();
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const field = (name) => page.getByLabel(name, { exact: true });
  const slots = () =>
    db
      .prepare(
        "SELECT id, shelf_slot_id AS slot FROM items WHERE shelf_slot_id IS NOT NULL ORDER BY id",
      )
      .all()
      .map((row) => [row.id, row.slot]);
  async function create(code, name) {
    await click("新建格位");
    await field("编号").fill(code);
    await field("名称").fill(name);
    await field("房间").fill("北窗书房");
    await field("备注").fill("私密格位备注");
    await click("保存格位");
    await button("编辑格位").waitFor();
    return db.prepare("SELECT id FROM shelf_slots WHERE code=?").get(code).id;
  }
  await page.goto(`${origin}/admin`);
  await click("格位");
  const b = await create("B-2", "西侧书架");
  await click("返回格位列表");
  const a = await create("A-1", "靠窗的第一格");
  await click("分配藏品");
  await field("按手填位置搜索").fill("旧柜东侧");
  for (const name of [/潮汐手记/, /灯塔守望者/]) await page.getByRole("checkbox", { name }).check();
  assert.equal(await page.getByRole("checkbox", { name: /雨中的港湾/ }).count(), 0);
  await click("分配到此格位");
  await button("编辑格位").waitFor();
  assert.deepEqual(slots(), [
    ["back", a],
    ["front", a],
  ]);
  const dialog = page.locator("dialog[open]").last();
  await dialog.getByText("潮汐手记", { exact: true }).waitFor();
  await dialog.getByText("灯塔守望者", { exact: true }).waitFor();
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await dialog.locator('input[type="file"]').setInputFiles("src/client/lamp.webp");
  await button("移除照片").waitFor();
  assert.equal(objects.size, 2);
  for (const path of ["index", "items", "items/front"]) {
    const res = await app.request(`${origin}/api/public/${path}`, {}, env);
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.match(body, /灯塔守望者/);
    assert.doesNotMatch(body, /潮汐手记|shelf_|旧柜东侧|北窗书房|A-1|私密格位备注|靠窗的第一格/);
    assert.ok(!body.includes(a));
  }
  for (const [root, status] of [
    ["admin", 403],
    ["public", 404],
  ]) {
    const res = await app.request(`${origin}/api/${root}/shelves/${a}/photo?size=full`, {}, env);
    assert.equal(res.status, status);
  }
  await dialog.getByText("放大查看").click();
  const pan = dialog.locator(".shelf-photo-pan");
  await pan.locator("img").evaluate((img) => img.decode());
  assert.ok(await pan.evaluate((box) => box.scrollWidth > box.clientWidth));
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await dialog.getByText("收起照片").click();
  await click("移除照片");
  await button("上传照片").waitFor();
  assert.equal(objects.size, 0);
  await dialog.getByText("潮汐手记", { exact: true }).click();
  await click("查看所在格位");
  await button("编辑格位").waitFor();
  await click("关闭");
  await click("移动格位");
  await page.getByRole("combobox", { name: "目标格位" }).selectOption(b);
  await click("确认移动");
  await button("查看所在格位").waitFor();
  assert.deepEqual(slots(), [
    ["back", b],
    ["front", a],
  ]);
  await click("查看所在格位");
  await click("删除格位");
  await button("新建格位").waitFor();
  assert.deepEqual(slots(), [["front", a]]);
  assert.equal(
    db.prepare("SELECT shelf_location FROM items WHERE id='back'").get().shelf_location,
    "旧柜东侧",
  );
  assert.deepEqual(errors, []);
});
