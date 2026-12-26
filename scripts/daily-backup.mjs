import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

process.umask(0o077);
const base = fileURLToPath(new URL("../", import.meta.url));
const tables = [
  "shelf_slots",
  "items",
  "tags",
  "item_tags",
  "ingestion_drafts",
  "item_images",
  "signatures",
];
const counted = [...tables, "public_items", "public_images", "public_signatures"];
const limit = 64 * 1024 * 1024;
let phase = "配置";

function check(ok) {
  if (!ok) throw new Error();
}

function outside(path, dir) {
  const actual = realpathSync(path);
  const parent = realpathSync(dir);
  return actual !== parent && !actual.startsWith(parent + sep);
}

function settings(file) {
  check(lstatSync(file).isFile() && outside(file, base));
  const cfg = JSON.parse(readFileSync(file, "utf8"));
  const { accountId, databaseId, bucket, root, keyFile, cf } = cfg;
  check(
    /^[a-f0-9]{32}$/i.test(accountId) &&
      /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(databaseId),
  );
  check(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket));
  check([root, keyFile, cf].every(isAbsolute));
  const key = lstatSync(keyFile);
  check(
    key.isFile() &&
      key.nlink === 1 &&
      key.size === 32 &&
      !(key.mode & 0o077) &&
      outside(keyFile, base),
  );
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const state = lstatSync(root);
  check(
    state.isDirectory() && !(state.mode & 0o077) && outside(root, base) && outside(keyFile, root),
  );
  return cfg;
}

// The migration set is the schema authority. No DDL or column names supplied by
// a remote response are interpolated into the dump.
function columns() {
  const db = new DatabaseSync(":memory:");
  try {
    const dir = join(base, "migrations");
    for (const name of readdirSync(dir)
      .filter((s) => s.endsWith(".sql"))
      .sort())
      db.exec(readFileSync(join(dir, name), "utf8"));
    return Object.fromEntries(
      tables.map((table) => [
        table,
        db
          .prepare(`PRAGMA table_info("${table}")`)
          .all()
          .map(({ name }) => name),
      ]),
    );
  } finally {
    db.close();
  }
}

function sqlValue(value) {
  if (value === null) return "NULL";
  if (typeof value === "string") {
    check(!value.includes("\0") && value.isWellFormed());
    return `'${value.replaceAll("'", "''")}'`;
  }
  check(Number.isSafeInteger(value));
  return String(value);
}

function pictures(keys, full, thumb) {
  if (full === null && thumb === null) return;
  check(
    typeof full === "string" &&
      /^item-images\/v1\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\/full\.webp$/.test(full),
  );
  check(thumb === full.replace("full.webp", "thumb.webp") && !keys.has(full));
  keys.add(full);
  keys.add(thumb);
}

function readSnapshot(query, schema) {
  const rows = query(
    `SELECT ${counted.map((name) => `(SELECT count(*) FROM "${name}") AS "${name}"`).join(",")}`,
  );
  check(rows.length === 1);
  const counts = Object.fromEntries(
    counted.map((name) => {
      const n = rows[0][name];
      check(Number.isSafeInteger(n) && n >= 0);
      return [name, n];
    }),
  );
  const keys = new Set();
  const lines = [];
  let size = 0;
  const pageSize = 100;
  for (const table of tables) {
    const fields = schema[table];
    const head = `INSERT INTO "${table}" ("${fields.join('","')}") VALUES(`;
    for (let offset = 0; offset < counts[table]; offset += pageSize) {
      const page = query(
        `SELECT * FROM "${table}" ORDER BY rowid LIMIT ${pageSize} OFFSET ${offset}`,
      );
      check(page.length === Math.min(pageSize, counts[table] - offset));
      for (const row of page) {
        check(
          Object.keys(row).length === fields.length && fields.every((f) => Object.hasOwn(row, f)),
        );
        const line = `${head + fields.map((f) => sqlValue(row[f])).join(",")});\n`;
        size += Buffer.byteLength(line);
        check(size <= limit);
        lines.push(line);
        if (table === "item_images") pictures(keys, row.r2_key, row.thumb_r2_key);
        if (table === "shelf_slots") pictures(keys, row.photo_r2_key, row.thumb_r2_key);
      }
    }
  }
  return { sql: lines.join(""), counts: JSON.stringify(counts), keys };
}

// Run outside the checkout. Pass just enough environment for the local cf
// OAuth profile and its Node executable. Never stream child output to logs.
function capture(cfg, work) {
  const env = {
    HOME: process.env.HOME,
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
    CLOUDFLARE_ACCOUNT_ID: cfg.accountId,
  };
  function run(bin, args) {
    return execFileSync(bin, args, {
      cwd: work,
      env,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 120000,
      maxBuffer: limit,
    });
  }
  const query = (sql) => {
    const data = JSON.parse(run(cfg.cf, ["d1", "query", cfg.databaseId, "--sql", sql]));
    check(
      Array.isArray(data) &&
        data.length === 1 &&
        data[0].success === true &&
        Array.isArray(data[0].results),
    );
    return data[0].results;
  };
  const source = join(work, "source");
  const archive = join(work, "archive");
  const drill = join(work, "drill");
  mkdirSync(join(source, "objects"), { recursive: true });
  phase = "首次读取 D1";
  const schema = columns();
  const before = readSnapshot(query, schema);
  writeFileSync(join(source, "catalog.sql"), before.sql, { flag: "wx" });
  writeFileSync(join(source, "counts.json"), before.counts, { flag: "wx" });
  phase = "读取关联照片";
  for (const key of before.keys) {
    const path = join(source, "objects", key);
    mkdirSync(dirname(path), { recursive: true });
    const file = run(cfg.cf, ["r2", "objects", "get", key, "--bucket-name", cfg.bucket]);
    writeFileSync(path, file, { flag: "wx" });
  }
  phase = "复核 D1";
  const after = readSnapshot(query, schema);
  check(before.sql === after.sql && before.counts === after.counts);
  function backup(action, src, out) {
    return run(process.execPath, [
      "--experimental-strip-types",
      join(base, "scripts", "backup.mjs"),
      action,
      cfg.keyFile,
      src,
      out,
    ]);
  }
  phase = "加密";
  const packed = backup("pack", source, archive);
  phase = "隔离恢复";
  const restored = backup("restore", archive, drill);
  check(
    packed.length > 0 &&
      packed.equals(restored) &&
      readFileSync(join(drill, "catalog.sql"), "utf8") === before.sql,
  );
  return archive;
}

function main() {
  const [file, option, ...extra] = process.argv.slice(2);
  check(!extra.length && (option === undefined || option === "--force"));
  const cfg = settings(file);
  const now = new Date();
  const date = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
  const done = () =>
    !option &&
    readdirSync(cfg.root, { withFileTypes: true }).some(
      (entry) =>
        entry.isDirectory() &&
        entry.name.startsWith(`${date}-`) &&
        /^[0-9a-f]{12}$/.test(entry.name.slice(11)) &&
        ["manifest", "sql"].every((f) =>
          lstatSync(join(cfg.root, entry.name, f), { throwIfNoEntry: false })?.isFile(),
        ),
    );
  if (done()) return "skipped";
  const work = mkdtempSync(join(cfg.root, ".staging-"));
  try {
    const archive = capture(cfg, work);
    phase = "发布";
    if (done()) return "skipped";
    const name = `${date}-${randomUUID().slice(-12)}`;
    renameSync(archive, join(cfg.root, name));
    return name;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

try {
  console.log(main());
} catch {
  console.error(`每日备份失败（${phase}）。请查看 docs/daily-backup.md。`);
  process.exitCode = 1;
}
