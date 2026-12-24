import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Artist,
  applyArtistName,
  artistIdInput,
  artistMatches,
  initialArtist,
} from "../src/client/artists.ts";
import type { BookInput } from "../src/shared/books.ts";

const first: Artist = {
  name: "夜舟",
  credit: "Night-Jar",
  aliases: "夜船，墨夜",
  id: "discogs:42",
};
const second: Artist = {
  name: "NIGHT JAR",
  credit: "Night Jar",
  aliases: "夜船",
  id: "discogs:43",
};
const next: BookInput = {
  title: "同一个海湾",
  media_type: "vinyl",
  creator: "NIGHT-JAR",
  region: "中国",
  metadata: { artist_id: first.id },
};

test("a unique, same-source artist ID reuses the chosen name while preserving each credit", () => {
  const artists = [first, second, { ...first, credit: "夜船" }];
  assert.deepEqual(initialArtist(artists, next, true), { ...first, credit: "NIGHT-JAR" });
  assert.equal(
    initialArtist(artists, { ...next, metadata: { artist_id: second.id } }, true).name,
    second.name,
  );
  assert.equal(
    initialArtist(artists, { ...next, metadata: { artist_id: "wikidata:Q42" } }, true).name,
    next.creator,
  );
  assert.equal(
    initialArtist(
      artists,
      { ...next, creator: "已选名称", metadata: { artist_credit: "署名", artist_id: first.id } },
      true,
    ).name,
    "已选名称",
  );
  assert.equal(initialArtist(artists, next, false).name, next.creator);
  assert.equal(
    initialArtist([...artists, { ...first, name: "另一名称" }], next, true).name,
    next.creator,
  );
});

test("matching by alias, case, spacing or punctuation requires a choice, never automatic merging", () => {
  const artists = [first, second];
  const incoming = initialArtist(artists, { ...next, creator: "Night‑Jar", metadata: {} }, true);
  assert.equal(incoming.name, "Night‑Jar");
  assert.deepEqual(artistMatches(artists, incoming), artists);
  assert.deepEqual(artistMatches(artists, { ...incoming, credit: "墨夜" }), [first]);
  const otherSource = { ...incoming, id: "wikidata:Q111" };
  assert.deepEqual(artistMatches(artists, otherSource), artists);
  assert.equal(applyArtistName(otherSource, first).id, otherSource.id);
  assert.deepEqual(artistMatches(artists, { ...incoming, id: first.id }), [first]);
  assert.deepEqual(applyArtistName(incoming, first), { ...first, credit: "Night‑Jar" });
});

test("pasted artist links normalize locally and never fold release IDs or unrelated domains", () => {
  assert.equal(artistIdInput("https://www.discogs.com/artist/42-Night-Jar?lang=en"), "discogs:42");
  assert.equal(
    artistIdInput("https://musicbrainz.org/artist/12345678-9ABC-4000-8000-123456789ABC/"),
    "musicbrainz:12345678-9abc-4000-8000-123456789abc",
  );
  assert.equal(artistIdInput("https://www.wikidata.org/wiki/Q42#name"), "wikidata:Q42");
  for (const raw of [
    "https://www.discogs.com/release/42",
    "https://www.discogs.com.invalid/artist/42",
    "https://musicbrainz.org/artist/42",
    "discogs:42",
  ])
    assert.equal(artistIdInput(raw), raw);
});
