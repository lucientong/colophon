import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "colophon-import-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "records.json");
  const map = join(dir, "map.json");
  const path = join(dir, "local.preview.sqlite");
  const records = readFileSync("tests/fixtures/import/records.json", "utf8");
  const config = readFileSync("tests/fixtures/import/map.json", "utf8");
  writeFileSync(file, records);
  writeFileSync(map, config);
  function run(target, status = 0) {
    const result = spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "scripts/import-preview.mjs",
        file,
        map,
        ...(target ? ["--rehearse", target] : []),
      ],
      { encoding: "utf8" },
    );
    assert.equal(result.status, status, result.stderr);
    return result.stdout && JSON.parse(result.stdout);
  }
  return { file, map, path, run, records, config };
}

test("read-only preview reports missing files, unused fields and mapping typos without values", (t) => {
  const { file, map, path, run, config, records } = fixture(t);
  const mapping = JSON.parse(config);
  mapping.fields.creator = "创作人";
  writeFileSync(map, JSON.stringify(mapping));
  const report = run();
  assert.equal(report.candidates, 20);
  assert.equal(report.inserted, 0);
  assert.equal(existsSync(path), false);
  assert.deepEqual(report.mapping, mapping.fields);
  assert.deepEqual(report.absentColumns, ["创作人"]);
  assert.deepEqual(report.unmappedFields, [{ row: 20, fields: ["待确认"] }]);
  assert.equal(report.missingImages.length, 20);
  assert.deepEqual(report.missingImages[0], { row: 1, image: 1 });
  assert.doesNotMatch(JSON.stringify(report), /海岬|absent.webp|示例字段|demo/);
  assert.equal(readFileSync(file, "utf8"), records);
});

test("two passes preserve 20 private copies across seven media and conflicting edits block the entire batch", (t) => {
  const { file, path, run, records } = fixture(t);
  assert.equal(run(path).inserted, 20);
  const original = readFileSync(path);
  const again = run(path);
  assert.equal(again.inserted, 0);
  assert.equal(again.duplicates.length, 20);
  const [first] = JSON.parse(records);
  writeFileSync(
    file,
    JSON.stringify([
      { ...first, 编号: 21 },
      { ...first, 标题: "冲突" },
    ]),
  );
  const conflict = run(path, 2);
  assert.deepEqual(conflict.conflicts, [2]);
  assert.equal(conflict.inserted, 0);
  assert.deepEqual(readFileSync(path), original);
  const db = new DatabaseSync(path, { readOnly: true });
  t.after(() => db.close());
  const count = (sql) => db.prepare(sql).get().n;
  assert.equal(count("SELECT count(*) n FROM items WHERE visibility='private'"), 20);
  assert.equal(count("SELECT count(DISTINCT media_type) n FROM items"), 7);
  assert.equal(count("SELECT count(*) n FROM items WHERE identifier_norm='9780306406157'"), 3);
  assert.equal(
    count("SELECT count(*) n FROM items WHERE extra_metadata->>'$.build_status'='completed'"),
    1,
  );
  assert.equal(count("SELECT count(*) n FROM item_images"), 0);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("invalid metadata or duplicate conflicts abort writes, image checks never import a file", (t) => {
  const { file, path, run, records } = fixture(t);
  const kit = JSON.parse(records)[12];
  const item = {
    ...kit,
    照片: ["records.json", "../outside.webp", "https://example.invalid/photo"],
  };
  writeFileSync(
    file,
    JSON.stringify([
      item,
      item,
      { ...item, 标题: "冲突" },
      { ...item, 状态: "preorder" },
      { ...item, 属性: { private: "no" } },
      { ...item, 编号: null },
      { ...item, 状态: "sold" },
    ]),
  );
  const report = run(path, 2);
  assert.deepEqual(report.duplicates, [2]);
  assert.deepEqual(report.conflicts, [3]);
  assert.deepEqual(
    report.invalid.map((row) => row.field),
    ["metadata", "metadata", "old_id", "status"],
  );
  assert.equal(report.imagesImported, 0);
  assert.equal(report.filesFound, 3);
  assert.equal(report.missingImages.length, 6);
  assert.equal(existsSync(path), false);
  writeFileSync(file, Buffer.from([0xff]));
  run(path, 1);
  assert.equal(existsSync(path), false);
});

test("even a matching filename cannot turn an unrelated SQLite file or symlink into rehearsal storage", (t) => {
  const { path, run } = fixture(t);
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE items(id TEXT PRIMARY KEY)");
  db.close();
  const original = readFileSync(path);
  run(path, 1);
  const link = `${path}.preview.sqlite`;
  symlinkSync(path, link);
  run(link, 1);
  run("remote", 1);
  assert.deepEqual(readFileSync(path), original);
});

test("sources and legacy IDs containing separators stay distinct and raw identifiers are omitted", (t) => {
  const { file, map, path, run, config, records } = fixture(t);
  const row = JSON.parse(records)[0];
  const mapping = JSON.parse(config);
  for (const [source, id] of [
    ["test:archive", "token-42"],
    ["test", "archive:token-42"],
  ]) {
    writeFileSync(file, JSON.stringify([{ ...row, 编号: id }]));
    writeFileSync(map, JSON.stringify({ ...mapping, source }));
    assert.equal(run(path).inserted, 1);
  }
  const bytes = readFileSync(path);
  assert.equal(bytes.includes("token-42"), false);
  assert.equal(bytes.includes("absent.webp"), false);
});
