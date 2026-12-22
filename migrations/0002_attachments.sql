CREATE TABLE item_images (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  image_type TEXT NOT NULL CHECK (image_type IN ('cover','spine','signature','obi','detail')),
  is_public INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0,1)),
  r2_key TEXT NOT NULL UNIQUE,
  thumb_r2_key TEXT NOT NULL UNIQUE,
  caption TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (r2_key <> thumb_r2_key),
  UNIQUE (item_id, id)
) STRICT;
CREATE UNIQUE INDEX one_cover ON item_images(item_id) WHERE image_type = 'cover';

CREATE TABLE signatures (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  signer_name TEXT NOT NULL CHECK (length(trim(signer_name)) > 0),
  signed_date TEXT,
  signed_location TEXT,
  inscription TEXT,
  story_note TEXT,
  image_id TEXT REFERENCES item_images(id) ON DELETE SET NULL,
  is_public INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- The composite key enforces ownership. The simple key above clears only
  -- image_id on deletion so the signature stays attached to its item.
  FOREIGN KEY (item_id, image_id) REFERENCES item_images(item_id, id)
) STRICT;
CREATE INDEX idx_signatures_item ON signatures(item_id, is_public);
CREATE INDEX idx_signatures_image ON signatures(image_id, is_public);
