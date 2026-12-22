-- Synthetic fixtures only. These object names do not point to real uploads.
INSERT INTO shelf_slots (id, code, name, photo_r2_key)
VALUES ('shelf', 'A-1', '测试书架', 'test/shelf.webp');

INSERT INTO items (id, media_type, title, identifier_value, identifier_norm, visibility, notes, shelf_slot_id)
VALUES
  ('signed', 'book', '雾港图鉴', '0-000-00000-0', '9780000000002', 'public', 'private-note', 'shelf'),
  ('plain', 'book', '雾港图鉴', '9780000000002', '9780000000002', 'public', NULL, NULL),
  ('secret', 'book', 'private-title', NULL, NULL, 'private', NULL, 'shelf');

INSERT INTO item_images (id, item_id, image_type, is_public, r2_key, thumb_r2_key) VALUES
  ('cover', 'signed', 'cover', 1, 'cover.webp', 'cover-thumb.webp'),
  ('ink', 'signed', 'signature', 1, 'ink.webp', 'ink-thumb.webp'),
  ('hidden', 'signed', 'signature', 1, 'hidden.webp', 'hidden-thumb.webp'),
  ('detached', 'signed', 'signature', 1, 'detached.webp', 'detached-thumb.webp'),
  ('vault', 'secret', 'cover', 1, 'vault.webp', 'vault-thumb.webp');

INSERT INTO signatures (id, item_id, signer_name, is_public, image_id) VALUES
  ('published', 'signed', '墨舟', 1, 'ink'),
  ('private', 'signed', 'private-signer', 0, 'hidden'),
  ('unlisted', 'plain', 'private-other', 0, NULL),
  ('vault-entry', 'secret', 'private-entry', 1, NULL);

INSERT INTO ingestion_drafts (id, batch_id, source_type, parsed_payload)
VALUES ('one', 'group', 'ai_photo', '{"title":"潮间带"}'),
       ('two', 'group', 'ai_photo', '{"title":"港口年鉴"}');
