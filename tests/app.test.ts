import assert from "node:assert/strict";
import { test } from "node:test";
import { app } from "../src/server/app.ts";

test("health check only returns readiness", async () => {
  const response = await app.request("/api/health");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { status: "ok" });
});

for (const path of ["/admin", "/admin/", "/admin/scan", "/api/admin", "/api/admin/items"]) {
  test(`${path} stays closed without an identity provider`, async () => {
    for (const method of ["GET", "POST", "PATCH", "DELETE"]) {
      const response = await app.request(path, { method });
      assert.equal(response.status, 403);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(await response.json(), { error: "forbidden" });
    }
  });
}

test("unknown endpoints and unsupported methods never return the SPA", async () => {
  for (const [method, path] of [
    ["GET", "/api"],
    ["GET", "/api/missing"],
    ["POST", "/api/health"],
  ] as const) {
    const response = await app.request(path, { method });
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { error: "not_found" });
  }
});
