import assert from "node:assert/strict";
import { test } from "node:test";
import { smoke } from "../scripts/smoke-preview.ts";

const html = '<div id="root"><script src="/assets/main.js"></script><link href="/assets/main.css">';
const login = "https://example.cloudflareaccess.com/cdn-cgi/access/login/example?token=private";
function site(override: (path: string) => Response | undefined): typeof fetch {
  return async (input, options) => {
    const path = new URL(String(input)).pathname;
    if (options?.redirect !== "manual") throw new Error("Unexpected redirect mode");
    const custom = override(path);
    if (custom) return custom;
    if (path === "/") return new Response(html);
    if (path === "/assets/main.js")
      return new Response("", { headers: { "content-type": "text/javascript" } });
    if (path === "/assets/main.css")
      return new Response("", { headers: { "content-type": "text/css" } });
    if (path === "/api/health") return Response.json({ status: "ok" });
    if (path === "/api/public/index") return Response.json({ items: [] });
    if (path === "/api/public/unknown/example")
      return Response.json({ error: "not_found" }, { status: 404 });
    return path.startsWith("/admin")
      ? Response.redirect(login)
      : new Response(null, { status: 403 });
  };
}

test("anonymous smoke retries transient failures and accepts Access login and denial", async () => {
  let visits = 0;
  await smoke(
    html,
    site((path) => {
      if (path === "/" && ++visits === 1) throw new Error("timeout");
    }),
    0,
  );
  assert.equal(visits, 2);
});

test("smoke fails closed without reporting response data or redirect targets", async () => {
  for (const [target, response] of [
    ["/", () => new Response(html.replace("main.js", "old.js"))],
    ["/assets/main.js", () => new Response(html)],
    ["/api/public/index", () => new Response("private")],
    ["/admin", () => Response.redirect(login.replace("cloudflareaccess.com", "example.org"))],
    ["/api/admin/session", () => new Response("private")],
    ["/api/admin/scan/lookup", () => new Response("private")],
  ] as const) {
    await assert.rejects(
      smoke(
        html,
        site((path) => (path === target ? response() : undefined)),
        0,
      ),
      {
        message: `Anonymous preview check failed: ${target}`,
      },
    );
  }
});
