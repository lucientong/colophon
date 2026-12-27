import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { webp } from "../src/server/webp.ts";

process.umask(0o077);
const tables = [
  "shelf_slots",
  "items",
  "tags",
  "item_tags",
  "ingestion_drafts",
  "item_images",
  "signatures",
];
const dir = new URL("../migrations/", import.meta.url);
const migrations = readdirSync(dir)
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .map((name) => readFileSync(new URL(name, dir), "utf8"));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const schema = hash(JSON.stringify(migrations));
const write = (file, bytes) => writeFileSync(file, bytes, { flag: "wx", mode: 0o600 });
function check(ok) {
  if (!ok) throw new Error("Invalid backup");
}
function read(file, limit) {
  const stat = lstatSync(file);
  check(stat.isFile() && stat.size <= limit && stat.nlink === 1);
  return readFileSync(file);
}

// Accept only tokens needed by data-only INSERT dumps. Never run arbitrary
// schema, ATTACH, PRAGMA, file operations or extension calls from an export.
function loadData(db, bytes) {
  const sql = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  check(!sql.includes("\0"));
  const allowed = new Set(["insert", "into", "values", "null", "replace", "char", ...tables]);
  for (const table of tables) {
    for (const { name } of db.prepare(`PRAGMA table_info(${table})`).all()) allowed.add(name);
  }
  const token =
    /\s+|PRAGMA\s+(?:defer_foreign_keys\s*=\s*(?:true|on|1)|foreign_keys\s*=\s*(?:off|0))\s*;|(?:'[^']*')+|"\w+"|\w+|[-(),;]/iy;
  let offset = 0;
  let data = "";
  let start = true;
  while (offset < sql.length) {
    const value = token.exec(sql)?.[0];
    check(value);
    offset = token.lastIndex;
    if (/^pragma\s/i.test(value)) {
      data += " ";
      continue;
    }
    if (!/^\s/.test(value)) {
      // Reject comments before a quote can hide SQL from this tokenizer.
      check(value !== "-" || sql[offset] !== "-");
      if (start) check(value.toLowerCase() === "insert");
      start = value === ";";
    }
    if (/^\w/.test(value)) check(/^\d+$/.test(value) || allowed.has(value.toLowerCase()));
    data += value;
  }
  check(start);
  db.exec("BEGIN; PRAGMA defer_foreign_keys=ON;");
  db.exec(data);
  db.exec("COMMIT");
  check(!db.prepare("PRAGMA foreign_key_check").get());
  check(db.prepare("PRAGMA integrity_check").get().integrity_check === "ok");
  for (const table of ["signatures", "item_images"]) {
    const view = table === "signatures" ? "public_signatures" : "public_images";
    check(
      !db.prepare(`SELECT id FROM ${table} WHERE is_public=1 EXCEPT SELECT id FROM ${view}`).get(),
    );
  }
  const counts = Object.fromEntries(
    [...tables, "public_items", "public_images", "public_signatures"].map((name) => [
      name,
      db.prepare(`SELECT count(*) AS n FROM ${name}`).get().n,
    ]),
  );
  // Empty catalogs are valid too. Pack checks every source count below.
  return counts;
}

function references(db) {
  const keys = new Map();
  // A detail promoted to cover retains the original 2000px rendition.
  function add(key, thumb) {
    check(!keys.has(key) && /^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.webp$/.test(key));
    keys.set(key, { limit: thumb ? 524288 : 4194304, edge: thumb ? 360 : 2000 });
  }
  for (const row of db
    .prepare("SELECT r2_key,thumb_r2_key FROM item_images ORDER BY id")
    .all()) {
    check(
      /^item-images\/v1\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\/full\.webp$/.test(row.r2_key),
    );
    check(row.thumb_r2_key === row.r2_key.replace("full.webp", "thumb.webp"));
    add(row.r2_key, false);
    add(row.thumb_r2_key, true);
  }
  for (const row of db
    .prepare("SELECT photo_r2_key,thumb_r2_key FROM shelf_slots ORDER BY id")
    .all()) {
    if (row.photo_r2_key !== null) add(row.photo_r2_key, false);
    if (row.thumb_r2_key !== null) add(row.thumb_r2_key, true);
  }
  return keys;
}

function inventory(root, expected) {
  check(lstatSync(root).isDirectory());
  const files = readdirSync(root, { recursive: true, withFileTypes: true });
  for (const entry of files) {
    if (entry.isDirectory()) continue;
    check(entry.isFile() && expected.delete(join(entry.parentPath, entry.name)));
  }
  check(expected.size === 0);
}

// Each file is a separate authenticated record so memory usage is independent
// of the total photo size. Bind the record to its role, version and schema.
function record(key, name, bytes, encrypt) {
  const nonce = encrypt ? randomBytes(12) : bytes.subarray(0, 12);
  const cipher = (encrypt ? createCipheriv : createDecipheriv)("aes-256-gcm", key, nonce, {
    authTagLength: 16,
  });
  cipher.setAAD(Buffer.from(`colophon-v1/${schema}/${name}`));
  if (!encrypt) {
    cipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]);
  }
  return Buffer.concat([nonce, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
}

async function run(pack, key, source, out) {
  const objects = join(pack ? source : out, "objects");
  const archive = pack ? out : source;
  const sqlPath = join(pack ? source : out, "catalog.sql");
  const sqlLimit = 64 * 1024 * 1024;
  const sql = pack
    ? read(sqlPath, sqlLimit)
    : record(key, "sql", read(join(archive, "sql"), sqlLimit + 28), false);
  const db = new DatabaseSync(pack ? ":memory:" : join(out, "catalog.sqlite"));
  try {
    for (const migration of migrations) db.exec(migration);
    const counts = loadData(db, sql);
    const refs = references(db);
    if (pack) {
      const expected = JSON.parse(read(join(source, "counts.json"), 4096).toString("utf8"));
      for (const [table, count] of Object.entries(counts)) check(expected[table] === count);
      inventory(objects, new Set(Array.from(refs.keys(), (name) => join(objects, name))));
      write(join(archive, "sql"), record(key, "sql", sql, true));
    } else {
      const names = Array.from(refs.keys(), (_, i) => String(i));
      inventory(archive, new Set(["sql", "manifest", ...names].map((name) => join(archive, name))));
      write(sqlPath, sql);
      mkdirSync(objects);
    }
    const manifest = { schema, sql: hash(sql), counts, objects: [] };
    for (const [path, { limit, edge }] of refs) {
      const name = String(manifest.objects.length);
      const file = join(objects, path);
      const encrypted = join(archive, name);
      const bytes = pack
        ? read(file, limit)
        : record(key, name, read(encrypted, limit + 28), false);
      check(await webp(new File([bytes], "image.webp", { type: "image/webp" }), limit, edge));
      if (pack) write(encrypted, record(key, name, bytes, true));
      else {
        mkdirSync(dirname(file), { recursive: true });
        write(file, bytes);
      }
      manifest.objects.push({
        path,
        size: bytes.length,
        sha256: hash(pack ? bytes : read(file, limit)),
      });
    }
    const json = Buffer.from(JSON.stringify(manifest));
    const index = join(archive, "manifest");
    if (pack) write(index, record(key, "manifest", json, true));
    else check(json.equals(record(key, "manifest", read(index, json.length + 28), false)));
    return { ...counts, objects: refs.size };
  } finally {
    db.close();
  }
}

try {
  const [command, keyFile, source, out, ...extra] = process.argv.slice(2);
  check(!extra.length);
  if (command === "keygen" && !source) write(keyFile, randomBytes(32));
  else {
    check(["pack", "restore"].includes(command) && lstatSync(source).isDirectory());
    const key = read(keyFile, 32);
    check(key.length === 32 && !(lstatSync(keyFile).mode & 0o077));
    mkdirSync(out, { mode: 0o700 });
    try {
      console.log(JSON.stringify(await run(command === "pack", key, source, out)));
    } catch (error) {
      rmSync(out, { recursive: true, force: true });
      throw error;
    }
  }
} catch {
  console.error("备份操作失败。请检查输入、密钥权限、数据一致性及输出目录。详见 docs/backup.md");
  process.exitCode = 1;
}
