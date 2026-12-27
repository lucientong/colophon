// The original image_type CHECK predates title pages. Keep the photograph as a
// detail, and point to it from its book. Never infer a role from an old caption,
// an obi (belly band), or a linked signature. Use only after access filtering.
export const titlePagePath = "$._colophon_title_page";
export const imageRole = `CASE WHEN a.media_type='book' AND p.image_type='detail'
  AND p.id=json_extract(a.extra_metadata,'${titlePagePath}')
  AND NOT EXISTS(SELECT 1 FROM signatures WHERE image_id=p.id)
  THEN 'title_page' ELSE p.image_type END`;
