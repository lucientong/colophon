import { readFileSync } from "node:fs";

const output = ".cloudflare/output/v1";
const config = JSON.parse(readFileSync(`${output}/config.json`, "utf8"));
const worker = JSON.parse(readFileSync(`${output}/workers/default/worker.config.json`, "utf8"));

const production = process.argv[2] === "--production";
const target = production ? "colophon-production" : "colophon-preview";
const account = production ? process.env.PRODUCTION_ACCOUNT_ID : process.env.PREVIEW_ACCOUNT_ID;
const db = production ? process.env.PRODUCTION_D1_ID : process.env.PREVIEW_D1_ID;
const secrets = [
  "ADMIN_ORIGIN",
  "ACCESS_TEAM_DOMAIN",
  "ACCESS_AUD",
  "OWNER_EMAIL",
  "CSRF_SECRET",
  "GOOGLE_BOOKS_API",
  "GEMINI_API_KEY",
  ...(production || process.env.PREVIEW_DISCOGS === "1" ? ["DISCOGS_TOKEN"] : []),
];
if (
  config.buildContext.mode !== (production ? "cf-production" : "cf-preview") ||
  !account ||
  config.settings.accountId !== account ||
  worker.name !== target ||
  worker.workersDev !== false ||
  worker.previewUrls !== false ||
  worker.routes ||
  worker.env.ASSETS.type !== "assets" ||
  worker.env.DB.type !== "d1" ||
  !db ||
  (production && (!process.env.PREVIEW_D1_ID || db === process.env.PREVIEW_D1_ID)) ||
  worker.env.DB.id !== db ||
  worker.env.PHOTOS.type !== "r2" ||
  worker.env.PHOTOS.name !== `${target}-photos` ||
  Object.keys(worker.env).length !== secrets.length + 3 ||
  secrets.some((key) => worker.env[key]?.type !== "secret")
) {
  throw new Error("Unexpected deployment target, routes or bindings");
}
