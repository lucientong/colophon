import { readFileSync } from "node:fs";

const output = ".cloudflare/output/v1";
const config = JSON.parse(readFileSync(`${output}/config.json`, "utf8"));
const worker = JSON.parse(readFileSync(`${output}/workers/default/worker.config.json`, "utf8"));

const secrets = [
  "ADMIN_ORIGIN",
  "ACCESS_TEAM_DOMAIN",
  "ACCESS_AUD",
  "OWNER_EMAIL",
  "CSRF_SECRET",
  "GOOGLE_BOOKS_API",
  "GEMINI_API_KEY",
  ...(process.env.PREVIEW_DISCOGS === "1" ? ["DISCOGS_TOKEN"] : []),
];
if (
  config.buildContext.mode !== "cf-preview" ||
  !process.env.PREVIEW_ACCOUNT_ID ||
  config.settings.accountId !== process.env.PREVIEW_ACCOUNT_ID ||
  worker.name !== "colophon-preview" ||
  worker.workersDev !== false ||
  worker.previewUrls !== false ||
  worker.routes ||
  worker.env.ASSETS.type !== "assets" ||
  worker.env.DB.type !== "d1" ||
  !process.env.PREVIEW_D1_ID ||
  worker.env.DB.id !== process.env.PREVIEW_D1_ID ||
  worker.env.PHOTOS.type !== "r2" ||
  worker.env.PHOTOS.name !== "colophon-preview-photos" ||
  Object.keys(worker.env).length !== secrets.length + 3 ||
  secrets.some((key) => worker.env[key]?.type !== "secret")
) {
  throw new Error("Unexpected preview target, routes or bindings");
}
