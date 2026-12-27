import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { record } from "../shared/media.ts";
import { failureStatus, fetchCatalog, isbn13, plain, vinylCode } from "./lookup-source.ts";
import { isbnValues, vinylFormats } from "./wikidata.ts";

export const covers = new Hono();
type Medium = "book" | "vinyl" | "cd";
const agent = { "User-Agent": "Colophon/0.1 ( https://colophon.dkbirdo.com )" };
const root = "https://commons.wikimedia.org/w/api.php?";
const limit = 3 * 1024 * 1024;

// An Open Library cover is a link for checking the edition, never an import.
// Do not use a work's fallback image or accept an arbitrary thumbnail URL.
async function reference(code: string) {
  const key = `ISBN:${code}`;
  const data = await fetchCatalog(
    `https://openlibrary.org/api/books?bibkeys=${key}&jscmd=data&format=json`,
    { ...agent, Accept: "application/json" },
    { limit: 256 * 1024 },
  );
  if (!record(data) || "error" in data) throw Error();
  const book = data[key];
  if (!record(book) || !record(book.identifiers) || !record(book.cover)) return;
  const { isbn_10, isbn_13 } = book.identifiers;
  const ids = [isbn_10, isbn_13].filter((v) => v !== undefined).flat();
  if (!ids.length || ids.some((v) => isbn13(v) !== code)) return;
  const title = plain(book.title, 300);
  const medium = book.cover.medium;
  const id =
    typeof medium === "string" &&
    medium.match(/^https:\/\/covers\.openlibrary\.org\/b\/id\/([1-9]\d{0,11})-M\.jpg$/)?.[1];
  if (title && id) return { status: "reference", code, id, title };
}

function query(code: string, medium: Medium) {
  const values =
    medium === "book" ? isbnValues(code) : [code, ...(code.startsWith("0") ? [code.slice(1)] : [])];
  const formats = medium === "cd" ? ["Q34467"] : [...vinylFormats.keys()];
  // Values are derived only from normalized, checksum-validated identifiers.
  return `SELECT DISTINCT ?item ?code ?image ?format WHERE {
    VALUES ?code { ${values.map((v) => `"${v}"`).join(" ")} }
    ?item ${medium === "book" ? "wdt:P212|wdt:P957" : "wdt:P3962"} ?code .
    ${medium === "book" ? "" : `VALUES ?format { ${formats.map((v) => `wd:${v}`).join(" ")} } ?item wdt:P437 ?format .`}
    ?item wdt:P18 ?image .
  } LIMIT 6`;
}

function field(row: Record<string, unknown>, name: string) {
  const ref = row[name];
  return record(ref) && typeof ref.value === "string" ? ref.value : "";
}

// Avoid selecting the first result of an ambiguous identifier.
async function match(code: string, medium: Medium) {
  const url =
    "https://query.wikidata.org/sparql?format=json&query=" +
    encodeURIComponent(query(code, medium));
  const data = await fetchCatalog(
    url,
    { ...agent, Accept: "application/sparql-results+json" },
    { limit: 64 * 1024, timeout: 6000 },
  );
  if (!record(data) || !record(data.results) || !Array.isArray(data.results.bindings))
    throw Error();
  const rows = data.results.bindings;
  if (!rows.length || rows.length >= 6) return;
  let found: { id: string; title: string } | undefined;
  for (const row of rows) {
    if (!record(row)) return;
    const id = field(row, "item").match(
      /^https?:\/\/www\.wikidata\.org\/entity\/(Q[1-9]\d{0,11})$/,
    )?.[1];
    const match = field(row, "image").match(
      /^https?:\/\/commons\.wikimedia\.org\/wiki\/Special:FilePath\/([^/?#]+)$/,
    )?.[1];
    if (!id || !match) return;
    const title = decodeURIComponent(match).replaceAll("_", " ");
    if (!/^[^/\\|\p{Cc}]{1,245}\.(jpe?g|png)$/iu.test(title)) return;
    const actual = field(row, "code");
    if (medium === "book") {
      if (isbn13(actual) !== code) return;
    } else {
      const format = field(row, "format").match(
        /^https?:\/\/www\.wikidata\.org\/entity\/(Q\d+)$/,
      )?.[1];
      if (
        vinylCode(actual) !== code ||
        !format ||
        !(medium === "cd" ? format === "Q34467" : vinylFormats.has(format))
      )
        return;
    }
    if (found && (found.id !== id || found.title !== title)) return;
    found = { id, title };
  }
  return found;
}

async function licensed(title: string) {
  const params = new URLSearchParams({
    action: "query",
    format: "json",
    formatversion: "2",
    prop: "imageinfo",
    titles: `File:${title}`,
    iiprop: "url|size|mime|extmetadata",
    iiurlwidth: "1000",
    iiurlheight: "1000",
    iiextmetadatafilter: "LicenseShortName|AttributionRequired|Restrictions|Copyrighted|License",
  });
  const data = await fetchCatalog(
    root + params,
    { ...agent, Accept: "application/json" },
    { limit: 128 * 1024 },
  );
  if (!record(data) || !record(data.query) || !Array.isArray(data.query.pages)) throw Error();
  const page = data.query.pages[0];
  if (
    !record(page) ||
    page.title !== `File:${title}` ||
    !Number.isSafeInteger(page.pageid) ||
    Number(page.pageid) < 1 ||
    !Array.isArray(page.imageinfo)
  )
    return;
  const info = page.imageinfo[0];
  if (!record(info) || !record(info.extmetadata)) return;
  const meta = info.extmetadata;
  const license = field(meta, "LicenseShortName");
  if (
    field(meta, "AttributionRequired") !== "false" ||
    !record(meta.Restrictions) ||
    meta.Restrictions.value !== ""
  )
    return;
  if (
    license !== "CC0" &&
    !(
      license === "Public domain" &&
      field(meta, "Copyrighted") === "False" &&
      field(meta, "License") === "pd"
    )
  )
    return;
  const mime = info.mime;
  if (mime !== "image/jpeg" && mime !== "image/png") return;
  const { thumburl, thumbwidth, thumbheight } = info;
  if (
    typeof thumburl !== "string" ||
    typeof thumbwidth !== "number" ||
    typeof thumbheight !== "number" ||
    Math.max(thumbwidth, thumbheight) > 2048 ||
    Math.min(thumbwidth, thumbheight) < 1
  )
    return;
  // Never follow a redirect, accept arbitrary origins, or proxy a URL supplied by a browser.
  const file = new URL(thumburl);
  if (
    !["https://thumb.wikimedia.org", "https://upload.wikimedia.org"].includes(file.origin) ||
    file.username ||
    file.password
  )
    return;
  const path = file.pathname.match(
    /^\/wikipedia\/commons\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/]+)(?:\/\d+px-([^/]+))?$/,
  );
  if (
    !path?.[1] ||
    [path[1], path[2]].some((t) => t && decodeURIComponent(t).replaceAll("_", " ") !== title)
  )
    return;
  file.search = "";
  file.hash = "";
  return { url: file.href, mime, license, id: String(page.pageid) };
}

async function picture(url: string, mime: string) {
  const res = await fetch(url, {
    headers: { ...agent, Accept: mime },
    redirect: "error",
    signal: AbortSignal.timeout(6000),
  });
  if (
    res.status !== 200 ||
    res.redirected ||
    !res.body ||
    res.headers.get("content-type")?.split(";")[0] !== mime ||
    Number(res.headers.get("content-length")) > limit
  ) {
    await res.body?.cancel();
    throw Error();
  }
  const reader = res.body.getReader();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) throw Error();
      parts.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const blob = new Blob(parts, { type: mime });
  const header = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  const magic = mime === "image/jpeg" ? [255, 216, 255] : [137, 80, 78, 71, 13, 10, 26, 10];
  if (magic.some((n, i) => n !== header[i])) throw Error();
  return blob;
}

covers.post(
  "/scan/cover",
  bodyLimit({ maxSize: 512, onError: (c) => c.json({ error: "invalid_input" }, 413) }),
  async (c) => {
    const data = /^application\/json(?:;|$)/i.test(c.req.header("content-type") ?? "")
      ? await c.req.json<unknown>().catch(() => null)
      : null;
    if (
      !record(data) ||
      (Object.keys(data).length !== 2 &&
        !(
          Object.keys(data).length === 3 &&
          data.medium === "book" &&
          data.reference === "openlibrary"
        )) ||
      typeof data.code !== "string" ||
      !/^\d{13}$/.test(data.code) ||
      !(data.medium === "book" || data.medium === "cd" || data.medium === "vinyl") ||
      (data.medium === "book" ? isbn13(data.code) : vinylCode(data.code)) !== data.code
    )
      return c.json({ error: "invalid_input" }, 400);
    try {
      if (data.reference === "openlibrary")
        return c.json((await reference(data.code)) ?? { status: "missing" });
      const found = await match(data.code, data.medium);
      if (!found) return c.json({ status: "missing" });
      const image = await licensed(found.title);
      if (!image) return c.json({ status: "unverified" });
      const blob = await picture(image.url, image.mime);
      return c.body(blob.stream(), 200, {
        "Content-Type": image.mime,
        "X-Content-Type-Options": "nosniff",
        "X-Cover-Page": image.id,
        "X-Cover-License": image.license,
      });
    } catch (error) {
      return c.json({ status: failureStatus(error) });
    }
  },
);
