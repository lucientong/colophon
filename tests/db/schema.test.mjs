import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test } from "node:test";

const directory = new URL("../../migrations/", import.meta.url);
const migrations = readdirSync(directory)
  .filter((file) => file.endsWith(".sql"))
  .sort()
  .map((file) => readFileSync(new URL(file, directory), "utf8"));
const fixtures = readFileSync(new URL("fixtures.sql", import.meta.url), "utf8");

let db;
beforeEach(() => {
  db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
  for (const migration of migrations) db.exec(migration);
  assert.equal(db.prepare("SELECT count(*) AS n FROM items").get().n, 0);
  db.exec(fixtures);
});

afterEach(() => {
  try {
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  } finally {
    db.close();
  }
});

function ids(sql) {
  return db
    .prepare(sql)
    .all()
    .map((row) => row.id)
    .sort();
}

test("same edition can have multiple physical copies but the import source is unique", () => {
  assert.deepEqual(ids("SELECT id FROM items WHERE identifier_norm = '9780000000002'"), [
    "plain",
    "signed",
  ]);
  db.exec("UPDATE items SET source_ref = 'legacy:42' WHERE id = 'plain'");
  assert.throws(
    () => db.exec("UPDATE items SET source_ref = 'legacy:42' WHERE id = 'signed'"),
    /UNIQUE/,
  );
  db.exec("DELETE FROM items WHERE id = 'plain'");
  assert.deepEqual(ids("SELECT id FROM public_signatures"), ["published"]);
});

test("new records default to private and invalid fields fail", () => {
  db.exec(`
    INSERT INTO items (id, media_type, title) VALUES ('new', 'figure', '白塔');
    INSERT INTO signatures (id, item_id, signer_name) VALUES ('new', 'signed', '潮声');
    INSERT INTO item_images (id, item_id, image_type, r2_key, thumb_r2_key)
      VALUES ('new', 'signed', 'detail', 'detail.webp', 'detail-thumb.webp');
  `);
  assert.equal(
    db.prepare("SELECT visibility FROM items WHERE id='new'").get().visibility,
    "private",
  );
  assert.equal(db.prepare("SELECT is_public FROM signatures WHERE id='new'").get().is_public, 0);
  assert.equal(db.prepare("SELECT is_public FROM item_images WHERE id='new'").get().is_public, 0);
  for (const invalid of [
    "media_type='unknown'",
    "visibility='other'",
    "status='lent'",
    "extra_metadata='[]'",
    "extra_metadata='oops'",
    "title=' '",
    "acquired_price_minor=-1",
    "acquired_price_minor=1.5",
  ]) {
    assert.throws(
      () => db.exec(`UPDATE items SET ${invalid} WHERE id='new'`),
      /constraint|JSON|INTEGER/i,
    );
  }
});

test("public rows exclude private activity, orphan photos and storage keys", () => {
  assert.deepEqual(ids("SELECT id FROM public_items"), ["plain", "signed"]);
  assert.deepEqual(ids("SELECT id FROM public_items WHERE has_signed = 1"), ["signed"]);
  assert.deepEqual(ids("SELECT id FROM public_signatures"), ["published"]);
  assert.deepEqual(ids("SELECT id FROM public_images"), ["cover", "ink"]);
  for (const view of ["public_items", "public_images", "public_signatures"]) {
    const rows = db.prepare(`SELECT * FROM ${view}`).all();
    assert.doesNotMatch(
      JSON.stringify(rows),
      /private-|r2_key|shelf|notes|acquired_|extra_metadata/,
    );
  }
  db.exec("UPDATE item_images SET is_public=0 WHERE id='ink'");
  assert.equal(db.prepare("SELECT image_id FROM public_signatures").get().image_id, null);
});

test("hiding the last public signature clears its badge and the previous image grant", () => {
  db.exec("UPDATE signatures SET is_public=0 WHERE id='published'");
  assert.deepEqual(ids("SELECT id FROM public_items WHERE has_signed = 1"), []);
  assert.deepEqual(ids("SELECT id FROM public_signatures"), []);
  db.exec("UPDATE signatures SET is_public=1 WHERE id='published'");
  assert.deepEqual(ids("SELECT id FROM public_images"), ["cover"]);
});

test("a photo shared with a private signer cannot be exposed via an image grant", () => {
  db.exec(`
    UPDATE signatures SET image_id='ink' WHERE id='private';
    UPDATE item_images SET is_public=1 WHERE id='ink';
  `);
  assert.deepEqual(ids("SELECT id FROM public_images"), ["cover"]);
  assert.equal(db.prepare("SELECT image_id FROM public_signatures").get().image_id, null);
  db.exec("DELETE FROM signatures WHERE id='private'");
  assert.deepEqual(ids("SELECT id FROM public_images"), ["cover"]);
});

test("replacing an image and withdrawing an item both reset grants", () => {
  db.exec("UPDATE item_images SET thumb_r2_key='new.webp' WHERE id='cover'");
  assert.deepEqual(ids("SELECT id FROM public_images"), ["ink"]);
  db.exec("UPDATE items SET visibility='private' WHERE id='signed'");
  assert.deepEqual(ids("SELECT id FROM public_items"), ["plain"]);
  db.exec("UPDATE items SET visibility='public' WHERE id='signed'");
  assert.deepEqual(ids("SELECT id FROM public_images"), []);
  assert.deepEqual(ids("SELECT id FROM public_signatures"), []);
});

test("one cover per copy, same-owner attachment, deleting a photo keeps the signature", () => {
  assert.throws(
    () => db.exec("UPDATE item_images SET image_type='cover' WHERE id='ink'"),
    /UNIQUE/,
  );
  assert.throws(
    () => db.exec("UPDATE signatures SET image_id='vault' WHERE id='published'"),
    /FOREIGN KEY/,
  );
  assert.throws(
    () => db.exec("UPDATE item_images SET item_id='plain' WHERE id='ink'"),
    /FOREIGN KEY/,
  );
  db.exec("DELETE FROM item_images WHERE id='ink'");
  assert.equal(db.prepare("SELECT image_id FROM public_signatures").get().image_id, null);
  db.exec("DELETE FROM items WHERE id='signed'");
  assert.deepEqual(ids("SELECT id FROM item_images"), ["vault"]);
  assert.deepEqual(ids("SELECT id FROM signatures"), ["unlisted", "vault-entry"]);
});

test("shelf and tag deletion do not delete the objects they describe", () => {
  db.exec(`
    INSERT INTO tags VALUES ('tag','沿海');
    INSERT INTO item_tags VALUES ('signed','tag');
    DELETE FROM tags;
    DELETE FROM shelf_slots;
  `);
  assert.equal(db.prepare("SELECT count(*) AS n FROM item_tags").get().n, 0);
  assert.deepEqual(ids("SELECT id FROM items WHERE shelf_slot_id IS NULL"), [
    "plain",
    "secret",
    "signed",
  ]);
});

test("conditional revision updates let callers distinguish stale writes", () => {
  const save = db.prepare(`
    UPDATE items SET title=?, revision=revision+1, updated_at=CURRENT_TIMESTAMP
    WHERE id=? AND revision=?
  `);
  assert.equal(save.run("星港图鉴", "signed", 1).changes, 1);
  assert.equal(save.run("旧标题", "signed", 1).changes, 0);
  assert.equal(db.prepare("SELECT title FROM items WHERE id='signed'").get().title, "星港图鉴");
});

test("draft outcomes stay independent and a deleted item does not reopen its draft", () => {
  assert.throws(() => db.exec("UPDATE ingestion_drafts SET created_item_id='plain'"), /CHECK/);
  db.exec(`
    UPDATE ingestion_drafts SET status='rejected' WHERE id='two';
    UPDATE ingestion_drafts SET status='approved', created_item_id='plain' WHERE id='one';
    DELETE FROM items WHERE id='plain';
  `);
  assert.deepEqual(
    ids("SELECT id FROM ingestion_drafts WHERE batch_id='group' AND status='rejected'"),
    ["two"],
  );
  assert.deepEqual(
    ids("SELECT id FROM ingestion_drafts WHERE status='approved' AND created_item_id IS NULL"),
    ["one"],
  );
});

test("deleting or detaching a signature cannot leave a reusable image grant", () => {
  db.exec(`
    UPDATE signatures SET image_id=NULL WHERE id='published';
    DELETE FROM signatures WHERE id='private';
  `);
  assert.deepEqual(
    ids("SELECT id FROM item_images WHERE id IN ('ink','hidden') AND is_public=1"),
    [],
  );
  db.exec(`
    INSERT INTO signatures (id, item_id, signer_name, image_id, is_public)
      VALUES ('new', 'signed', '新签名', 'ink', 1);
    UPDATE item_images SET image_type='detail' WHERE id='hidden';
  `);
  assert.deepEqual(ids("SELECT id FROM public_images"), ["cover"]);
});

test("changing an authorized signature photo into a detail shot requires fresh consent", () => {
  db.exec("UPDATE item_images SET image_type='detail' WHERE id='ink'");
  assert.equal(db.prepare("SELECT is_public FROM item_images WHERE id='ink'").get().is_public, 0);
  assert.deepEqual(ids("SELECT id FROM public_images"), ["cover"]);
  assert.equal(db.prepare("SELECT image_id FROM public_signatures").get().image_id, null);
});

test("unbinding a shelf preserves drafts, removing a draft preserves the catalog", () => {
  db.exec(`
    UPDATE ingestion_drafts SET status='approved', created_item_id='signed' WHERE id='one';
    DELETE FROM shelf_slots WHERE id='shelf';
  `);
  assert.equal(
    db.prepare("SELECT created_item_id FROM ingestion_drafts WHERE id='one'").get().created_item_id,
    "signed",
  );
  db.exec("DELETE FROM ingestion_drafts WHERE id='one'");
  assert.deepEqual(ids("SELECT id FROM ingestion_drafts"), ["two"]);
  assert.deepEqual(ids("SELECT id FROM public_images"), ["cover", "ink"]);
});
