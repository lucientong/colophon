import type { Media, Metadata } from "./media.ts";
export const bookTextLimits = {
  title: 300,
  creator: 300,
  original_title: 300,
  aliases: 500,
  publisher_or_label: 300,
  region: 32,
  language: 32,
  identifier_value: 80,
  edition_note: 300,
  shelf_location: 300,
  notes: 5000,
  signer_name: 120,
} as const;

export const bookStatuses = ["owned", "lent", "preorder", "wishlist", "sold", "gifted"] as const;
export type BookStatus = (typeof bookStatuses)[number];

export function isFormer(status: BookStatus) {
  return status === "sold" || status === "gifted";
}

export const lifecycleLimits = { borrower: 120, recipient: 120, memo: 1000 } as const;
export type Lifecycle = {
  borrower?: string;
  lent_date?: string;
  disposed_date?: string;
  amount_minor?: number;
  recipient?: string;
  memo?: string;
};

type CoreInput = {
  title: string;
  status?: BookStatus;
  release_year?: number | null;
} & {
  [K in Exclude<keyof typeof bookTextLimits, "title">]?: string | null;
};

type Extras = { lifecycle?: Lifecycle; tags?: string[]; metadata?: Metadata };
export type BookInput = CoreInput & Extras & { media_type?: Media };
export type Book = Required<Omit<CoreInput, "aliases">> &
  Extras & {
    aliases?: string;
    inscriptions?: string[];
    has_images?: boolean;
    spine_id?: string;
    shelf_slot_id?: string | null;
    shelf_slot_code?: string | null;
    shelf_slot_name?: string | null;
    id: string;
    revision: number;
    visibility: "private" | "public";
    media_type: Media;
    identifier_norm: string | null;
    identifier_type: string | null;
    signer_names: string[];
    signer_editable: boolean;
    created_at: string;
    updated_at: string;
  };

// ISBN-10 maps to its 978 counterpart only after the original checksum passes.
function checkDigit(prefix: string) {
  const sum = [...prefix].reduce((total, n, i) => total + Number(n) * (i % 2 ? 3 : 1), 0);
  return String((10 - (sum % 10)) % 10);
}

export function parseIdentifier(value: string) {
  const raw = value.normalize("NFKC").trim().toUpperCase();
  const digits = raw.replace(/[\s\u2010-\u2015-]/g, "");
  if (/^\d{9}[\dX]$/.test(digits)) {
    const sum = [...digits].reduce(
      (total, n, i) => total + (n === "X" ? 10 : Number(n)) * (10 - i),
      0,
    );
    if (sum % 11 === 0) {
      const prefix = `978${digits.slice(0, 9)}`;
      return { type: "ISBN10", normalized: prefix + checkDigit(prefix) };
    }
  }
  if (/^\d{13}$/.test(digits) && digits[12] === checkDigit(digits.slice(0, 12))) {
    const isbn = digits.startsWith("978") || /^979[1-9]/.test(digits);
    return { type: isbn ? "ISBN13" : "EAN", normalized: digits };
  }
  return { type: null, normalized: raw };
}

export function normalizeIdentifier(value: string): string {
  return parseIdentifier(value).normalized;
}
