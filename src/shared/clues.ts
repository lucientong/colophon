import { barcode } from "./barcode.ts";

export const maxClueLength = 120;
export const maxClueBytes = 512 * 1024;
export const maxClueEdge = 1024;

export function validClue(clue: string, hasImage: boolean): boolean {
  if (clue.length > maxClueLength || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(clue)) return false;
  const hint = clue.normalize("NFKC").trim();
  if (!hint) return hasImage;
  // A product clue is a short name or model number. Keep links and account
  // addresses out of search, and leave valid barcodes on the no-photo path.
  const numbers = hint.match(/\d[\d\s\u2010-\u2015-]{6,}[\dX]/gi);
  return (
    !numbers?.some((value) => barcode(value)) && !/(:\/\/|www\.|\S+@\S+|防伪码|验证码)/i.test(hint)
  );
}
