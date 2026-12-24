export type LookupCandidate = {
  title: string;
  region?: string | null;
  edition_note?: string | null;
  creator: string | null;
  publisher_or_label: string | null;
  release_year: number | null;
};

export type LookupResult =
  | { candidate: LookupCandidate; source: "Open Library" | "MusicBrainz" }
  | { candidate: null; source: "MusicBrainz"; choices: LookupCandidate[] }
  | { candidate: null };
