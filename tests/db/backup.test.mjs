import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

const prefix = "item-images/v1/00000000-0000-4000-8000-000000000000";
const sql = `PRAGMA defer_foreign_keys=TRUE;
INSERT INTO "tags" ("id","name") VALUES('t',replace(replace('A\\r\\nB','\\r',char(13)),'\\n',char(10)));
INSERT INTO "signatures" ("id","item_id","signer_name","is_public","image_id") VALUES('s','a','guest',1,'p');
INSERT INTO item_images(id,item_id,image_type,is_public,r2_key,thumb_r2_key)
VALUES('p','a','signature',1,'${prefix}/full.webp','${prefix}/thumb.webp');
INSERT INTO items(id,title,media_type,visibility,notes) VALUES('a','A''s book','book','public','hidden;ATTACH'),('b','B','game','private',NULL);
INSERT INTO shelf_slots(id,code,name,photo_r2_key) VALUES('s','a','架','shelf.webp');`;
const pixel = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "colophon-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = (name) => join(root, name);
  const cli = (...args) =>
    spawnSync(
      process.execPath,
      ["--experimental-strip-types", "scripts/backup.mjs", args.shift(), ...args.map(path)],
      { encoding: "utf8" },
    );
  mkdirSync(path(`source/objects/${prefix}`), { recursive: true });
  writeFileSync(path("source/catalog.sql"), sql);
  writeFileSync(
    path("source/counts.json"),
    JSON.stringify({
      shelf_slots: 1,
      items: 2,
      tags: 1,
      item_tags: 0,
      ingestion_drafts: 0,
      item_images: 1,
      signatures: 1,
      public_items: 1,
      public_signatures: 1,
      public_images: 1,
    }),
  );
  for (const file of ["shelf.webp", `${prefix}/full.webp`, `${prefix}/thumb.webp`])
    writeFileSync(path(`source/objects/${file}`), pixel);
  assert.equal(cli("keygen", "key").status, 0);
  return { path, cli };
}

test("encrypted offline rehearsal preserves grants, private data and both image sizes", (t) => {
  const { path, cli } = fixture(t);
  const pack = cli("pack", "key", "source", "vault");
  assert.equal(pack.status, 0, pack.stderr);
  assert.equal(JSON.parse(pack.stdout).objects, 3);
  assert.equal(readFileSync(path("vault/sql")).includes("hidden"), false);
  assert.equal(readFileSync(path("vault/0")).includes(pixel), false);
  const restore = cli("restore", "key", "vault", "out");
  assert.equal(restore.status, 0, restore.stderr);
  assert.equal(restore.stdout, pack.stdout);
  assert.equal(readFileSync(path("out/catalog.sql"), "utf8"), sql);
  for (const name of ["full", "thumb"])
    assert.deepEqual(readFileSync(path(`out/objects/${prefix}/${name}.webp`)), pixel);
  const db = new DatabaseSync(path("out/catalog.sqlite"), { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT name FROM tags").get().name, "A\r\nB");
    assert.equal(db.prepare("SELECT count(*) n FROM public_items").get().n, 1);
    assert.equal(db.prepare("SELECT image_id FROM public_signatures").get().image_id, "p");
    assert.equal(db.prepare("SELECT notes FROM items WHERE id='a'").get().notes, "hidden;ATTACH");
  } finally {
    db.close();
  }
  assert.equal(cli("restore", "key", "vault", "out").status, 1);
  assert.equal(readFileSync(path("out/catalog.sql"), "utf8"), sql);
});

test("invalid SQL, inconsistent grants, missing references and unsafe paths fail closed", (t) => {
  const { path, cli } = fixture(t);
  function fails(data) {
    writeFileSync(path("source/catalog.sql"), data);
    const result = cli("pack", "key", "source", "vault");
    assert.equal(result.status, 1);
    assert.equal(result.stderr.includes("hidden"), false);
    assert.equal(existsSync(path("vault")), false);
  }
  fails(sql.replace(/INSERT INTO "tags".+;/, ""));
  fails(sql.replace("'s','a'", "'s','b'"));
  fails(sql.replace("'public'", "'private'"));
  fails(sql.replace("'guest',1", "'guest',0"));
  fails(sql.replace("shelf.webp", "../shelf.webp"));
  fails(`${sql}ATTACH DATABASE '${path("outside")}' AS extra;`);
  fails(`${sql}--'\nATTACH DATABASE '${path("outside")}' AS extra;--'`);
  assert.equal(existsSync(path("outside")), false);
  writeFileSync(path("source/objects/orphan"), pixel);
  fails(sql);
  rmSync(path("source/objects/orphan"));
  writeFileSync(path("source/objects/shelf.webp"), "invalid");
  fails(sql);
  rmSync(path("source/objects/shelf.webp"));
  fails(sql);
  symlinkSync(path(`source/objects/${prefix}/full.webp`), path("source/objects/shelf.webp"));
  fails(sql);
  rmSync(path("source/objects/shelf.webp"));
  writeFileSync(path("source/objects/shelf.webp"), pixel);
  chmodSync(path("key"), 0o644);
  fails(sql);
});

test("wrong key, mixed snapshots, corrupt and truncated records leave no restored files", (t) => {
  const { path, cli } = fixture(t);
  assert.equal(cli("pack", "key", "source", "vault").status, 0);
  assert.equal(cli("keygen", "other").status, 0);
  function fails(key = "key") {
    assert.equal(cli("restore", key, "vault", "out").status, 1);
    assert.equal(existsSync(path("out")), false);
  }
  fails("other");
  for (const file of ["sql", "manifest", "0"]) {
    const bytes = readFileSync(path(`vault/${file}`));
    writeFileSync(path(`vault/${file}`), bytes.subarray(1));
    fails();
    writeFileSync(path(`vault/${file}`), bytes);
  }
  writeFileSync(path("source/catalog.sql"), sql.replace("hidden", "new"));
  assert.equal(cli("pack", "key", "source", "new").status, 0);
  writeFileSync(path("vault/sql"), readFileSync(path("new/sql")));
  fails();
});

test("a former detail retained as a cover can still be packed and restored", (t) => {
  const { path, cli } = fixture(t);
  writeFileSync(
    path("source/catalog.sql"),
    sql.replace("'signature',1", "'cover',1").replace("'guest',1,'p'", "'guest',1,NULL"),
  );
  const full = Buffer.from(pixel);
  full.writeUInt16LE(2000, 26);
  writeFileSync(path(`source/objects/${prefix}/full.webp`), full);
  assert.equal(cli("pack", "key", "source", "vault").status, 0);
  assert.equal(cli("restore", "key", "vault", "out").status, 0);
  assert.deepEqual(readFileSync(path(`out/objects/${prefix}/full.webp`)), full);
});
