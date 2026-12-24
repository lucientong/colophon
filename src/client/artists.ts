import type { Book, BookInput } from "../shared/books.ts";
import { validArtistId } from "../shared/media.ts";
import { artistKey } from "../shared/search.ts";

export type Artist = { name: string; credit: string; aliases: string; id: string };

// Treat pasted links as text. No requests are made, and query parameters
// or unrelated resource types (such as Discogs releases) never enter storage.
export function artistIdInput(value: string) {
  const raw = value.trim();
  const link = raw.split(/[?#]/, 1)[0] ?? "";
  const discogs =
    /^https:\/\/(?:www\.)?discogs\.com\/(?:[a-zA-Z_-]+\/)?artist\/([1-9]\d*)(?:-[^/]*)?\/?$/.exec(
      link,
    );
  const mb = /^https:\/\/musicbrainz\.org\/artist\/([a-fA-F0-9-]+)\/?$/.exec(link);
  const wd = /^https:\/\/(?:www\.)?wikidata\.org\/wiki\/(Q[1-9]\d*)\/?$/.exec(link);
  const id = discogs
    ? `discogs:${discogs[1]}`
    : mb
      ? `musicbrainz:${mb[1]?.toLowerCase()}`
      : wd
        ? `wikidata:${wd[1]}`
        : raw;
  return validArtistId(id) ? id : raw;
}

function fromRecord(item: BookInput): Artist {
  return {
    name: item.creator ?? "",
    credit: item.metadata?.artist_credit ?? "",
    aliases: item.metadata?.artist_aliases ?? "",
    id: item.metadata?.artist_id ?? "",
  };
}

// Rebuild from the owner snapshot, never keep an index after logout.
export function knownArtists(books?: Book[], except?: string) {
  return (books ?? [])
    .filter((book) => book.id !== except && book.media_type === "vinyl" && book.creator)
    .map(fromRecord);
}

export function artistMatches(artists: Artist[], artist: Artist) {
  const key = artistKey(artist.credit || artist.name);
  const matches = new Map<string, Artist>();
  for (const a of artists) {
    // Different IDs from one provider are distinct. Across providers only
    // offer a manual choice by name, preserving the incoming provider's ID.
    if (artist.id && a.id && artist.id.split(":", 1)[0] === a.id.split(":", 1)[0]) {
      if (a.id !== artist.id) continue;
    } else if (
      !key ||
      ![a.name, a.credit, ...a.aliases.split(/[,，]/)].some((n) => artistKey(n) === key)
    )
      continue;
    const identity = JSON.stringify([a.name, a.id]);
    if (!matches.has(identity)) matches.set(identity, a);
  }
  return [...matches.values()];
}

export function applyArtistName(artist: Artist, selected: Artist): Artist {
  return {
    name: selected.name,
    id: artist.id || selected.id,
    credit: artist.credit || artist.name,
    aliases: artist.aliases || selected.aliases,
  };
}

export function initialArtist(artists: Artist[], item: BookInput, incoming: boolean): Artist {
  const artist = fromRecord(item);
  if (!incoming || item.media_type !== "vinyl" || !artist.name) return artist;
  if (!artist.credit) artist.credit = artist.name;
  // An explicitly curated name wins, even over a stable identifier.
  if (!artist.id || artist.name !== artist.credit) return artist;
  const exact = artistMatches(artists, artist).filter((a) => a.id === artist.id);
  return exact.length === 1 && exact[0] ? applyArtistName(artist, exact[0]) : artist;
}
