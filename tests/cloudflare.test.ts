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
  process.env.PREVIEW_SECRETS_FILE = resolve("package.json");
  assert.throws(preview, /external/);
  process.env.PREVIEW_SECRETS_FILE = path;
  writeFileSync(path, `{"CSRF_SECRET":${settings.CSRF_SECRET}`);
  assert.throws(preview, (error: Error) => !error.message.includes(settings.CSRF_SECRET));
  writeFileSync(path, JSON.stringify({ ...settings, CSRF_SECRET: "" }));
  assert.throws(preview, /external/);
  writeFileSync(path, JSON.stringify(settings));
  const target = preview();
  assert.equal(target.worker?.name, "colophon-preview");
  assert.equal(target.worker?.env.PHOTOS.name, "colophon-preview-photos");
  assert.notEqual(target.worker?.env.DB.id, local.worker?.env.DB.id);
  for (const secret of Object.values(settings)) {
    assert.equal(JSON.stringify(target).includes(secret), false);
  }
});
