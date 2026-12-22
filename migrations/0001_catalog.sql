-- A physical copy or a whole gacha series belongs to at most one shelf slot.
CREATE TABLE shelf_slots (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  room TEXT,
  photo_r2_key TEXT,
  thumb_r2_key TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;

CREATE TABLE items (
  id TEXT PRIMARY KEY,
  media_type TEXT NOT NULL CHECK (media_type IN ('book','vinyl','game','figure','gacha','other')),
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

CREATE TABLE tags (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
) STRICT;

CREATE TABLE item_tags (
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (item_id, tag_id)
) STRICT;
CREATE INDEX idx_item_tags_tag ON item_tags(tag_id);

-- One candidate per row. Deleting a confirmed item must not reopen its draft.
CREATE TABLE ingestion_drafts (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('barcode','ai_photo')),
  raw_input TEXT,
  parsed_payload TEXT NOT NULL CHECK (json_valid(parsed_payload)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  created_item_id TEXT REFERENCES items(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (created_item_id IS NULL OR status = 'approved')
) STRICT;
CREATE INDEX idx_drafts_batch ON ingestion_drafts(batch_id, status);
CREATE INDEX idx_drafts_item ON ingestion_drafts(created_item_id);
