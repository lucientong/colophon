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
