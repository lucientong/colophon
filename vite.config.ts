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

export default defineConfig({
  plugins: [
    react(),
    {
      name: "colophon-api",
      configureServer: attachApi,
      configurePreviewServer: attachApi,
    },
  ],
});
