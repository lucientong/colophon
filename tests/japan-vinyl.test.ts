import assert from "node:assert/strict";
import { test } from "node:test";
import { japanVinylLinks, parseJapanVinyl } from "../src/shared/japan-vinyl.ts";

const code = "4901234567894";
const disk = `青い海
Ocean / 大海
数量限定生産盤
レコード
レーベル
波音
国(Country)
JPN
フォーマット
LP(レコード)
規格番号
SEA-01/02LP
通販番号
1000100000
発売日
2024年12月03日
EAN
${code}`;
const tower = `大海
青い海＜限定版＞
販売中
アーティスト： 大海
フォーマット LPレコード
発売日 2025年03月07日
国内/輸入 国内
レーベル 波音
構成数 2
規格品番 SEA01LP
SKU\t${code}`;

test("manual Japan links only search the validated JAN on the named stores", () => {
  const links = japanVinylLinks(code);
  assert.deepEqual(
    links.map(({ url }) => {
      const target = new URL(url);
      assert.equal(target.origin, "https://www.google.com");
      return target.searchParams.get("q");
    }),
    [`site:diskunion.net/detail/ "${code}"`, `site:tower.jp/item/ "${code}"`],
  );
  for (const invalid of ["4901234567890", "4006381333931", `${code}?x`]) {
    assert.deepEqual(japanVinylLinks(invalid), []);
  }
});

test("Disk Union keeps the edition and label with its own matching LP", () => {
  assert.deepEqual(parseJapanVinyl(code, disk), {
    source: "日版资料",
    candidate: {
      title: "青い海",
      creator: "Ocean / 大海",
      publisher_or_label: "波音",
      release_year: 2024,
      region: "JPN",
      edition_note: "SEA-01/02LP",
    },
  });
});

test("Tower accepts either artist or LP heading, full-width JAN and mobile line breaks", () => {
  const result = parseJapanVinyl(code, tower);
  assert.deepEqual(result.candidate, {
    title: "青い海＜限定版＞",
    creator: "大海",
    publisher_or_label: "波音",
    release_year: 2025,
    region: "日本",
    edition_note: "SEA01LP",
  });
  assert.deepEqual(
    parseJapanVinyl(
      code,
      "LPレコード\n" +
        tower
          .replaceAll("\n", "\r\n")
          .replace(`SKU\t${code}`, "JANコード：４９０１２３４５６７８９４"),
    ),
    result,
  );
});

test("CDs, incomplete or mixed releases, unsafe text and mismatched codes yield nothing", () => {
  for (const input of [
    disk.replace("LP(レコード)", "CD"),
    tower.replace("LPレコード", "CD + LP"),
    tower.replace("アーティスト： 大海", "アーティスト： 海辺"),
    disk.replace("規格番号", "品番"),
    disk.replace(code, "4900000000000"),
    disk.replace("EAN", "ジャンル"),
    disk.replace("レコード", "関連商品"),
    disk.replace("青い海", "<img src=a>"),
    disk.replace("波音", "https://example.org"),
    disk.replace("波音", "x".repeat(321)),
    `${disk}\n${tower}`,
    `${disk}\n4900000000000`,
    `${disk}\nEAN ${code}`,
    `${tower}\nフォーマット CD`,
    `${tower}\nおすすめ商品\nCD`,
    "x".repeat(32001) + tower,
  ])
    assert.deepEqual(parseJapanVinyl(code, input), { candidate: null }, input.slice(0, 120));
});
