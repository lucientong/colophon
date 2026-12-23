export type LookupCandidate = {
  title: string;
  creator: string | null;
  publisher_or_label: string | null;
  release_year: number | null;
};

export type LookupResult = { candidate: LookupCandidate; source: string } | { candidate: null };
