import { type Context, Hono } from "hono";
import type { Media } from "../shared/media.ts";
import { publicMetadata, publicTextKeys } from "../shared/public-media.ts";
import type { BookEnv } from "./books.ts";
import { cover, fullSignature, vaultImage } from "./grants.ts";
import { imageRole } from "./image-role.ts";

type Env = {
  Bindings: BookEnv["Bindings"] & {
    PHOTOS: { get(key: string): Promise<{ body: ReadableStream } | null> };
  };
};
export const publicBooks = new Hono<Env>();

// Read only display attributes from the archive, never variants, notes, tags or import IDs.
// SQLite -> preserves JSON booleans, unlike json_extract.
const attributes = Object.entries(publicTextKeys).flatMap(([media, keys]) => {
  const cols: string[] = [...keys];
  if (media === "vinyl") cols.push("has_obi", "format", "packaging");
  if (media === "model_kit") cols.push("display_style", "kit_type", "set_number", "piece_count");
  if (!cols.length) return [];
  return [
    `WHEN '${media}' THEN json_object(${cols.map((key) => `'${key}', a.extra_metadata -> '$.${key}'`).join(",")})`,
  ];
});
const fields = `i.id, i.media_type, i.title, i.original_title, i.creator, i.publisher_or_label,
  i.region, i.language, i.release_year, i.edition_note, i.has_signed,
  CASE i.media_type ${attributes.join(" ")} ELSE '{}' END AS display_json,
  (SELECT p.id FROM public_images p WHERE p.item_id=i.id AND ${cover}) AS cover_id,
  (SELECT p.id FROM public_images p WHERE i.media_type='book' AND p.item_id=i.id
    AND p.image_type='spine' AND ${vaultImage} ORDER BY p.sort_order,p.id LIMIT 1) AS spine_id`;
const source = "FROM public_items i JOIN items a ON a.id=i.id";
function summary(value: unknown) {
  const { display_json, has_signed, spine_id, ...row } = value as {
    media_type: Media;
    display_json: string;
    spine_id: string | null;
    has_signed: number;
  };
  return {
    ...row,
    ...(spine_id ? { spine_id } : {}),
    metadata: publicMetadata(row.media_type, JSON.parse(display_json)),
    has_signed: has_signed === 1,
  };
}
async function list(c: Context<Env>) {
  if (!c.env?.DB) return c.json({ error: "unavailable" }, 503);
  const rows = await c.env.DB.prepare(`SELECT ${fields} ${source} ORDER BY i.title, i.id`).all();
  return c.json({ items: rows.results.map(summary) });
}

publicBooks.get("/items", list);
publicBooks.get("/index", list);
publicBooks.get("/items/:id", async (c) => {
  if (!c.env?.DB) return c.json({ error: "unavailable" }, 503);
  const { results } = await c.env.DB.prepare(`SELECT ${fields},
    (SELECT json_group_array(json_object('id',p.id,'image_type',${imageRole}) ORDER BY p.sort_order,p.id)
      FROM public_images p WHERE p.item_id=i.id AND ${vaultImage}) AS images_json,
    (SELECT json_group_array(CASE WHEN ${fullSignature}
      THEN json_object('signer_name',s.signer_name,'signed_date',s.signed_date,
        'signed_location',s.signed_location,'inscription',s.inscription,'story_note',s.story_note,
        'image_id',(SELECT p.id FROM public_images p WHERE p.id=s.image_id
          AND p.item_id=i.id AND p.image_type='signature' AND ${vaultImage}))
      ELSE json_object('signer_name',s.signer_name) END)
      FROM public_signatures s WHERE s.item_id=i.id) AS signatures_json
    ${source} WHERE i.id=?`)
    .bind(c.req.param("id"))
    .all();
  if (!results.length) return c.json({ error: "not_found" }, 404);
  const { signatures_json, images_json, ...row } = results[0] as {
    signatures_json: string;
    images_json: string;
    has_signed: number;
  };
  const images = JSON.parse(images_json);
  const entries: Record<string, string | null>[] = JSON.parse(signatures_json);
  const signatures = entries.map((entry) =>
    Object.fromEntries(Object.entries(entry).filter(([, value]) => value?.trim())),
  );
  return c.json({ item: { ...summary(row), signatures, ...(images.length ? { images } : {}) } });
});

publicBooks.get("/images/:id", async (c) => {
  const size = c.req.query("size");
  const missing = () => c.json({ error: "not_found" }, 404);
  if (!c.env?.DB || !c.env.PHOTOS || (size !== "thumb" && size !== "full")) return missing();
  const { results } = await c.env.DB.prepare(`SELECT src.r2_key,src.thumb_r2_key
 FROM public_images p JOIN item_images src ON p.id=src.id
 JOIN items a ON a.id=p.item_id
 WHERE p.id=? AND (${cover} OR ${vaultImage})`)
    .bind(c.req.param("id"))
    .all();
  const row = results[0] as { r2_key: string; thumb_r2_key: string } | undefined;
  if (!row) return missing();
  const image = await c.env.PHOTOS.get(size === "thumb" ? row.thumb_r2_key : row.r2_key);
  if (!image) return missing();
  return c.body(image.body, 200, {
    "Content-Type": "image/webp",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  });
});
