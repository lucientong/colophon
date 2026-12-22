export const signatureLimits = {
  signer_name: 120,
  signed_date: 10,
  signed_location: 300,
  inscription: 3000,
  story_note: 5000,
  image_id: 300,
} as const;

export type SignatureFields = {
  [K in keyof typeof signatureLimits]: string | null;
} & { signer_name: string };

export type SignatureRecord = SignatureFields & { id: string };

export type SignatureArchive = {
  revision: number;
  signatures: SignatureRecord[];
  photos: { id: string; caption: string | null }[];
};

export function validSignatureDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith("0000")) return false;
  const parsed = new Date(date);
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === date;
}
