import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewLookup } from "../src/client/review-lookup.ts";
import type { LookupCandidate } from "../src/shared/lookup.ts";

const item: LookupCandidate = {
  title: "折纸",
  creator: "清风",
  publisher_or_label: "纸页社",
  release_year: 2014,
};

test("equal book fields are safe but conflicts, weak leads require review while a failed secondary source does not block", () => {
  const agreed = reviewLookup("book", {
    source: "Open Library",
    candidate: null,
    choices: [item, { ...item, source: "Google Books" }],
  });
  assert.equal(agreed.batchSafe, true);
  assert.equal(
    reviewLookup("book", { source: "Google Books", candidate: { ...item, creator: null } })
      .batchSafe,
    false,
  );
  assert.deepEqual(agreed.draft, { ...item, media_type: "book" });
  assert.deepEqual(agreed.fill.title?.sources, ["Open Library", "Google Books"]);
  const conflict = reviewLookup("book", {
    source: "Open Library",
    candidate: null,
    choices: [item, { ...item, source: "Wikidata", creator: "南风", publisher_or_label: null }],
  });
  assert.equal(conflict.batchSafe, false);
  assert.equal(conflict.draft.creator, undefined);
  assert.equal(conflict.draft.publisher_or_label, undefined);
  assert.equal(conflict.draft.title, item.title);
  assert.equal(conflict.fields.get("creator")?.length, 2);
  const weak = reviewLookup("book", {
    source: "Google Books",
    candidate: null,
    choices: [{ ...item, weak: true }],
  });
  assert.equal(weak.draft.title, "");
  assert.equal(weak.batchSafe, false);
  assert.equal(weak.fields.get("creator")?.[0]?.weak, true);
  const partial = reviewLookup("book", {
    source: "Open Library",
    candidate: item,
    attempts: [
      { source: "Open Library", status: "matched" },
      { source: "Wikidata", status: "timeout" },
    ],
  });
  assert.equal(partial.batchSafe, true);
  assert.equal(partial.draft.title, item.title);
});

test("physical details, unverified product formats and ambiguous releases never enter bulk save", () => {
  const pressing = { ...item, region: "US", edition_note: "LP", artist_id: "wikidata:Q12" };
  const vinyl = reviewLookup("vinyl", { source: "Wikidata", candidate: pressing });
  assert.equal(vinyl.draft.metadata?.artist_id, pressing.artist_id);
  assert.equal(vinyl.draft.region, undefined);
  assert.equal(vinyl.draft.release_year, undefined);
  assert.equal(vinyl.draft.edition_note, undefined);
  assert.equal(vinyl.batchSafe, false);
  const two = reviewLookup("vinyl", {
    source: "Wikidata",
    candidate: null,
    choices: [pressing, { ...pressing, artist_id: "wikidata:Q14" }],
  });
  assert.equal(two.draft.metadata, undefined);
  assert.equal(two.batchSafe, false);
  const ambiguous = reviewLookup("vinyl", {
    source: "MusicBrainz",
    candidate: null,
    choices: [item],
  });
  assert.equal(ambiguous.draft.title, "");
  assert.equal(ambiguous.batchSafe, false);
  assert.equal(reviewLookup("game", { source: "UPCitemdb", candidate: item }).batchSafe, false);
  assert.equal(reviewLookup("book", { source: "MusicBrainz", candidate: item }).draft.title, "");
});
