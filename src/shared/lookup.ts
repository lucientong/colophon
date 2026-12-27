export type LookupSource =
  | "Open Library"
  | "Google Books"
  | "MusicBrainz"
  | "Wikidata"
  | "UPCitemdb"
  | "Discogs"
  | "日版资料"
  | "Gemini";

export type LookupAttempt = {
  source: LookupSource;
  status: "matched" | "weak" | "missing" | "timeout" | "unavailable" | "limited";
};

export type LookupCandidate = {
  title: string;
  region?: string | null;
  edition_note?: string | null;
  creator: string | null;
  artist_id?: string;
  discogs_id?: string;
  source?: LookupSource;
  sourceUrl?: string;
  ambiguous?: boolean;
  weak?: boolean;
  publisher_or_label: string | null;
  release_year: number | null;
};

export type LookupResult = {
  attempts?: LookupAttempt[];
  guidance?: {
    text: string;
    searchEntry: string;
    searchReported?: boolean;
    links: { url: string; label: string }[];
  };
} & (
  | { candidate: LookupCandidate; source: LookupSource }
  | { candidate: null; source: LookupSource; choices: LookupCandidate[] }
  | { candidate: null }
);

export const bookFields = ["title", "creator", "publisher_or_label", "release_year"] as const;

// A script difference alone could just as easily indicate a translation.
// This narrow hint only covers syllable-separated romanizations of a Han title.
export function possibleRomanization(latin: string, han: string) {
  if (!/^\p{Script=Han}{3,}$/u.test(han)) return false;
  const words = latin.toLowerCase().split(/[\s'-]+/);
  return (
    words.length === Array.from(han).length &&
    words.some((word) => /^(?:[jqx]|[zcs]h)|(?:[aeio]ng|[iu][aeiou])$/.test(word)) &&
    words.every((word) =>
      /^(?:[bpmfdtnlgkhjqxrzcsyw]|[zcs]h)?(?:a|ai|ao|an|ang|o|ou|ong|e|ei|en|eng|er|i|ia|iao|ie|iu|ian|in|iang|ing|iong|u|ua|uo|uai|ui|uan|un|uang|ue|ü|üe)$/.test(
        word,
      ),
    )
  );
}

// Preserve evidence tiers. Order within a tier must not depend on which
// provider happened to finish first in the scanner.
export function rankBooks<T extends LookupCandidate>(rows: T[]): T[] {
  const sources: LookupSource[] = ["Open Library", "Wikidata", "Google Books"];
  const romanized = (row: T) =>
    rows.some(
      (other) => !!other.weak === !!row.weak && possibleRomanization(row.title, other.title),
    );
  const completeness = (row: T) => bookFields.filter((key) => row[key]).length;
  return [...rows].sort(
    (a, b) =>
      Number(!!a.weak) - Number(!!b.weak) ||
      Number(!!a.ambiguous) - Number(!!b.ambiguous) ||
      Number(romanized(a)) - Number(romanized(b)) ||
      completeness(b) - completeness(a) ||
      sources.indexOf(a.source ?? "Google Books") - sources.indexOf(b.source ?? "Google Books"),
  );
}
