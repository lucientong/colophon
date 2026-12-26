import {
  isKitBacklog,
  isMedia,
  type KitStatus,
  type KitTechnique,
  kitStatuses,
  kitTechniques,
  metadataFor,
  reusableMetadata,
  validTags,
} from "../shared/media.ts";
import { publicMetadata } from "../shared/public-media.ts";
export function parseTags(value: string) {
  return Array.from(
    new Set(
      value
        .split(/[,，、]/)
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  );
}

import {
  type Book,
  type BookInput,
  bookStatuses,
  bookTextLimits,
  isFormer,
} from "../shared/books.ts";

import { kitNumber, matchesCode } from "../shared/search.ts";

export const statusNames = {
  owned: "已拥有",
  lent: "已借出",
  preorder: "在途",
  wishlist: "心愿单",
  sold: "已转售",
  gifted: "已赠出",
};

export type Session = {
  googleBooks?: boolean;
  gemini?: boolean;
  discogs?: boolean;
  csrfToken: string;
  signal: AbortSignal;
};

export function createShelfNotice(show: (text: string) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => clearTimeout(timer);
  function announce(text: string) {
    // Restart even when two saves produce exactly the same text.
    cancel();
    show(text);
    if (text) timer = setTimeout(() => show(""), 3000);
  }
  return { announce, cancel };
}

export function kitProgressInput(fields: FormData) {
  const owned = ["owned", "lent", "sold", "gifted"].includes(String(fields.get("status")));
  const selected = fields.getAll("techniques");
  const statuses = Object.keys(kitStatuses) as KitStatus[];
  const techniques = Object.keys(kitTechniques) as KitTechnique[];
  return {
    build_status: owned
      ? (statuses.find((status) => status === fields.get("build_status")) ?? null)
      : null,
    techniques: owned ? techniques.filter((key) => selected.includes(key)) : [],
  };
}

export function copyStatus(book: Book) {
  const status = statusNames[book.status];
  if (book.media_type !== "model_kit" || book.status === "preorder" || book.status === "wishlist")
    return status;
  const progress = book.metadata?.build_status;
  return `${status} · ${progress ? kitStatuses[progress] : "进度未记录"}`;
}

export function matchesKitProgress(book: Book, progress: string) {
  if (!progress) return true;
  if (book.media_type !== "model_kit" || book.status === "preorder" || book.status === "wishlist")
    return false;
  if (progress === "backlog") return isKitBacklog(book);
  if (progress === "unset") return !book.metadata?.build_status;
  return book.metadata?.build_status === progress;
}

export function copyBook(book: Book): BookInput {
  const {
    title,
    creator,
    original_title,
    aliases,
    publisher_or_label,
    region,
    language,
    identifier_value,
    edition_note,
    release_year,
  } = book;
  const metadata = book.metadata && reusableMetadata(book.metadata);
  return {
    title,
    creator,
    original_title,
    aliases,
    publisher_or_label,
    region,
    language,
    identifier_value,
    edition_note,
    release_year,
    status: "owned",
    ...(book.media_type !== "book" && { media_type: book.media_type }),
    ...(metadata && Object.keys(metadata).length > 0 && { metadata }),
  };
}

export async function requestBooks(
  session: Session,
  options?: {
    batch?: boolean;
    method: "PATCH" | "DELETE" | "POST";
    scanId?: string;
    scanSlot?: string;
    onlyNew?: boolean;
    id?: string;
    body: object;
  },
) {
  const url = !options
    ? "/api/admin/index"
    : options.batch
      ? "/api/admin/batch"
      : `/api/admin/items${options.id ? `/${encodeURIComponent(options.id)}` : ""}`;
  return fetch(url, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([session.signal, AbortSignal.timeout(15000)]),
    ...(options && {
      method: options.method,
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": session.csrfToken,
        ...(options.method === "POST" &&
          !options.id &&
          !options.batch &&
          options.scanId && {
            "Idempotency-Key": options.scanId,
            ...(options.scanSlot ? { "X-Scan-Slot": options.scanSlot } : {}),
            ...(options.onlyNew ? { "X-Scan-If-New": "1" } : {}),
          }),
      },
      body: JSON.stringify(options.body),
    }),
  });
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

// An incomplete index must not turn into a false negative or an unsafe edit.
export function indexBooks(items: unknown): Book[] {
  if (
    !Array.isArray(items) ||
    !items.every(
      (book) =>
        book &&
        typeof book.id === "string" &&
        book.id &&
        typeof book.title === "string" &&
        book.title.trim() &&
        isMedia(book.media_type) &&
        (book.metadata === undefined || metadataFor(book.media_type, book.metadata)) &&
        (book.tags === undefined || validTags(book.tags)) &&
        bookStatuses.includes(book.status) &&
        (book.visibility === "private" || book.visibility === "public") &&
        Number.isSafeInteger(book.revision) &&
        book.revision > 0 &&
        (book.release_year === null || Number.isInteger(book.release_year)) &&
        (book.identifier_norm === null || typeof book.identifier_norm === "string") &&
        (book.has_images === undefined || typeof book.has_images === "boolean") &&
        typeof book.signer_editable === "boolean" &&
        isStringList(book.signer_names) &&
        (book.inscriptions === undefined || isStringList(book.inscriptions)) &&
        Object.keys(bookTextLimits).every(
          (name) =>
            (name === "aliases" && book[name] === undefined) ||
            book[name] === null ||
            typeof book[name] === "string",
        ),
    )
  )
    throw new Error("Invalid book index");
  return items;
}

// Split the ranked results before filtering or paging. A copy on a later
// page still counts, and a version from another ISBN never inflates ownership.
export function groupMatches(books: Book[], query: string) {
  if (!query.trim()) return [{ heading: "", books }];
  const first = books.find((book) => matchesCode(book, query));
  if (!first) return [{ heading: "", books }];
  const matchingSets = new Set(
    books.filter((book) => kitNumber(book) && matchesCode(book, query)).map(kitNumber),
  );
  const next = books.findIndex(
    (book) => !matchesCode(book, query) && !matchingSets.has(kitNumber(book)),
  );

  const lego = first.metadata?.kit_type === "lego";
  const heading = lego
    ? "同条码或套装编号"
    : first.media_type === "model_kit"
      ? "同码模型"
      : first.media_type === "vinyl"
        ? "同码唱片"
        : "同码藏书";
  return [
    {
      heading,
      books: next < 0 ? books : books.slice(0, next),
    },
    { heading: lego ? "同系列" : "其他版本", books: next < 0 ? [] : books.slice(next) },
  ];
}

export function canPublishBook(book: Book) {
  return book.visibility === "private" && !isFormer(book.status);
}

export function canPublishSigner(book: Book) {
  return (
    canPublishBook(book) &&
    !!book.signer_name &&
    book.signer_editable &&
    book.signer_names.length <= 1 &&
    book.signer_name === (book.signer_names[0] ?? null) &&
    !book.inscriptions?.length
  );
}

// Never build a preview by subtracting private fields from the full record.
export function publicBookFields(book: Book) {
  return {
    media_type: book.media_type,
    metadata: publicMetadata(book.media_type, book.metadata),
    title: book.title,
    original_title: book.original_title,
    creator: book.creator,
    publisher_or_label: book.publisher_or_label,
    region: book.region,
    language: book.language,
    release_year: book.release_year,
    edition_note: book.edition_note,
  };
}

export function visibilityPatch(book: Book, publishSigner = false, coverId?: string) {
  const { revision } = book;
  if (book.visibility === "public") return { revision, visibility: "private" } as const;
  return {
    revision,
    visibility: "public",
    confirm_public: true,
    publish_signer: publishSigner && canPublishSigner(book),
    ...(book.has_images && coverId && { cover_id: coverId }),
  } as const;
}

export function batchVisibilityPatch(books: Book[], visibility: Book["visibility"]) {
  if (
    !books.length ||
    books.length > 100 ||
    books.some(
      (book) =>
        book.visibility === visibility || (visibility === "public" && !canPublishBook(book)),
    )
  )
    throw new Error("Invalid visibility selection");
  return {
    items: books.map(({ id, revision }) => ({ id, revision })),
    visibility,
    ...(visibility === "public" && { confirm_public: true }),
  };
}
