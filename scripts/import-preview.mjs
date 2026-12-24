import { createHash, randomUUID } from "node:crypto";
import { closeSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { bookTextLimits, parseIdentifier } from "../src/shared/books.ts";
import { isMedia, metadataFor, record } from "../src/shared/media.ts";

process.umask(0o077);
const root = fileURLToPath(new URL("../", import.meta.url));
const textFields = Object.keys(bookTextLimits).filter(
  (key) => key !== "signer_name" && key !== "aliases",
);
const columns = [
  "source_ref",
  "media_type",
  ...textFields,
  "status",
  "release_year",
  "identifier_type",
  "identifier_norm",
  "extra_metadata",
];
const allowed = new Set([
  "old_id",
  "media_type",
  ...textFields,
  "status",
  "release_year",
  "metadata",
  "images",
]);

function digest(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function read(path) {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path)));
}
function text(value) {
  return typeof value === "string" && value.trim() && value.isWellFormed() && !value.includes("\0");
}
function mapping(config) {
  if (!record(config)) throw Error();
  const { source, fields, media = {} } = config;
  if (
    Object.keys(config).some((key) => !["source", "fields", "media"].includes(key)) ||
    !text(source) ||
    !record(fields) ||
    !record(media) ||
    !["old_id", "title", "media_type"].every((key) => Object.hasOwn(fields, key)) ||
    !Object.entries(fields).every(([key, label]) => allowed.has(key) && text(label)) ||
    new Set(Object.values(fields)).size !== Object.keys(fields).length ||
    !Object.values(media).every(isMedia)
  )
    throw Error();
  return { source: source.trim(), fields, media };
}

// Inspect only regular files below the input directory. Never fetch URLs or follow links.
function present(base, name) {
  if (!text(name) || isAbsolute(name) || name.includes("\\") || name.includes(":")) return false;
  let path = base;
  let info;
  for (const part of name.split("/")) {
    if (!part || part === ".." || part === ".") return false;
    path = join(path, part);
    if (info && !info.isDirectory()) return false;
    info = lstatSync(path, { throwIfNoEntry: false });
    if (!info || info.isSymbolicLink()) return false;
  }
  return info.isFile() && info.size > 0;
}

function normalize(row, { source, fields, media }) {
  if (!record(row)) return "record";
  const data = Object.fromEntries(
    Object.entries(fields).map(([key, name]) => [
      key,
      Object.hasOwn(row, name) ? row[name] : undefined,
    ]),
  );
  if (!text(data.old_id) && !Number.isSafeInteger(data.old_id)) return "old_id";
  // A tuple keeps delimiters in legacy IDs unambiguous. Do not copy the raw ID.
  const id = String(data.old_id).trim();
  const source_ref = `import:v1:${digest([source, id])}`;
  if (!text(data.media_type)) return "media_type";
  const media_type = Object.hasOwn(media, data.media_type)
    ? media[data.media_type]
    : data.media_type;
  if (!isMedia(media_type)) return "media_type";
  const { status = "owned", release_year = null, images = [] } = data;
  // The rehearsal inserts the raw D1 column, without owner lifecycle details.
  if (!["owned", "preorder", "wishlist"].includes(status)) return "status";
  if (
    release_year !== null &&
    (!Number.isInteger(release_year) || release_year < 1 || release_year > 9999)
  )
    return "release_year";
  if (!Array.isArray(images) || !images.every(text)) return "images";
  const metadata = metadataFor(media_type, data.metadata === undefined ? {} : data.metadata);
  if (
    !metadata ||
    (media_type === "model_kit" &&
      status !== "owned" &&
      (metadata.build_status != null || metadata.techniques?.length))
  )
    return "metadata";
  const item = { source_ref, media_type, status, release_year, extra_metadata: metadata };
  for (const key of textFields) {
    const value = data[key];
    if (
      value != null &&
      (typeof value !== "string" ||
        !value.isWellFormed() ||
        value.includes("\0") ||
        value.length > bookTextLimits[key])
    )
      return key;
    item[key] = value?.trim() || null;
  }
  if (!item.title) return "title";
  const code = item.identifier_value ? parseIdentifier(item.identifier_value) : null;
  item.identifier_type = code?.type ?? null;
  item.identifier_norm = code?.normalized ?? null;
  return { item, images };
}

function initialize(db) {
  const dir = join(root, "migrations");
  for (const file of readdirSync(dir)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    db.exec(readFileSync(join(dir, file), "utf8"));
  }
  db.exec(
    "CREATE TABLE import_preview_v1(source_ref TEXT PRIMARY KEY REFERENCES items(source_ref),image_digest TEXT NOT NULL) STRICT",
  );
}
function schema(db) {
  return db.prepare("SELECT type,name,sql FROM sqlite_schema ORDER BY type,name").all();
}
function verify(db, expected) {
  if (
    !isDeepStrictEqual(schema(db), expected) ||
    db
      .prepare(`SELECT 1 FROM items LEFT JOIN import_preview_v1 USING(source_ref)
      WHERE visibility<>'private' OR revision<>1 OR image_digest IS NULL LIMIT 1`)
      .get() ||
    db.prepare("PRAGMA foreign_key_check").get()
  )
    throw Error();
}
// Check the schema (including the rehearsal-only ledger) before any writable open.
function existing(path, expected) {
  const parent = relative(root, realpathSync(dirname(path)));
  if (
    !isAbsolute(path) ||
    !path.endsWith(".preview.sqlite") ||
    (parent !== ".." && !parent.startsWith(`..${sep}`))
  )
    throw Error();
  for (const suffix of ["-wal", "-shm", "-journal"])
    if (lstatSync(path + suffix, { throwIfNoEntry: false })) throw Error();
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isFile() || info.nlink !== 1) throw Error();
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    verify(db, expected);
    return db
      .prepare(
        `SELECT ${columns.join(",")},image_digest FROM items JOIN import_preview_v1 USING(source_ref)`,
      )
      .all();
  } finally {
    db.close();
  }
}

function write(path, expected, fresh, rows) {
  if (fresh) closeSync(openSync(path, "wx", 0o600));
  const db = new DatabaseSync(path);
  try {
    db.exec("BEGIN IMMEDIATE");
    if (fresh) initialize(db);
    verify(db, expected);
    const insert = db.prepare(
      `INSERT INTO items(id,${columns.join(",")}) VALUES(?,${columns.map(() => "?").join(",")})`,
    );
    const link = db.prepare("INSERT INTO import_preview_v1 VALUES(?,?)");
    for (const { item, image_digest } of rows) {
      insert.run(
        randomUUID(),
        ...columns.map((key) => (key === "extra_metadata" ? JSON.stringify(item[key]) : item[key])),
      );
      link.run(item.source_ref, image_digest);
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

function main([file, map, mode, path, ...extra]) {
  if (!file || !map || extra.length || (mode !== undefined && (mode !== "--rehearse" || !path)))
    throw Error();
  const config = mapping(read(map));
  const rows = read(file);
  if (!Array.isArray(rows) || !rows.length) throw Error();
  const base = dirname(realpathSync(file));
  const report = {
    mode: mode ? "rehearsal" : "preview",
    total: rows.length,
    candidates: 0,
    inserted: 0,
    duplicates: [],
    conflicts: [],
    invalid: [],
    mapping: config.fields,
    absentColumns: Object.values(config.fields).filter(
      (name) => !rows.some((row) => record(row) && Object.hasOwn(row, name)),
    ),
    unmappedFields: [],
    missingImages: [],
    filesFound: 0,
    imagesImported: 0,
  };
  const known = new Map();
  let expected, prior;
  if (path) {
    const model = new DatabaseSync(":memory:");
    try {
      initialize(model);
      expected = schema(model);
    } finally {
      model.close();
    }
    prior = existing(path, expected);
    for (const { image_digest, ...row } of prior ?? []) {
      row.extra_metadata = JSON.parse(row.extra_metadata);
      known.set(row.source_ref, { item: row, image_digest });
    }
  }
  const names = new Set(Object.values(config.fields));
  const pending = [];
  rows.forEach((row, i) => {
    const line = i + 1;
    if (record(row)) {
      const fields = Object.keys(row).filter((key) => !names.has(key));
      if (fields.length) report.unmappedFields.push({ row: line, fields });
    }
    const value = normalize(row, config);
    if (typeof value === "string") {
      report.invalid.push({ row: line, field: value });
      return;
    }
    if (!value.images.length) report.missingImages.push({ row: line });
    value.images.forEach((name, index) => {
      if (present(base, name)) report.filesFound++;
      else report.missingImages.push({ row: line, image: index + 1 });
    });
    const ref = value.item.source_ref;
    const candidate = { item: value.item, image_digest: digest(value.images) };
    if (known.has(ref)) {
      (isDeepStrictEqual(known.get(ref), candidate) ? report.duplicates : report.conflicts).push(
        line,
      );
    } else {
      known.set(ref, candidate);
      pending.push(candidate);
    }
  });
  report.candidates = pending.length;
  if (report.invalid.length || report.conflicts.length) process.exitCode = 2;
  else if (path && pending.length) {
    write(path, expected, !prior, pending);
    report.inserted = pending.length;
  }
  console.log(JSON.stringify(report, null, 2));
}
try {
  main(process.argv.slice(2));
} catch {
  console.error("试迁失败。请检查 UTF-8 JSON、映射配置和仓库外的专用演练库路径。");
  process.exitCode = 1;
}
