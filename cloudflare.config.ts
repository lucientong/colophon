import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { bindings, defineConfig } from "cf/config";

const localDB = "00000000-0000-4000-8000-000000000000";

function required(key: string) {
  const value = process.env[key]?.trim();
  if (!value) throw new Error(`Missing ${key}`);
  return value;
}

function preview() {
  const accountId = required("PREVIEW_ACCOUNT_ID");
  const id = required("PREVIEW_D1_ID");
  if (!/^[a-f0-9]{32}$/.test(accountId) || accountId === "0".repeat(32)) {
    throw new Error("Invalid PREVIEW_ACCOUNT_ID");
  }
  if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) || id === localDB) {
    throw new Error("Invalid PREVIEW_D1_ID");
  }

  if (process.env.PREVIEW_KEEP_SECRETS === "1") {
    if (process.env.PREVIEW_SECRETS_FILE || process.env.PREVIEW_ENABLE_WORKERS_DEV) {
      throw new Error("Cannot change secrets or workers.dev while retaining preview secrets");
    }
    return { accountId, id, name: "colophon-preview", workersDev: false };
  }

  // Validate only. Supply the same external file to cf --secrets-file at deploy time.
  const workersDev = process.env.PREVIEW_ENABLE_WORKERS_DEV === "1";
  const workersDevOrigin =
    /^https:\/\/colophon-preview\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/;
  const path = required("PREVIEW_SECRETS_FILE");
  try {
    const external = relative(realpathSync("."), realpathSync(path));
    if (!isAbsolute(path) || !external.startsWith(`..${sep}`)) {
      throw new Error();
    }
    const secrets = JSON.parse(readFileSync(path, "utf8"));
    if (
      Object.keys(secrets).filter(
        (k) => !["GOOGLE_BOOKS_API", "GEMINI_API_KEY", "DISCOGS_TOKEN"].includes(k),
      ).length !== 5 ||
      !Object.values(secrets).every((value) => typeof value === "string" && value.trim()) ||
      !/^https:\/\/[a-z0-9.-]+$/.test(secrets.ADMIN_ORIGIN ?? "") ||
      !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(secrets.ACCESS_TEAM_DOMAIN ?? "") ||
      (workersDev && !workersDevOrigin.test(secrets.ADMIN_ORIGIN)) ||
      !secrets.ACCESS_AUD ||
      !secrets.OWNER_EMAIL?.includes("@") ||
      !secrets.CSRF_SECRET ||
      secrets.CSRF_SECRET.trim().length < 32
    )
      throw new Error();
  } catch {
    // A JSON parser error may include an excerpt of the input.
    throw new Error("Expected an external PREVIEW_SECRETS_FILE with all five Access settings");
  }

  return { accountId, id, name: "colophon-preview", workersDev };
}

function production() {
  const accountId = required("PRODUCTION_ACCOUNT_ID");
  const id = required("PRODUCTION_D1_ID");
  const previewID = required("PREVIEW_D1_ID");
  for (const db of [id, previewID]) {
    if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(db) || db === localDB)
      throw new Error("Invalid D1 target");
  }
  if (
    !/^[a-f0-9]{32}$/.test(accountId) ||
    accountId === "0".repeat(32) ||
    id === previewID ||
    process.env.PREVIEW_ENABLE_WORKERS_DEV ||
    process.env.PREVIEW_SECRETS_FILE
  )
    throw new Error("Unsafe production target");
  return { accountId, id, name: "colophon-production", workersDev: false };
}

export default defineConfig(({ mode }) => {
  // Account-level CLI commands don't select a Worker. Never default a build to production.
  if (!mode) return {};
  if (mode !== "cf-local" && mode !== "cf-preview" && mode !== "cf-production")
    throw new Error("Unsupported Worker mode");
  const target =
    mode === "cf-production"
      ? production()
      : mode === "cf-preview"
        ? preview()
        : {
            name: "colophon-local",
            workersDev: false,
            id: localDB,
            accountId: "0".repeat(32),
          };
  return {
    accountId: target.accountId,
    worker: {
      name: target.name,
      compatibilityDate: "2026-12-22",
      entrypoint: "./src/server/app.ts",
      workersDev: target.workersDev,
      previewUrls: false,
      assets: {
        notFoundHandling: "single-page-application",
        runWorkerFirst: ["/api", "/api/*", "/admin", "/admin/*"],
      },
      env: {
        ASSETS: bindings.assets(),
        DB: bindings.d1({ id: target.id, dev: { remote: false } }),
        PHOTOS: bindings.r2({ name: `${target.name}-photos`, dev: { remote: false } }),
        ...(mode === "cf-preview" || mode === "cf-production"
          ? {
              ADMIN_ORIGIN: bindings.secret(),
              ACCESS_TEAM_DOMAIN: bindings.secret(),
              ACCESS_AUD: bindings.secret(),
              OWNER_EMAIL: bindings.secret(),
              CSRF_SECRET: bindings.secret(),
              GOOGLE_BOOKS_API: bindings.secret(),
              GEMINI_API_KEY: bindings.secret(),
              ...(mode === "cf-production" || process.env.PREVIEW_DISCOGS === "1"
                ? { DISCOGS_TOKEN: bindings.secret() }
                : {}),
            }
          : {}),
      },
    },
  };
});
