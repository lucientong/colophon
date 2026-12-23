import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

function sql(path) {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

const upgrade = sql("../../migrations/0004_model_kit.sql");
const insertKit = "INSERT INTO items (id, media_type, title) VALUES ('kit','model_kit','试作机')";

function snapshot(db) {
  const schema = db.prepare("SELECT type,name,sql FROM sqlite_schema ORDER BY type,name").all();
  const data = {};
  for (const { type, name } of schema) {
    if (type === "table")
      data[name] = db.prepare(`SELECT rowid,* FROM ${name} ORDER BY rowid`).all();
    if (type === "view") data[name] = db.prepare(`SELECT * FROM ${name} ORDER BY id`).all();
  }
  assert.equal(db.prepare("PRAGMA foreign_keys").get().foreign_keys, 1);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  return { schema, data };
}

for (const populated of [false, true]) {
  test(`0004 preserves the ${populated ? "populated" : "empty"} 0003 catalog and grants`, (t) => {
    const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
    t.after(() => db.close());
    for (const name of ["0001_catalog", "0002_attachments", "0003_public_access"]) {
      db.exec(sql(`../../migrations/${name}.sql`));
    }
    if (populated) {
      db.exec(sql("fixtures.sql"));
      db.exec(`
        INSERT INTO tags VALUES ('tag','虚构标签');
        INSERT INTO item_tags VALUES ('signed','tag');
        UPDATE ingestion_drafts SET status='approved', created_item_id='signed' WHERE id='one';
        UPDATE items SET rowid=91, revision=7, source_ref='test:1',
          extra_metadata='{"example":true}', acquired_price_minor=250 WHERE id='signed';
        UPDATE item_images SET rowid=92 WHERE id='ink';
        UPDATE signatures SET rowid=93 WHERE id='published';
      `);
      for (const type of ["figure", "other", "gacha", "game", "vinyl"]) {
        db.prepare("INSERT INTO items (id,media_type,title) VALUES (?,?,?)").run(type, type, type);
      }
    }
    assert.throws(() => db.exec(insertKit), /CHECK/);
    const before = snapshot(db);
    db.exec("BEGIN");
    db.exec(upgrade);
    db.exec(insertKit);
    assert.throws(() => db.exec(insertKit), /UNIQUE/);
    db.exec("ROLLBACK");
    assert.deepEqual(snapshot(db), before);

    db.exec("BEGIN");
    db.exec(upgrade);
    db.exec("COMMIT");
    const items = before.schema.find((entry) => entry.name === "items");
    items.sql = items.sql.replace("'gacha','other'", "'gacha','model_kit','other'");
    assert.deepEqual(snapshot(db), before);

    db.exec(insertKit);
    assert.equal(
      db.prepare("SELECT visibility FROM items WHERE id='kit'").get().visibility,
      "private",
    );
    assert.throws(() => db.exec("UPDATE items SET media_type='unknown' WHERE id='kit'"), /CHECK/);
    if (populated) {
      db.exec("DELETE FROM items WHERE id='signed'");
      for (const table of ["item_tags", "item_images", "signatures"]) {
        assert.deepEqual(db.prepare(`SELECT * FROM ${table} WHERE item_id='signed'`).all(), []);
      }
      const draft = db
        .prepare("SELECT status,created_item_id FROM ingestion_drafts WHERE id='one'")
        .get();
      assert.equal(draft.status, "approved");
      assert.equal(draft.created_item_id, null);
      snapshot(db);
    }
  });
}
