import { Hono } from "hono";
import { type AccessEnv, accessGuard, adminPage, session } from "./access.ts";
import { books } from "./books.ts";
import { catalog } from "./catalog.ts";
import { covers } from "./covers.ts";
import { gemini } from "./gemini.ts";
import { images } from "./images.ts";
import { lookup } from "./lookup.ts";
import { products } from "./products.ts";
import { publicBooks } from "./public-books.ts";
import { scanBatches } from "./scan-batches.ts";
import { shelfPhotos } from "./shelf-photos.ts";
import { shelves } from "./shelves.ts";
import { signatures } from "./signatures.ts";

export const app = new Hono<AccessEnv>();

app.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
});

app.use("/admin/*", accessGuard);
app.use("/api/admin/*", accessGuard);
app.get("/admin/*", adminPage);
app.get("/api/admin/session", session);
app.route("/api/admin", signatures);
app.route("/api/admin", books);
app.route("/api/admin", shelves);
app.route("/api/admin", shelfPhotos);
app.route("/api/admin", images);
app.route("/api/admin", lookup);
app.route("/api/admin", catalog);
app.route("/api/admin", scanBatches);
app.route("/api/admin", products);
app.route("/api/admin", gemini);
app.route("/api/admin", covers);
app.route("/api/public", publicBooks);

app.get("/api/health", (c) => c.json({ status: "ok" }));
app.notFound((c) => c.json({ error: "not_found" }, 404));
app.onError((_, c) => c.json({ error: "internal_error" }, 500));

export default app;
