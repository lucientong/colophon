-- Keep visitor queries on a fixed column list. Never expose storage keys.
CREATE VIEW public_items AS
SELECT i.id, i.media_type, i.title, i.original_title, i.creator, i.publisher_or_label,
       i.region, i.language, i.release_year, i.edition_note,
       EXISTS (SELECT 1 FROM signatures s WHERE s.item_id = i.id AND s.is_public = 1) AS has_signed
FROM items i
WHERE i.visibility = 'public';

-- A photo shared by multiple signers is hidden if even one entry is private.
CREATE VIEW public_images AS
SELECT p.id, p.item_id, p.image_type, p.caption, p.sort_order
FROM item_images p
JOIN public_items i ON i.id = p.item_id
WHERE p.is_public = 1
  AND NOT EXISTS (SELECT 1 FROM signatures s WHERE s.image_id = p.id AND s.is_public = 0)
  AND (p.image_type <> 'signature' OR EXISTS (
    SELECT 1 FROM signatures s WHERE s.image_id = p.id AND s.item_id = i.id AND s.is_public = 1
  ));

CREATE VIEW public_signatures AS
SELECT s.id, s.item_id, s.signer_name, s.signed_date, s.signed_location,
       s.inscription, s.story_note, p.id AS image_id
FROM signatures s
JOIN public_items i ON i.id = s.item_id
LEFT JOIN public_images p ON p.id = s.image_id
WHERE s.is_public = 1;

-- A republished item must not resurrect old grants.
CREATE TRIGGER revoke_item_grants AFTER UPDATE OF visibility ON items
WHEN OLD.visibility = 'public' AND NEW.visibility = 'private'
BEGIN
  UPDATE item_images SET is_public = 0 WHERE item_id = NEW.id;
  UPDATE signatures SET is_public = 0 WHERE item_id = NEW.id;
END;

CREATE TRIGGER revoke_replaced_image AFTER UPDATE OF r2_key, thumb_r2_key, item_id, image_type ON item_images
WHEN OLD.r2_key <> NEW.r2_key OR OLD.thumb_r2_key <> NEW.thumb_r2_key
  OR OLD.item_id <> NEW.item_id OR OLD.image_type <> NEW.image_type
BEGIN
  UPDATE item_images SET is_public = 0 WHERE id = NEW.id;
END;

CREATE TRIGGER revoke_signature_photo AFTER UPDATE OF is_public, image_id ON signatures
WHEN NEW.is_public = 0 OR OLD.image_id IS NOT NEW.image_id
BEGIN
  UPDATE item_images SET is_public = 0 WHERE id = OLD.image_id OR id = NEW.image_id;
END;

CREATE TRIGGER revoke_deleted_signature_photo AFTER DELETE ON signatures
BEGIN
  UPDATE item_images SET is_public = 0 WHERE id = OLD.image_id;
END;
