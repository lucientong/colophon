import { Hono } from "hono";

export const app = new Hono();

app.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
});

// Keep both the admin page and data routes closed until authentication is wired up.
for (const path of ["/admin", "/admin/*", "/api/admin", "/api/admin/*"]) {
  app.all(path, (c) => c.json({ error: "forbidden" }, 403));
}

app.get("/api/health", (c) => c.json({ status: "ok" }));
app.notFound((c) => c.json({ error: "not_found" }, 404));

export default app;
