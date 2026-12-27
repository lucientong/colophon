import type { Hono } from "hono";
import type { Book } from "../shared/books.ts";
import type { BookEnv } from "./books.ts";
import { imageRole } from "./image-role.ts";
import { type PurchaseRow, purchaseData } from "./purchase.ts";

// Enumerate the owner-visible catalogue, not the database. Do not expose object keys,
// internal consent flags, raw metadata, references, or any unfinished scans.
export function registerExport(
  books: Hono<BookEnv>,
  itemsSql: string,
  item: (row: unknown) => Book,
) {
  books.get("/export", async (c) => {
    const db = c.env.DB;
    const page = c.req.query("page");
    if (page === "versions") {
      const [items, shelves] = await db.batch([
        db.prepare("SELECT id,revision FROM items ORDER BY id"),
        db.prepare("SELECT id,updated_at FROM shelf_slots ORDER BY id"),
      ]);
      return c.json({ items: items?.results, shelves: shelves?.results });
    }
    if (!page || !/^(0|[1-9]\d{0,6})$/.test(page)) return c.json({ error: "invalid_input" }, 400);
    const size = 100;
    const [items, shelves, signatures, images] = await db.batch(
      [
        `${itemsSql} ORDER BY i.id`,
        "SELECT id,code,name,room,notes,photo_r2_key IS NOT NULL AS has_photo,created_at,updated_at FROM shelf_slots ORDER BY id",
        "SELECT id,item_id,signer_name,signed_date,signed_location,inscription,story_note,image_id,is_public,created_at FROM signatures ORDER BY id",
        `SELECT p.id,p.item_id,${imageRole} AS image_type,p.is_public,p.caption,p.sort_order,p.created_at FROM item_images p JOIN items a ON a.id=p.item_id ORDER BY p.id`,
      ].map((sql) => db.prepare(`${sql} LIMIT ? OFFSET ?`).bind(size, Number(page) * size)),
    );
    if (!items || !shelves || !signatures || !images) throw new Error("Incomplete export");
    const records = items.results.map((entry) => {
      const { acquired_currency, acquired_date, acquired_price_minor, purchase_extra, ...fields } =
        entry as PurchaseRow;
      const purchase = purchaseData({
        acquired_currency,
        acquired_date,
        acquired_price_minor,
        purchase_extra,
      });
      if (!purchase) throw new Error("Unsupported purchase record");
      return {
        ...item(fields),
        ...(purchase.currency !== "CNY" || Object.keys(purchase).length > 1 ? { purchase } : {}),
      };
    });
    return c.json({
      items: records,
      shelves: shelves.results,
      signatures: signatures.results,
      images: images.results,
      more: [items, shelves, signatures, images].some((part) => part.results.length === size),
    });
  });
}
