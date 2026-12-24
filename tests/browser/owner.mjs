import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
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

export async function owner(t) {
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
  const writes = [];
  let dropResponse = "";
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
        if (request.method() === "POST") {
          writes.push(url.pathname);
          // Simulate a connection loss after the real local transaction committed.
          if (dropResponse === url.pathname) {
            dropResponse = "";
            return route.abort("aborted");
          }
        }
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
  return {
    origin,
    env,
    db,
    page,
    errors,
    writes,
    objects,
    button,
    click,
    field,
    dropNextResponse(path) {
      dropResponse = path;
    },
  };
}
