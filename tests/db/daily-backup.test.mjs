import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

const prefix = "item-images/v1/00000000-0000-4000-8000-000000000001";
const full = `${prefix}/full.webp`;
const thumb = `${prefix}/thumb.webp`;
const pixel = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");

// A real subprocess with the same argument and output shapes as cf. Never
// reaches the network. Fail the run if the script attempts other commands.
const mock = `#!/usr/bin/env node
import {appendFileSync,existsSync,readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {join} from "node:path";
const file=(name)=>join(import.meta.dirname,name);
const args=process.argv.slice(2);
const cfg=JSON.parse(readFileSync(file("config.json")));
const mode=readFileSync(file("mode"),"utf8");
appendFileSync(file("log"),JSON.stringify(args)+"\\n");
console.error("sentinel-private");
if(process.env.CLOUDFLARE_ACCOUNT_ID!==cfg.accountId || process.env.CLOUDFLARE_API_TOKEN) process.exit(1);
if(args.length===5 && args.slice(0,4).join(" ")==="d1 query "+cfg.databaseId+" --sql" && args[4].startsWith("SELECT ") && !args[4].includes(";")){
  const db=new DatabaseSync(file("db"),{readOnly:true});
  const q=db.prepare(args[4]);
  q.setReadBigInts(true);
  const results=q.all();
  db.close();
  if(mode==="malformed" && results[0]?.title) results[0]["bad-column"]=1;
  if(mode==="drift" && results[0]?.title) results[0].title=String(Math.random());
  console.log(JSON.stringify([{success:true,results}],(_,value)=>typeof value==="bigint"?Number(value):value));
}else if(args.length===6 && args.slice(0,3).join(" ")==="r2 objects get" && args[4]==="--bucket-name" && args[5]===cfg.bucket && ["${full}","${thumb}"].includes(args[3])){
  process.stdout.write(mode==="missing"?Buffer.from("sentinel-private"):readFileSync(file("pixel")));
}else process.exit(1);
`;

function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), "colophon-daily-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = (name) => join(folder, name);
  const root = path("vault");
  const cf = path("cf.mjs");
  const keyFile = path("key");
  const config = path("config.json");
  const db = new DatabaseSync(path("db"));
  t.after(() => db.close());
  for (const name of readdirSync("migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort())
    db.exec(readFileSync(join("migrations", name), "utf8"));
  writeFileSync(cf, mock, { mode: 0o700 });
  writeFileSync(
    config,
    JSON.stringify({
      root,
      keyFile,
      cf,
      bucket: "preview",
      accountId: "a".repeat(32),
      databaseId: "00000000-0000-4000-8000-000000000000",
    }),
    { mode: 0o600 },
  );
  writeFileSync(path("pixel"), pixel);
  const cli = (...args) =>
    spawnSync(process.execPath, ["--experimental-strip-types", ...args], {
      encoding: "utf8",
      env: { ...process.env, CLOUDFLARE_API_TOKEN: "sentinel-private" },
    });
  assert.equal(cli("scripts/backup.mjs", "keygen", keyFile).status, 0);
  function run(mode = "", ...args) {
    writeFileSync(path("mode"), mode);
    const r = cli("scripts/daily-backup.mjs", config, ...args);
    assert.doesNotMatch(r.stderr + r.stdout, /sentinel-private|item-images|config\.json/);
    return r;
  }
  function restore(name) {
    const out = path("restored");
    const r = cli("scripts/backup.mjs", "restore", keyFile, join(root, name), out);
    assert.equal(r.status, 0, r.stderr);
    return out;
  }
  return { path, root, keyFile, db, run, restore };
}

test("verified daily archives support empty catalogs, local skip and forced new snapshots", (t) => {
  const { path, root, run, restore } = fixture(t);
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const name = first.stdout.trim();
  assert.match(name, /^\d{4}-\d{2}-\d{2}-[a-f0-9]{12}$/);
  assert.deepEqual(readdirSync(root), [name]);
  const calls = readFileSync(path("log"), "utf8");
  assert.equal(run().stdout.trim(), "skipped");
  assert.equal(readFileSync(path("log"), "utf8"), calls);
  const second = run("", "--force");
  assert.equal(second.status, 0, second.stderr);
  assert.notEqual(second.stdout, first.stdout);
  assert.equal(readdirSync(root).length, 2);
  assert.equal(readFileSync(join(restore(name), "catalog.sql"), "utf8"), "");
});

test("safe multiline SQL, exact paged rows and only referenced R2 photos survive restore", (t) => {
  const { path, root, db, run, restore } = fixture(t);
  const secret = "sentinel-private\r\n'); DROP TABLE items; -- ' 中文";
  const insert = db.prepare("INSERT INTO items(id,title,media_type,notes) VALUES(?,?,'book',?)");
  for (let i = 0; i < 101; i++) insert.run(String(i), String(i), secret);
  db.prepare(
    "INSERT INTO shelf_slots(id,code,name,photo_r2_key,thumb_r2_key) VALUES('s','A','架',?,?)",
  ).run(full, thumb);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const name = result.stdout.trim();
  assert.equal(readFileSync(join(root, name, "sql")).includes(secret), false);
  const log = readFileSync(path("log"), "utf8");
  assert.equal(log.match(/OFFSET 100/g)?.length, 2);
  assert.equal(log.match(/"r2"/g)?.length, 2);
  assert.doesNotMatch(log, /sentinel-private/);
  const out = restore(name);
  const db2 = new DatabaseSync(join(out, "catalog.sqlite"), { readOnly: true });
  try {
    assert.equal(db2.prepare("SELECT count(*) AS n FROM items").get().n, 101);
    assert.equal(db2.prepare("SELECT notes FROM items ORDER BY rowid DESC").get().notes, secret);
    assert.deepEqual(readFileSync(join(out, "objects", full)), pixel);
    assert.deepEqual(readFileSync(join(out, "objects", thumb)), pixel);
  } finally {
    db2.close();
  }
});

test("failed captures never publish or leave staging, invalid photo paths never reach cf", (t) => {
  const { db, keyFile, path, root, run } = fixture(t);
  db.exec("INSERT INTO items(id,title,media_type) VALUES('a','sentinel-private','book')");
  function fails(mode = "") {
    assert.equal(run(mode).status, 1);
    assert.deepEqual(readdirSync(root), []);
  }
  fails("malformed");
  fails("drift");
  db.exec("UPDATE items SET acquired_price_minor=9007199254740992");
  fails();
  db.exec("UPDATE items SET acquired_price_minor=0");
  db.prepare(
    "INSERT INTO item_images(id,item_id,image_type,r2_key,thumb_r2_key) VALUES('i','a','cover',?,?)",
  ).run("../outside", thumb);
  fails();
  assert.doesNotMatch(readFileSync(path("log"), "utf8"), /"r2"/);
  db.prepare("UPDATE item_images SET r2_key=?").run(full);
  fails("missing");
  chmodSync(keyFile, 0o644);
  fails();
});
