import assert from "node:assert/strict";
import { test } from "node:test";
import type { Book } from "../src/shared/books.ts";
import { createBookSearch, matchesCode } from "../src/shared/search.ts";

function book(id: string, fields: Partial<Book> = {}): Book {
  return {
    id,
    title: "雾港图鉴",
    media_type: "book",
    revision: 1,
    status: "owned",
    visibility: "private",
    original_title: null,
    creator: null,
    publisher_or_label: null,
    region: null,
    language: null,
    release_year: null,
    identifier_value: null,
    identifier_norm: null,
    identifier_type: null,
    edition_note: null,
    shelf_location: null,
    notes: null,
    signer_name: null,
    signer_names: [],
    signer_editable: true,
    created_at: "2026-01-01",
    updated_at: "2026-01-01",
    ...fields,
  };
}

test("equivalent ISBNs rank all physical copies ahead of other editions", () => {
  const related = book("jp", { title: "霧の港", original_title: "雾港图鉴", region: "JP" });
  const first = book("one", { identifier_value: "0-306-40615-2" });
  const second = book("two", { identifier_norm: "9780306406157", status: "preorder" });
  const other = book("other", { title: "另一本", identifier_norm: "9780306406164" });
  const lookup = createBookSearch([related, first, other, second]);
  for (const term of ["9780306406157", "０－３０６－４０６１５－２", "0 306 40615 2"]) {
    assert.deepEqual(lookup(term), [first, second, related]);
    assert.equal(matchesCode(second, term), true);
    assert.equal(matchesCode(related, term), false);
  }
  assert.deepEqual(lookup("9780306406158"), []);
  assert.deepEqual(lookup("0-306-40615-3"), []);
  assert.equal(matchesCode(related, ""), false);
});

test("an unrelated author or a full UPC embedded in another code is not a match", () => {
  const copy = book("copy", { creator: "林舟", identifier_norm: "9780306406157" });
  const different = book("other", { creator: "另一位" });
  const search = createBookSearch([different, copy]);
  assert.deepEqual(search("9780306406157"), [copy]);
  assert.deepEqual(search("780306406157"), []);
  assert.deepEqual(search("雾港图鉴"), [different, copy]);
});

test("exact title, substring and metadata matches are ranked separately without duplicates", () => {
  const heading = book("exact");
  const prefix = book("related", { title: "雾港图鉴续编", notes: "雾港图鉴" });
  const note = book("note", { title: "另一部", notes: "签售会提到了雾港图鉴" });
  const all = [note, prefix, heading];
  const search = createBookSearch(all);
  assert.deepEqual(search("雾港图鉴"), [heading, prefix, note]);
  assert.deepEqual(search("  "), [note, prefix, heading]);
  assert.deepEqual(createBookSearch([])("雾港"), []);
});

test("search multiple private fields and fullwidth text; avoid joining unrelated aliases", () => {
  const row = book("one", {
    aliases: "霧港圖鑑，Mist Harbour, 霧の港",
    original_title: "Fog Atlas",
    creator: "林 舟",
    publisher_or_label: "文库ABC",
    edition_note: "限量版",
    region: "HK",
    signer_name: "陈南",
    signer_names: ["陈南", "许北"],
    notes: `${"行".repeat(200)}旧书店`,
    inscriptions: ["给未来", "航海愉快"],
    identifier_value: "AB-001",
  });
  const search = createBookSearch([row, book("two", { title: "雾港续篇", region: "JP" })]);
  for (const term of [
    "霧港圖鑑",
    "霧の港",
    "MIST HARBOUR",
    "ｆＯＧ atlas",
    "林舟",
    "文库ＡｂＣ",
    "雾港 限量版 hk",
    "陈南",
    "许北",
    "航海愉快",
    "旧书店",
    "ＡＢ-００１",
  ]) {
    assert.deepEqual(search(term), [row], term);
  }
  assert.deepEqual(search("鑑Mi"), []);
  assert.deepEqual(search("雾港 HK 缺失"), []);
  assert.deepEqual(search("许东"), []);
});

test("long textual typos get a fuzzy fallback; short terms and codes never do", () => {
  const one = book("one", { original_title: "Harbour", identifier_value: "123456789012" });
  const search = createBookSearch([one]);
  assert.deepEqual(search("Harbur"), [one]);
  assert.deepEqual(search("雾岗图鉴"), [one]);
  assert.deepEqual(search("雾岗"), []);
  assert.deepEqual(search("123456789013"), []);
  assert.deepEqual(search("completely unrelated"), []);
});

test("measure 50 mixed lookups on 5,000 in-memory records", (t) => {
  const books = Array.from({ length: 5000 }, (_, i) =>
    book(String(i), {
      title: `雾港图鉴 第${i}册`,
      aliases: `霧港圖鑑${i}`,
      original_title: `霧の港 第${i}巻`,
      publisher_or_label: `沿海文库 ${i % 100}`,
      creator: `林舟 ${i % 50}`,
      region: ["CN", "TW", "HK", "JP"][i % 4],
      identifier_value: String(100000000000 + i),
      notes: `试读样书 ${i}`,
      signer_names: i % 2 === 0 ? ["书林"] : [],
      inscriptions: [`季风带编号${i}`],
    }),
  );
  const start = performance.now();
  const search = createBookSearch(books);
  const built = performance.now() - start;
  const samples: number[] = [];
  for (let i = 0; i < 5; i++) {
    const n = 4150 + i;
    for (const query of [
      `雾港图鉴 第${n}册`,
      `霧港圖鑑${n}`,
      `霧の港 第${n}巻`,
      "林舟 ＪＰ",
      `沿海文库 ${i}`,
      String(100000000000 + n),
      `试读样书 ${n}`,
      `季风带编号${n}`,
      "书林",
      "雾岗图鉴",
    ]) {
      const before = performance.now();
      const result = search(query);
      samples.push(performance.now() - before);
      assert.ok(result.length > 0, query);
    }
  }
  samples.sort((a, b) => a - b);
  const p95 = samples[Math.ceil(samples.length * 0.95) - 1];
  t.diagnostic(
    `Index build ${built.toFixed(1)}ms, 50 queries P95 ${p95?.toFixed(1)}ms (Node, no network or rendering)`,
  );
});

import { progress } from "../src/shared/media.ts";

test("series retain missing variants in search and count types and copies separately", () => {
  const variants = [
    { id: "w", name: "鲸", qty: 2, secret: false },
    { id: "d", name: "海豚", qty: 0, secret: false },
    { id: "b", name: "白鲸", qty: 1, secret: true },
  ];
  const ocean = book("o", {
    title: "海洋系列",
    media_type: "gacha",
    tags: ["蓝"],
    metadata: { variants, wave: "二弹" },
  });
  assert.equal(progress(variants), "常规 1/2 · 隐藏 1/1 · 合计 3 件");
  assert.deepEqual(createBookSearch([ocean])("蓝 海豚 二弹"), [ocean]);
});
