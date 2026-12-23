// Only public fixtures. No input, credentials, inventory access, redirects or retries.
import { parseIdentifier } from "../src/shared/books.ts";

const samples = [
  ["CN", "9787536692930"],
  ["TW", "9789862626146"],
  ["HK", "9789620438851"],
  ["JP", "9784088725093"],
  ["EN", "9780980200447"],
];

// Validate the whole set before making any request, including in offline checks.
for (const [region, isbn] of samples) {
  const id = parseIdentifier(isbn);
  if (id.type !== "ISBN13" || id.normalized !== isbn) {
    throw new Error(`Invalid ISBN-13 fixture for ${region}`);
  }
}
if (process.argv[2] === "--check") {
  console.log(`Verified ${samples.length} ISBN-13 fixtures offline`);
  process.exit(0);
}
if (process.argv.length > 2) throw new Error("Expected no arguments or --check");

for (const [region, isbn] of samples) {
  const key = `ISBN:${isbn}`;
  const started = Date.now();
  try {
    const response = await fetch(
      `https://openlibrary.org/api/books?bibkeys=${key}&jscmd=data&format=json`,
      {
        headers: { "User-Agent": "Colophon/0.1", Accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!response.ok) {
      console.log(region, isbn, response.status, Date.now() - started);
      if ([403, 429].includes(response.status)) break;
      continue;
    }
    const data = await response.json();
    const book = data[key];
    const ids = [book?.identifiers?.isbn_13, book?.identifiers?.isbn_10]
      .filter(Array.isArray)
      .flat()
      .map((id) => parseIdentifier(String(id)));
    const exact =
      ids.length && ids.every((id) => id.type?.startsWith("ISBN") && id.normalized === isbn);
    const status = !book
      ? "missing"
      : !exact
        ? "ambiguous"
        : book.title?.trim()
          ? "hit"
          : "untitled";
    console.log(
      region,
      isbn,
      status,
      Date.now() - started,
      status === "hit"
        ? [
            book.title,
            book.authors?.map((a) => a.name),
            book.publishers?.map((p) => p.name),
            book.publish_date,
          ]
        : "",
    );
  } catch (error) {
    console.log(region, isbn, error.cause?.code ?? error.name, Date.now() - started);
  } finally {
    await new Promise((resolve) => setTimeout(resolve, 1100));
  }
}
