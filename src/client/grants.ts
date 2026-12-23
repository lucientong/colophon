import type { Book } from "../shared/books.ts";
import type { ImageList, PrivateImage } from "../shared/private-images.ts";
import {
  type SignatureArchive,
  type SignatureRecord,
  signatureLimits,
} from "../shared/signatures.ts";
import type { Session } from "./books.ts";
import { checkImages, requestImages } from "./private-images.ts";

export type Grants = { image_ids: string[]; signature_ids: string[] };
export type GrantSnapshot = {
  images: PrivateImage[];
  signatures: SignatureRecord[];
  initial: Grants;
};

function uniqueIds(ids: string[]) {
  return (
    Array.isArray(ids) &&
    ids.every((id) => typeof id === "string" && id && id.trim() === id && !id.includes("\0")) &&
    new Set(ids).size === ids.length
  );
}

export function grantSnapshot(
  revision: number,
  list: ImageList,
  archive: SignatureArchive,
  grants: Grants & { revision: number },
): GrantSnapshot {
  const { images } = checkImages(list, revision);
  const { signatures } = archive;
  const { image_ids, signature_ids } = grants;
  if (
    archive.revision !== revision ||
    grants.revision !== revision ||
    !Array.isArray(signatures) ||
    !uniqueIds(images.map((image) => image.id)) ||
    !uniqueIds(signatures.map((record) => record.id)) ||
    !signatures.every(
      (record) =>
        typeof record.signer_name === "string" &&
        record.signer_name.trim() &&
        (Object.keys(signatureLimits) as (keyof typeof signatureLimits)[]).every(
          (key) => record[key] === null || typeof record[key] === "string",
        ),
    ) ||
    !uniqueIds(image_ids) ||
    !uniqueIds(signature_ids) ||
    image_ids.some((id) => !images.some((image) => image.id === id)) ||
    signature_ids.some((id) => !signatures.some((record) => record.id === id))
  )
    throw new Error("Inconsistent grant snapshot");
  return { images, signatures, initial: { image_ids, signature_ids } };
}

export function canGrantImage(image: PrivateImage, signatures: SignatureRecord[], ids: string[]) {
  const linked = signatures.filter((record) => record.image_id === image.id);
  if (image.image_type !== "signature") return !image.linked && linked.length === 0;
  return linked.length > 0 && linked.every((record) => ids.includes(record.id));
}

export function toggleGrant(
  selection: Grants,
  type: keyof Grants,
  id: string,
  snapshot: GrantSnapshot,
): Grants {
  const previous = selection[type];
  const ids = previous.includes(id) ? previous.filter((key) => key !== id) : [...previous, id];
  const next = { ...selection, [type]: ids };
  return {
    signature_ids: next.signature_ids,
    image_ids: next.image_ids.filter((key) =>
      snapshot.images.some(
        (image) =>
          image.id === key && canGrantImage(image, snapshot.signatures, next.signature_ids),
      ),
    ),
  };
}

type Access = { book: Pick<Book, "id" | "revision">; session: Session; onExpire: () => void };

async function request(
  { book, session, onExpire }: Access,
  signal: AbortSignal,
  resource: "signatures" | "grants",
  selection?: Grants,
) {
  const response = await fetch(`/api/admin/items/${encodeURIComponent(book.id)}/${resource}`, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([signal, session.signal, AbortSignal.timeout(15000)]),
    ...(selection && {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": session.csrfToken },
      body: JSON.stringify({
        revision: book.revision,
        confirm_public: true,
        image_ids: selection.image_ids,
        signature_ids: selection.signature_ids,
      }),
    }),
  });
  if (response.status === 401 || response.status === 403) onExpire();
  if (!response.ok) throw new Error("Grant request failed");
  return response.json();
}

export async function loadGrants(access: Access, signal: AbortSignal) {
  const { session, book, onExpire } = access;
  const [images, archive, grants] = await Promise.all([
    requestImages(session, book.id, signal, onExpire).then((response) => response.json()),
    request(access, signal, "signatures"),
    request(access, signal, "grants"),
  ]);
  return grantSnapshot(book.revision, images, archive, grants);
}

export async function saveGrants(access: Access, selection: Grants) {
  const { item } = await request(access, access.session.signal, "grants", selection);
  if (
    item?.id !== access.book.id ||
    item.visibility !== "public" ||
    !Number.isSafeInteger(item.revision) ||
    item.revision <= access.book.revision
  )
    throw new Error("Unconfirmed grant revision");
  return item as Book;
}
