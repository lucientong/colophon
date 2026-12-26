import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const origin = process.argv.includes("--preview")
  ? "https://colophon-preview.dkbirdo.com"
  : "https://colophon.dkbirdo.com";

function denied(response: Response) {
  if (response.status === 403) return true;
  if (![302, 303, 307, 308].includes(response.status)) return false;
  const url = new URL(response.headers.get("location") ?? "", origin);
  return (
    url.protocol === "https:" &&
    (url.origin === origin || url.hostname.endsWith(".cloudflareaccess.com")) &&
    url.pathname.startsWith("/cdn-cgi/access/login")
  );
}

export async function smoke(html: string, request = fetch, retryMs = 5000) {
  const assets = html.match(/\/assets\/[\w.-]+\.(?:js|css)\b/g) ?? [];
  if (
    !assets.some((path) => path.endsWith(".js")) ||
    !assets.some((path) => path.endsWith(".css"))
  ) {
    throw new Error("Missing preview assets");
  }

  async function check(path: string, valid: (response: Response) => boolean | Promise<boolean>) {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await delay(retryMs);
      try {
        const response = await request(origin + path, {
          redirect: "manual",
          signal: AbortSignal.timeout(10000),
          cache: "no-store",
        });
        try {
          if (await valid(response)) return;
        } finally {
          if (!response.bodyUsed) await response.body?.cancel();
        }
      } catch {
        // Network errors and parser diagnostics may include login URLs or response data.
      }
    }
    throw new Error(`Anonymous preview check failed: ${path}`);
  }

  await check("/", async (response) => {
    if (response.status !== 200) return false;
    const page = await response.text();
    return page.includes('<div id="root">') && assets.every((path) => page.includes(path));
  });
  for (const path of assets) {
    await check(path, (response) => {
      const mime = response.headers.get("content-type") ?? "";
      return (
        response.status === 200 && mime.includes(path.endsWith(".js") ? "javascript" : "text/css")
      );
    });
  }
  await check("/api/health", async (r) => r.status === 200 && (await r.json()).status === "ok");
  await check(
    "/api/public/index",
    async (r) => r.status === 200 && Array.isArray((await r.json()).items),
  );
  await check(
    "/api/public/unknown/example",
    async (r) => r.status === 404 && (await r.json()).error === "not_found",
  );
  for (const path of [
    "/admin",
    "/admin/",
    "/admin/scan",
    "/api/admin",
    "/api/admin/",
    "/api/admin/session",
    "/api/admin/shelves",
    "/api/admin/shelves/example/photo?size=thumb",
    "/api/admin/scan/lookup",
    "/api/admin/scan/catalog",
    "/api/admin/scan/product",
    "/api/admin/scan/gemini",
    "/api/admin/scan/clue",
    "/api/admin/scan/batch",
    "/api/admin/scan/cover",
    "/api/admin/export",
    "/api/admin/scan/discogs",
  ]) {
    await check(path, denied);
  }
}

if (import.meta.main) {
  await smoke(readFileSync(".cloudflare/output/v1/workers/default/assets/index.html", "utf8"));
}
