import assert from "node:assert/strict";
import { test } from "node:test";
import { app } from "../src/server/app.ts";
import { catalog } from "../src/server/catalog.ts";
import { lookupProduct, products } from "../src/server/products.ts";
import { catalogRows, referenceRows } from "../src/shared/catalog.ts";

const code = "4006381333931";
const row = {
  title: "林间",
  media_type: "gacha",
  identifier_value: code,
  metadata: { variants: [{ id: "mine", name: "春", qty: 3, secret: true }] },
};
const json = (body: unknown, method = "POST") => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

test("only reference facts are retained, not ownership or local variant IDs", () => {
  const local = catalogRows([row]);
  assert.deepEqual(referenceRows(local)[0]?.metadata?.variants, [
    { name: "春", qty: 0, secret: true, id: "v1" },
  ]);
  assert.equal(local[0]?.metadata?.variants?.[0]?.qty, 3);
  for (const patch of [
    { id: "uid" },
    { visibility: "private" },
    { notes: "secret" },
    { metadata: { artist_aliases: "wrong category" } },
    { identifier_value: "not code" },
  ])
    assert.throws(() => referenceRows([{ ...row, ...patch }]));
  assert.throws(() =>
    referenceRows([
      { ...row, identifier_value: "0306406152" },
      { ...row, identifier_value: "9780306406157" },
    ]),
  );
});
test("owner and CSRF protection covers both routes, with no public equivalent", async () => {
  for (const [path, init] of [
    ["/scan/catalog", {}],
    ["/scan/catalog", json({ rows: [row], version: "" }, "PUT")],
    ["/scan/product", json({ code })],
  ] as const) {
    assert.equal((await app.request(`/api/admin${path}`, init)).status, 403);
    assert.equal((await app.request(`/api/public${path}`, init)).status, 404);
  }
});
test("private reference snapshot is conditionally created, edited and cleared", async () => {
  let saved = "",
    etag = "";
  const env = {
    PHOTOS: {
      async get() {
        return saved ? { etag, size: saved.length, body: new Response(saved).body } : null;
      },
      async put(key: string, body: string, { onlyIf }: { onlyIf: Headers }) {
        assert.equal(key, "private-catalog/v1/references.json");
        if (etag ? onlyIf.get("If-Match") !== `"${etag}"` : onlyIf.get("If-None-Match") !== "*")
          return null;
        saved = body;
        etag = (etag ? "b" : "a").repeat(32);
        return { etag };
      },
    },
  };
  const get = () => catalog.request("/scan/catalog", {}, env);
  const put = (version: string, rows: unknown) =>
    catalog.request("/scan/catalog", json({ version, rows }, "PUT"), env);
  assert.deepEqual(await (await get()).json(), { version: "", rows: [] });
  assert.equal((await put("*", [row])).status, 400);
  assert.equal((await put("", [{ ...row, notes: "private" }])).status, 400);
  assert.equal((await put("", [row])).status, 200);
  assert.deepEqual(await (await get()).json(), { version: etag, rows: referenceRows([row]) });
  assert.equal((await put("", [])).status, 409);
  assert.equal((await put("f".repeat(32), [])).status, 409);
  assert.equal((await put(etag, [])).status, 200);
  assert.equal(saved, "[]");
});
test("product source only returns exact EAN names, discloses no private fields and separates outages", async (t) => {
  let response = Response.json({
    code: "OK",
    total: 3,
    items: [
      { ean: code, title: "云海", description: "skip", price: 30 },
      { ean: "123", title: "other" },
      { ean: code, title: "<img>" },
    ],
  });
  const mock = t.mock.method(globalThis, "fetch", async () => response);
  for (const body of [{ code: "123" }, { code, notes: "test" }, { code: "4006381333930" }])
    assert.equal((await products.request("/scan/product", json(body))).status, 400);
  assert.equal(mock.mock.callCount(), 0);
  const res = await products.request("/scan/product", json({ code }));
  const data = (await res.json()) as { candidate: { title: string } };
  assert.deepEqual(data.candidate, {
    title: "云海",
    source: "UPCitemdb",
    creator: null,
    publisher_or_label: null,
    release_year: null,
  });
  assert.equal(
    mock.mock.calls[0]?.arguments[0],
    `https://api.upcitemdb.com/prod/trial/lookup?upc=${code}`,
  );
  for (const [r, status] of [
    [new Response(null, { status: 429 }), "limited"],
    [Response.json({}), "unavailable"],
    [Response.json({ code: "OK", total: 0, items: [] }), "missing"],
  ] as const) {
    response = r;
    assert.equal((await lookupProduct(code)).attempts?.[0]?.status, status);
  }
});

test("reference reuse retains owner-supplied edition evidence but drops per-copy condition", () => {
  for (const [media_type, specific, common] of [
    ["figure", { box_status: "未拆" }, { manufacturer: "远帆", character: "海鸟" }],
    ["game", { condition: "磨损" }, { platform: "掌机" }],
    ["vinyl", { has_obi: true }, { color: "靛蓝" }],
  ] as const) {
    const entry = {
      ...row,
      media_type,
      region: "东岸",
      edition_note: "首版",
      metadata: { ...specific, ...common },
    };
    const local = catalogRows([entry]);
    const result = referenceRows(local)[0];
    assert.deepEqual(result?.metadata, common);
    assert.equal(result?.region, "东岸");
    assert.equal(result?.edition_note, "首版");
    assert.deepEqual(local[0]?.metadata, entry.metadata);
  }
});

test("private catalog reuses CD and building set facts but rejects mixed subtypes", () => {
  const disc = { ...row, media_type: "vinyl", metadata: { format: "cd", packaging: "纸套" } };
  const kit = {
    ...row,
    media_type: "model_kit",
    metadata: { kit_type: "lego", set_number: "001", piece_count: 120 },
  };
  for (const entry of [disc, kit])
    assert.deepEqual(referenceRows([entry])[0]?.metadata, entry.metadata);
  assert.throws(() => catalogRows([{ ...disc, metadata: { ...disc.metadata, rpm: "33" } }]));
  assert.throws(() => catalogRows([{ ...kit, metadata: { ...kit.metadata, grade: "MG" } }]));
});
