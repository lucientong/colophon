import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import config from "../cloudflare.config.ts";

test("only explicit preview builds can use external Access settings", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "colophon-preview-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "access.json");
  const settings = {
    ADMIN_ORIGIN: "https://library.example",
    ACCESS_TEAM_DOMAIN: "sample.cloudflareaccess.com",
    OWNER_EMAIL: "librarian@example.invalid",
    ACCESS_AUD: "test-audience",
    CSRF_SECRET: "synthetic-test-value-for-preview-only",
  };
  // This test runs in its own Node process. Never read account settings from the developer's shell.
  delete process.env.PREVIEW_KEEP_SECRETS;
  delete process.env.PREVIEW_ENABLE_WORKERS_DEV;
  delete process.env.PREVIEW_ACCOUNT_ID;
  delete process.env.PREVIEW_D1_ID;
  delete process.env.PREVIEW_SECRETS_FILE;
  const preview = () => config({ mode: "cf-preview", isPreview: false });
  const local = config({ mode: "cf-local", isPreview: false });
  assert.equal(local.worker?.name, "colophon-local");
  assert.throws(() => config({ mode: "production", isPreview: false }), /Unsupported/);
  assert.throws(preview, /PREVIEW_ACCOUNT_ID/);
  process.env.PREVIEW_ACCOUNT_ID = "1".repeat(32);
  assert.throws(preview, /PREVIEW_D1_ID/);
  process.env.PREVIEW_D1_ID = "11111111-2222-4000-8000-000000000000";
  assert.throws(preview, /PREVIEW_SECRETS_FILE/);
  process.env.PREVIEW_KEEP_SECRETS = "1";
  const retained = preview();
  assert.equal(retained.worker?.env.GEMINI_API_KEY?.type, "secret");
  assert.equal(retained.worker?.env.DISCOGS_TOKEN, undefined);
  process.env.PREVIEW_DISCOGS = "1";
  assert.equal(preview().worker?.env.DISCOGS_TOKEN?.type, "secret");
  delete process.env.PREVIEW_DISCOGS;
  process.env.PREVIEW_ENABLE_WORKERS_DEV = "1";
  assert.throws(preview, /Cannot change/);
  delete process.env.PREVIEW_ENABLE_WORKERS_DEV;
  process.env.PREVIEW_SECRETS_FILE = path;
  assert.throws(preview, /Cannot change/);
  delete process.env.PREVIEW_KEEP_SECRETS;
  process.env.PREVIEW_SECRETS_FILE = resolve("package.json");
  assert.throws(preview, /external/);
  process.env.PREVIEW_SECRETS_FILE = path;
  writeFileSync(path, `{"CSRF_SECRET":${settings.CSRF_SECRET}`);
  assert.throws(preview, (error: Error) => !error.message.includes(settings.CSRF_SECRET));
  writeFileSync(path, JSON.stringify({ ...settings, CSRF_SECRET: "" }));
  assert.throws(preview, /external/);
  writeFileSync(path, JSON.stringify(settings));
  const target = preview();
  assert.deepEqual(retained, target);
  assert.equal(target.worker?.name, "colophon-preview");
  assert.equal(target.worker?.workersDev, false);
  assert.equal(target.worker?.previewUrls, false);
  assert.equal(target.worker?.env.PHOTOS.name, "colophon-preview-photos");
  assert.notEqual(target.worker?.env.DB.id, local.worker?.env.DB.id);
  for (const secret of Object.values(settings)) {
    assert.equal(JSON.stringify(target).includes(secret), false);
  }

  assert.equal(target.worker?.env.GOOGLE_BOOKS_API?.type, "secret");
  writeFileSync(path, JSON.stringify({ ...settings, GOOGLE_BOOKS_API: "example-books-key" }));
  assert.equal(JSON.stringify(preview()).includes("example-books-key"), false);
  writeFileSync(path, JSON.stringify({ ...settings, unknown: "not-a-binding" }));
  assert.throws(preview, /external/);
  const origin = "https://colophon-preview.demo-1.workers.dev";
  function withOrigin(ADMIN_ORIGIN: string) {
    writeFileSync(path, JSON.stringify({ ...settings, ADMIN_ORIGIN }));
    return preview().worker;
  }
  for (const value of ["0", "true", " 1", "1 "]) {
    process.env.PREVIEW_ENABLE_WORKERS_DEV = value;
    assert.equal(withOrigin(origin)?.workersDev, false);
  }

  process.env.PREVIEW_ENABLE_WORKERS_DEV = "1";
  const enabled = withOrigin(origin);
  assert.equal(enabled?.workersDev, true);
  assert.equal(enabled?.previewUrls, false);
  assert.equal(JSON.stringify(enabled).includes(origin), false);
  const offline = config({ mode: "cf-local", isPreview: false });
  assert.equal(offline.worker?.workersDev, false);
  assert.equal(offline.worker?.previewUrls, false);
  for (const invalid of [
    settings.ADMIN_ORIGIN,
    origin.replace("https:", "http:"),
    origin.replace("colophon-preview", "other-worker"),
    origin.replace("demo-1", "extra.demo-1"),
    origin.replace("demo-1", ""),
    origin.replace("demo-1", "-demo"),
    origin.replace("demo-1", "demo-"),
    origin.replace("demo-1", "a".repeat(64)),
    `${origin}.example`,
    `${origin}:443`,
    `${origin}/admin`,
  ]) {
    assert.throws(() => withOrigin(invalid), /external/);
  }
});

test("the production worker must use an isolated database and private bucket", () => {
  const build = () => config({ mode: "cf-production", isPreview: false });
  delete process.env.PREVIEW_ENABLE_WORKERS_DEV;
  delete process.env.PREVIEW_SECRETS_FILE;
  process.env.PRODUCTION_ACCOUNT_ID = "1".repeat(32);
  process.env.PRODUCTION_D1_ID = "11111111-2222-4000-8000-000000000000";
  delete process.env.PREVIEW_D1_ID;
  assert.throws(build, /PREVIEW_D1_ID/);
  process.env.PREVIEW_D1_ID = process.env.PRODUCTION_D1_ID;
  assert.throws(build, /Unsafe/);
  process.env.PREVIEW_D1_ID = "21111111-2222-4000-8000-000000000000";
  const worker = build().worker;
  assert.equal(worker?.name, "colophon-production");
  assert.equal(worker?.workersDev, false);
  assert.equal(worker?.previewUrls, false);
  assert.equal(worker?.env.DISCOGS_TOKEN?.type, "secret");
  assert.notDeepEqual(
    worker?.env.PHOTOS,
    config({ mode: "cf-local", isPreview: false }).worker?.env.PHOTOS,
  );
});
