// Offline shell only. Never cache navigations, Access responses or API calls.
const offline = `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>藏印 · 等待连接</title>
<style>
:root { color-scheme: light dark; background: light-dark(#faf8f1,#202723); color: light-dark(#253b37,#f4eedf); font: 16px/1.8 system-ui,sans-serif }
body{ margin:0; display:grid; place-items:center; min-height:100svh; text-align:center }
main{ max-width:23rem; padding:1.5rem }
h1{font:600 1.65rem serif}
button{margin-top:1rem; color:inherit; background:none;border:1px solid; padding:.8rem 1.6rem; font:inherit; border-radius:6px; cursor:pointer}
</style>
<main>
<img src="/seal.svg" width="44" height="44" alt="藏印">
<h1>暂时连不上书房</h1>
<p>请检查网络。重新连接后才能查重或查看收藏。</p>
<button type="button" onclick="location.reload()">重新连接</button>
</main>
</html>
`;
const version = "colophon-shell-v1";
const shell = new Map([

  ["/seal.svg", "image/svg+xml"],
]);
self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(version);
    for (const [path, type] of shell) {
      const response = await fetch(path, { credentials: "omit", redirect: "error", cache: "no-store" });
      if (response.status !== 200 || response.headers.get("content-type")?.split(";")[0] !== type) {
        throw new Error("Missing static shell");
      }
      await cache.put(path, response);
    }
  })());
});
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith("colophon-shell-") && key !== version) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (request.mode === "navigate" && /^\/(?:admin(?:\/scan)?\/?)?$/.test(url.pathname)) {
    event.respondWith(fetch(request).catch(async () =>
      new Response(offline, {headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"}})));
  } else if (url.pathname === "/seal.svg" && !url.search) {
    event.respondWith(caches.match(request, { cacheName: version }).then(hit => hit || fetch(request)));
  }
});
