import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { preview } from "vite";

test("installed shell never stores admin, images, API or navigation responses", async (t) => {
  const server = await preview({ mode: "web", preview: { host: "127.0.0.1", port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const url = server.resolvedUrls.local[0];
  await page.goto(url);
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  const manifest = await page.evaluate(
    async () => await (await fetch("/manifest.webmanifest")).json(),
  );
  assert.equal(manifest.shortcuts[0].url, "/admin/scan");
  const res = await page.goto(`${url}admin`);
  assert.equal(res.status(), 403);
  await context.setOffline(true);
  await page.goto(`${url}admin/scan`);
  await page.getByText("暂时连不上书房").waitFor();
  const cached = await page.evaluate(async () =>
    (
      await Promise.all(
        (
          await caches.keys()
        ).map(async (name) =>
          (await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname),
        ),
      )
    ).flat(),
  );
  assert.deepEqual(cached, ["/seal.svg"]);
  await context.setOffline(false);
  assert.equal((await page.reload()).status(), 403);
});
