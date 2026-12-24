export type LookupSource =
  "Open Library" | "Google Books" | "MusicBrainz" | "Wikidata" | "UPCitemdb";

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
  source?: LookupSource;
  sourceUrl?: string;
  weak?: boolean;
  publisher_or_label: string | null;
  release_year: number | null;
};

export type LookupResult = { attempts?: LookupAttempt[] } & (
  | { candidate: LookupCandidate; source: LookupSource }
  | { candidate: null; source: LookupSource; choices: LookupCandidate[] }
  | { candidate: null }
);
