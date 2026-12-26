import type { Book } from "./books.ts";
import type { ImageType } from "./private-images.ts";
import type { Purchase } from "./purchase.ts";
import type { SignatureRecord } from "./signatures.ts";

export type ExportData = {
  items: (Book & { purchase?: Purchase })[];
  shelves: {
    id: string;
    code: string;
    name: string;
    room: string | null;
    notes: string | null;
    has_photo: number;
    created_at: string;
    updated_at: string;
  }[];
  signatures: (SignatureRecord & { item_id: string; is_public: number; created_at: string })[];
  images: {
    id: string;
    item_id: string;
    image_type: ImageType;
    is_public: number;
    caption: string | null;
    sort_order: number;
    created_at: string;
  }[];
};
