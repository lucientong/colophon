// Fixed public fixtures only. Never read inventory, secrets or external input.
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { barcode } from "../src/client/barcodes.ts";
import { parseIdentifier } from "../src/shared/books.ts";

const books = [
  ["CN", "9787536692930"],
  ["TW", "9789862626146"],
  ["HK", "9789620438851"],
  ["JP", "9784088725093"],
  ["EN", "9780980200447"],
];
const records = [
  ["JP", "4988006160590"],
  ["EU", "602577915123"],
  ["Multi", "888837168618"],
];

function text(value) {
  return typeof value === "string" ? value.trim().slice(0, 180) : "";
}
function names(values, pick) {
  return Array.isArray(values) ? values.map(pick).map(text).filter(Boolean).slice(0, 8) : [];
}
function object(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function valid(condition) {
  if (!condition) throw new TypeError("Invalid response");
}
function isbnMatches(values, code) {
  return (
    values.length > 0 &&
    values.every((value) => {
      if (typeof value !== "string") return false;
      const id = parseIdentifier(value);
      return id.type?.startsWith("ISBN") && id.normalized === code;
    })
  );
}
function openLibrary(data, code) {
  const key = `ISBN:${code}`;
  if (!Object.keys(data).length) return { count: 0, rows: [] };
  const book = data[key];
  valid(Object.keys(data).length === 1 && object(book));
  const ids = book.identifiers ?? {};
  valid(
    object(ids) && [ids.isbn_10, ids.isbn_13].every((v) => v === undefined || Array.isArray(v)),
  );
  return {
    count: 1,
    rows: [
      {
        sameCode: isbnMatches([...(ids.isbn_10 ?? []), ...(ids.isbn_13 ?? [])], code),
        title: text(book.title),
        creators: names(book.authors, (a) => a?.name),
        publishers: names(book.publishers, (p) => p?.name),
        date: text(book.publish_date),
      },
    ],
  };
}
function googleBooks(data, code) {
  const items = data.items === undefined && data.totalItems === 0 ? [] : data.items;
  valid(Array.isArray(items));
  return {
    count: data.totalItems,
    rows: items.map((item) => {
      const info = item?.volumeInfo;
      valid(object(info));
      const ids = info.industryIdentifiers ?? [];
      valid(Array.isArray(ids) && ids.every(object));
      return {
        sameCode: isbnMatches(
          ids.filter((id) => ["ISBN_10", "ISBN_13"].includes(id.type)).map((id) => id.identifier),
          code,
        ),
        title: text(info.title),
        creators: names(info.authors, (a) => a),
        publishers: [text(info.publisher)].filter(Boolean),
        date: text(info.publishedDate),
      };
    }),
  };
}
function musicBrainz(data, code) {
  valid(Array.isArray(data.releases) && data.offset === 0);
  return {
    count: data.count,
    rows: data.releases.map((item) => {
      valid(object(item));
      const formats = names(item.media, (m) => m?.format);
      return {
        sameCode:
          typeof item.barcode === "string" && barcode(item.barcode)?.key === barcode(code).key,
        title: text(item.title),
        creators: names(item["artist-credit"], (a) => a?.name ?? a?.artist?.name),
        publishers: names(item["label-info"], (l) => l?.label?.name),
        date: text(item.date),
        formats,
        country: text(item.country),
        release: text(item.id),
      };
    }),
  };
}
function classify(parse, code, data) {
  valid(object(data) && !("error" in data));
  const { count, rows } = parse(data, code);
  valid(Number.isSafeInteger(count) && count >= rows.length && (!count || rows.length > 0));
  const first = rows[0];
  let status = "missing";
  if (count > 1) status = "multiple";
  else if (first) {
    const formatOk = !first.formats || first.formats.some((f) => /\bvinyl\b/i.test(f));
    status = first.sameCode && first.title && formatOk ? "exact" : "candidate";
  }
  return { status, count, rows };
}

const sources = [
  {
    name: "Open Library",
    samples: books,
    parse: openLibrary,
    url: (code) => `https://openlibrary.org/api/books?bibkeys=ISBN:${code}&jscmd=data&format=json`,
  },
  {
    // Google requires API identification even for public volumes.
    name: "Google Books",
    samples: books,
    parse: googleBooks,
    url: (code) => `https://www.googleapis.com/books/v1/volumes?q=isbn:${code}&maxResults=5`,
    blocked: "identification_required",
  },
  {
    name: "MusicBrainz",
    samples: records,
    parse: musicBrainz,
    url: (code) => `https://musicbrainz.org/ws/2/release/?query=barcode:${code}&fmt=json&limit=5`,
  },
];

async function probe(source, code, request) {
  let response;
  const signal = AbortSignal.timeout(5000);
  try {
    response = await request(source.url(code), {
      headers: {
        "User-Agent": "ColophonBenchmark/0.1 ( https://colophon.dkbirdo.com )",
        Accept: "application/json",
      },
      redirect: "manual",
      credentials: "omit",
      signal,
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      return { status: "unavailable", reason: "http", http: response.status };
    }
    return classify(source.parse, code, await response.json());
  } catch (error) {
    if (signal.aborted || error.name === "TimeoutError") return { status: "timeout" };
    return { status: "unavailable", reason: response ? "invalid_response" : "network" };
  }
}
function summary(results) {
  const totals = {};
  for (const { status } of results) totals[status] = (totals[status] ?? 0) + 1;
  const validResponses = results.length - (totals.timeout ?? 0) - (totals.unavailable ?? 0);
  return {
    totals,
    validResponses,
    exactRate: validResponses ? (totals.exact ?? 0) / validResponses : null,
  };
}
async function run(source, request, pause) {
  let blocked = source.blocked;
  const results = [];
  for (const [region, code] of source.samples) {
    if (blocked) {
      results.push({ region, code, status: "unavailable", reason: blocked, ms: null });
      continue;
    }
    if (results.length) await pause(1100);
    const start = performance.now();
    const result = await probe(source, code, request);
    results.push({ region, code, ...result, ms: Math.round(performance.now() - start) });
    if ([401, 403, 429, 503].includes(result.http)) blocked = "source_stopped";
  }
  return { source: source.name, ...summary(results), results };
}

async function check() {
  for (const [, code] of books) assert.equal(parseIdentifier(code).type, "ISBN13");
  for (const [, code] of records) assert.ok(["JAN", "UPC-A"].includes(barcode(code)?.kind));
  const isbn = books[4][1];
  const key = `ISBN:${isbn}`;
  const book = { title: "Sample", identifiers: { isbn_13: [isbn], isbn_10: ["098020044X"] } };
  const ol = (value) => classify(openLibrary, isbn, { [key]: value }).status;
  assert.equal(ol(book), "exact");
  assert.equal(ol({ ...book, title: " " }), "candidate");
  assert.equal(ol({ ...book, identifiers: { isbn_13: [isbn, books[0][1]] } }), "candidate");
  assert.equal(ol({ title: "Sample" }), "candidate");
  assert.equal(classify(openLibrary, isbn, {}).status, "missing");
  assert.throws(() => classify(openLibrary, isbn, { other: book }));
  const item = {
    volumeInfo: { title: "Sample", industryIdentifiers: [{ type: "ISBN_13", identifier: isbn }] },
  };
  const google = (totalItems, items) => classify(googleBooks, isbn, { totalItems, items }).status;
  assert.equal(google(0), "missing");
  assert.equal(google(1, [item]), "exact");
  assert.equal(google(2, [item]), "multiple");
  assert.throws(() => google(1, []));
  const upc = records[1][1];
  const release = { title: "Sample", barcode: `0${upc}`, media: [{ format: '12" Vinyl' }] };
  const mb = (...releases) =>
    classify(musicBrainz, upc, { count: releases.length, offset: 0, releases }).status;
  assert.equal(mb(), "missing");
  assert.equal(mb(release), "exact");
  assert.equal(mb(release, release), "multiple");
  assert.equal(mb({ ...release, barcode: records[0][1] }), "candidate");
  assert.equal(mb({ ...release, media: [{ format: "CD" }] }), "candidate");
  const fake = (request) => probe(sources[0], isbn, request);
  assert.equal(
    (
      await fake(() => {
        throw new DOMException("", "TimeoutError");
      })
    ).status,
    "timeout",
  );
  assert.equal(
    (
      await fake(() => {
        throw new TypeError();
      })
    ).reason,
    "network",
  );
  for (const body of ["bad json", "null", "[]", '{"error":"denied"}']) {
    assert.equal((await fake(() => new Response(body))).reason, "invalid_response");
  }
  assert.equal((await fake(() => new Response(null, { status: 302 }))).http, 302);
  for (const status of [401, 403, 429, 503]) {
    let calls = 0;
    const result = await run(
      sources[0],
      () => {
        calls++;
        return new Response(null, { status });
      },
      assert.fail,
    );
    assert.equal(calls, 1);
    assert.equal(result.exactRate, null);
    assert.equal(result.results[1].reason, "source_stopped");
  }
  const skipped = await run(sources[1], assert.fail, assert.fail);
  assert.ok(skipped.results.every((r) => r.reason === "identification_required"));
  assert.equal(
    summary(
      ["exact", "candidate", "multiple", "missing", "timeout", "unavailable"].map((status) => ({
        status,
      })),
    ).exactRate,
    0.25,
  );
}

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && !["--check", "--online"].includes(args[0]))) {
  throw new Error("Expected no arguments, --check or --online");
}
await check();
if (args[0] === "--online") {
  for (const source of sources) console.log(JSON.stringify(await run(source, fetch, wait)));
} else {
  console.log(
    `Offline checks passed: ${books.length} ISBNs, ${records.length} vinyl barcodes, ${sources.length} sources`,
  );
}
