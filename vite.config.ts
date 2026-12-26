import { getRequestListener } from "@hono/node-server";
import react from "@vitejs/plugin-react";
import { defineConfig, type PreviewServer, type ViteDevServer } from "vite";
import { app } from "./src/server/app.ts";

// Run the same API before the SPA fallback during development and local preview.
function attachApi(server: ViteDevServer | PreviewServer) {
  const handle = getRequestListener(app.fetch);
  server.middlewares.use((request, response, next) => {
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    if (/^\/(api|admin)(\/|$)/.test(pathname)) {
      return handle(request, response);
    }
    next();
  });
}

export default defineConfig(async ({ command, mode }) => {
  // A bare cf build can otherwise validate stale Worker output after a client-only build.
  if (command === "build" && !["web", "cf-local", "cf-preview", "cf-production"].includes(mode)) {
    throw new Error("Choose npm run build, npm run cf:build or npm run cf:preview");
  }
  if (mode === "cf-local" || mode === "cf-preview" || mode === "cf-production") {
    const { cloudflare } = await import("@cloudflare/vite-plugin");
    return { plugins: [react(), cloudflare({ remoteBindings: false })] };
  }
  return {
    plugins: [
      react(),
      {
        name: "colophon-api",
        configureServer: attachApi,
        configurePreviewServer: attachApi,
      },
    ],
  };
});
