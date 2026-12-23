-- Keep foreign keys enabled throughout the D1 migration transaction.
-- Stage children before deleting signatures (which revokes photo grants).
-- Preserve rowids used to break ties in catalog, photo and signature ordering.
CREATE TABLE saved_items AS SELECT rowid AS saved_rowid, * FROM items;
CREATE TABLE saved_item_tags AS SELECT rowid AS saved_rowid, * FROM item_tags;
CREATE TABLE saved_item_images AS SELECT rowid AS saved_rowid, * FROM item_images;
CREATE TABLE saved_signatures AS SELECT rowid AS saved_rowid, * FROM signatures;

CREATE TABLE saved_draft_links AS
SELECT id, created_item_id FROM ingestion_drafts WHERE created_item_id IS NOT NULL;
CREATE UNIQUE INDEX saved_draft_id ON saved_draft_links(id);

DELETE FROM signatures;
DELETE FROM item_images;
DELETE FROM item_tags;
UPDATE ingestion_drafts SET created_item_id = NULL WHERE created_item_id IS NOT NULL;
DROP TABLE items;

CREATE TABLE items (
  id TEXT PRIMARY KEY,
  media_type TEXT NOT NULL CHECK (media_type IN ('book','vinyl','game','figure','gacha','model_kit','other')),
  title TEXT NOT NULL CHECK (length(trim(title)) > 0),
  original_title TEXT,
  creator TEXT,
  publisher_or_label TEXT,
  region TEXT,
  language TEXT,
  release_year INTEGER,
  identifier_type TEXT,
  identifier_value TEXT,
  identifier_norm TEXT,
  source_ref TEXT UNIQUE,
  edition_note TEXT,
  shelf_slot_id TEXT REFERENCES shelf_slots(id) ON DELETE SET NULL,
  shelf_location TEXT,
  status TEXT NOT NULL DEFAULT 'owned' CHECK (status IN ('owned','preorder','wishlist')),
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','public')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  acquired_date TEXT,
  acquired_price_minor INTEGER CHECK (acquired_price_minor >= 0),
  acquired_currency TEXT NOT NULL DEFAULT 'CNY',
  notes TEXT,
  extra_metadata TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra_metadata) AND json_type(extra_metadata) = 'object'),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;

-- Only source_ref deduplicates imports. Two copies can share one barcode.
CREATE INDEX idx_items_identifier ON items(identifier_norm);
CREATE INDEX idx_items_media_type ON items(media_type);
CREATE INDEX idx_items_visibility ON items(visibility);
CREATE INDEX idx_items_status ON items(status);
CREATE INDEX idx_items_region ON items(region);
CREATE INDEX idx_items_shelf_slot ON items(shelf_slot_id);

INSERT INTO items (
  rowid, id, media_type, title, original_title, creator, publisher_or_label, region, language,
  release_year, identifier_type, identifier_value, identifier_norm, source_ref, edition_note,
  shelf_slot_id, shelf_location, status, visibility, revision, acquired_date,
  acquired_price_minor, acquired_currency, notes, extra_metadata, created_at, updated_at
) SELECT * FROM saved_items;
DROP TABLE saved_items;

INSERT INTO item_tags (
  rowid, item_id, tag_id
) SELECT * FROM saved_item_tags;
DROP TABLE saved_item_tags;

INSERT INTO item_images (
  rowid, id, item_id, image_type, is_public, r2_key, thumb_r2_key, caption, sort_order,
  created_at
) SELECT * FROM saved_item_images;
DROP TABLE saved_item_images;

INSERT INTO signatures (
  rowid, id, item_id, signer_name, signed_date, signed_location, inscription, story_note,
  image_id, is_public, created_at
) SELECT * FROM saved_signatures;
DROP TABLE saved_signatures;

UPDATE ingestion_drafts
SET created_item_id = (SELECT created_item_id FROM saved_draft_links WHERE id = ingestion_drafts.id)
WHERE id IN (SELECT id FROM saved_draft_links);
DROP TABLE saved_draft_links;

-- A republished item must not resurrect old grants.
CREATE TRIGGER revoke_item_grants AFTER UPDATE OF visibility ON items
WHEN OLD.visibility = 'public' AND NEW.visibility = 'private'
BEGIN
  UPDATE item_images SET is_public = 0 WHERE item_id = NEW.id;
  UPDATE signatures SET is_public = 0 WHERE item_id = NEW.id;
END;
