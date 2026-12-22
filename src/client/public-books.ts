export type PublicBook = {
  id: string;
  title: string;
  original_title: string | null;
  creator: string | null;
  publisher_or_label: string | null;
  region: string | null;
  language: string | null;
  release_year: number | null;
  edition_note: string | null;
  has_signed: boolean;
};

export type PublicDetail = PublicBook & { signatures: { signer_name: string }[] };

function fetchPublic(path: string, signal: AbortSignal) {
  return fetch(`/api/public/${path}`, {
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
}

// Keep the visitor view and its search fields independent from the private index.
function publicFields(book: PublicBook): PublicBook {
  const {
    id,
    title,
    original_title,
    creator,
    publisher_or_label,
    region,
    language,
    release_year,
    edition_note,
    has_signed,
  } = book;
  if (
    typeof id !== "string" ||
    !id ||
    typeof title !== "string" ||
    !title ||
    typeof has_signed !== "boolean" ||
    !(release_year === null || Number.isInteger(release_year)) ||
    ![original_title, creator, publisher_or_label, region, language, edition_note].every(
      (field) => field === null || typeof field === "string",
    )
  )
    throw new Error("Invalid public book");
  return {
    id,
    title,
    original_title,
    creator,
    publisher_or_label,
    region,
    language,
    release_year,
    edition_note,
    has_signed,
  };
}

export async function loadPublicBooks(signal: AbortSignal): Promise<PublicBook[]> {
  const response = await fetchPublic("index", signal);
  if (!response.ok) throw new Error("Library unavailable");
  const { items } = await response.json();
  if (!Array.isArray(items)) throw new Error("Invalid public index");
  return items.map(publicFields);
}

export async function loadPublicDetail(
  id: string,
  signal: AbortSignal,
): Promise<PublicDetail | null> {
  const response = await fetchPublic(`items/${encodeURIComponent(id)}`, signal);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Book unavailable");
  const { item } = (await response.json()) as { item: PublicDetail };
  if (item.id !== id || !Array.isArray(item.signatures)) throw new Error("Invalid detail");
  const signatures = item.has_signed
    ? item.signatures.map(({ signer_name }) => {
        if (typeof signer_name !== "string") throw new Error("Invalid signature");
        return { signer_name };
      })
    : [];
  return { ...publicFields(item), signatures };
}

function fold(text: string) {
  return text.normalize("NFKC").toLowerCase().trim();
}

export function filterPublicBooks(books: PublicBook[], query: string, signed: boolean) {
  const terms = fold(query).split(/\s+/);
  return books.filter((book) => {
    if (signed && !book.has_signed) return false;
    if (!terms[0]) return true;
    const content = fold(
      [
        book.title,
        book.original_title,
        book.creator,
        book.publisher_or_label,
        book.region,
        book.language,
        book.release_year,
        book.edition_note,
      ].join(" "),
    );
    return terms.every((term) => content.includes(term));
  });
}
