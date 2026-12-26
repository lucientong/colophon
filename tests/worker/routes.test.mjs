import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { get } from "node:http";
import { text } from "node:stream/consumers";
import { test } from "node:test";
import { preview } from "vite";

test("built Worker handles protected navigations before SPA fallback", async (t) => {
  const config = JSON.parse(
    readFileSync(".cloudflare/output/v1/workers/default/worker.config.json", "utf8"),
  );
  assert.equal(config.name, "colophon-local");
  assert.equal(config.env.ASSETS.type, "assets");
  assert.equal(config.env.DB.dev.remote, false);
  assert.equal(config.env.PHOTOS.dev.remote, false);
  assert.equal(config.workersDev, false);
  assert.equal(config.previewUrls, false);

  const server = await preview({ mode: "cf-local", preview: { host: "127.0.0.1", port: 0 } });
  t.after(() => server.close());
  const base = server.resolvedUrls.local[0];
  for (const [path, status] of [
    ["/", 200],
    ["/shelf/example", 200],
    ["/api", 404],
    ["/api/missing", 404],
    ["/api/public", 404],
    ["/api/public/", 404],
    ["/api/public/unknown/example", 404],
    ["/api/health", 200],
    ["/admin", 403],
    ["/admin/", 403],
    ["/admin/scan", 403],
    ["/api/admin/scan/catalog", 403],
    ["/api/admin/scan/product", 403],
    ["/api/admin/scan/gemini", 403],
    ["/api/admin/scan/clue", 403],
    ["/api/admin/scan/batch", 403],
    ["/api/admin/scan/cover", 403],
    ["/api/admin/export", 403],
    ["/api/admin/scan/discogs", 403],
    ["/api/public/scan/catalog", 404],
    ["/admin/items/example/edit", 403],
    ["/api/admin", 403],
    ["/api/admin/", 403],
    ["/api/admin/session", 403],
    ["/api/admin/index", 403],
    ["/api/admin/shelves", 403],
    ["/api/admin/shelves/example/photo?size=thumb", 403],
    ["/api/admin/items", 403],
    ["/api/admin/items/example", 403],
    ["/api/admin/items/example/images", 403],
    ["/api/admin/items/example/grants", 403],
  ]) {
    const response = await new Promise((resolve, reject) => {
      get(
        new URL(path, base),
        {
          headers: { accept: "text/html", "sec-fetch-mode": "navigate" },
        },
        resolve,
      ).on("error", reject);
    });
    assert.equal(response.statusCode, status, path);
    const body = await text(response);
    if (path === "/" || path === "/shelf/example") {
      assert.match(body, /<div id="root">/);
    } else {
      assert.equal(response.headers["cache-control"], "no-store", path);
      assert.match(response.headers["content-type"], /^application\/json/, path);
      if (status === 200) assert.deepEqual(JSON.parse(body), { status: "ok" });
      else
        assert.deepEqual(JSON.parse(body), { error: status === 403 ? "forbidden" : "not_found" });
    }
  }
});
