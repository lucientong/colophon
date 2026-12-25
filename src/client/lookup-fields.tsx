import { useState } from "react";
import type { LookupCandidate, LookupResult } from "../shared/lookup.ts";
import type { Media } from "../shared/media.ts";
import { type Artist, initialArtist } from "./artists.ts";
import type { PendingScan } from "./barcodes.ts";
import {
  type FieldOption,
  type Fill,
  type LookupKey,
  lookupKeys,
  reviewLookup,
} from "./review-lookup.ts";

export function fieldName(media: Media, key: LookupKey) {
  const names = {
    title: media === "book" ? "书名" : "名称",
    creator: media === "vinyl" ? "艺人" : "作者",
    publisher_or_label: media === "book" ? "出版社" : media === "vinyl" ? "厂牌" : "发行方",
    release_year: media === "book" ? "出版年" : "发行年份",
    edition_note: media === "book" ? "版次说明" : "版本说明",
    region: "发行地区",
    discogs_id: "Discogs 发行 ID",
  };
  return names[key];
}

export function useCompletion(
  media: Media,
  scan: PendingScan | undefined,
  artists: Artist[],
  artist: Artist,
  setArtist: React.Dispatch<React.SetStateAction<Artist>>,
  changed: () => void,
) {
  const [result, setResult] = useState(scan?.lookup);
  const review = result && reviewLookup(media, result);
  const [applied, setApplied] = useState<Fill>(() => {
    if (!scan?.draft || !review) return {};
    if (!scan.chosen) return review.fill;
    const selected: Fill = {};
    const draft = scan.draft;
    for (const [key, options] of review.fields) {
      const choice = options.find((opt) => {
        const value =
          key === "discogs_id"
            ? draft.metadata?.discogs_id
            : key === "creator"
              ? draft.metadata?.artist_credit || draft.creator
              : draft[key];
        return (
          !opt.weak &&
          opt.value === String(value ?? "") &&
          opt.sources.some((s) => s === scan.source)
        );
      });
      if (choice) selected[key] = choice;
    }
    return selected;
  });
  const [skipped, setSkipped] = useState<LookupKey[]>([]);
  const vinyl = media === "vinyl";
  const [priorArtist, setPriorArtist] = useState<Artist>({
    name: "",
    credit: "",
    aliases: "",
    id: "",
  });

  // Manual edits take ownership of the entire field, including an intentional deletion.
  function edited(name: string) {
    if (!lookupKeys.includes(name as LookupKey)) return;
    const key = name as LookupKey;
    setApplied((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setSkipped((prev) => (prev.includes(key) ? prev : [...prev, key]));
  }

  function fill(form: HTMLFormElement, suggestions: Fill) {
    const added: Fill = {};
    for (const key of lookupKeys) {
      const option = suggestions[key];
      const field = form.elements.namedItem(key);
      if (
        !option ||
        !(field instanceof HTMLInputElement) ||
        field.matches(":disabled") ||
        field.value.trim()
      )
        continue;
      if (vinyl && key === "creator") {
        setPriorArtist(artist);
        setArtist((prev) =>
          prev.id || prev.credit || prev.aliases
            ? { ...prev, name: option.value }
            : initialArtist(
                artists,
                {
                  title: "",
                  media_type: "vinyl",
                  creator: option.value,
                  metadata: { artist_id: option.artistId },
                },
                true,
              ),
        );
      } else field.value = option.value;
      added[key] = option;
    }
    if (Object.keys(added).length) {
      setApplied((prev) => ({ ...prev, ...added }));
      changed();
    }
    return Object.keys(added).length;
  }

  function receive(form: HTMLFormElement, next: LookupResult) {
    setResult(next);
    const details = reviewLookup(media, next);
    const suggestions = details.fill;
    for (const key of details.fields.keys()) {
      const field = form.elements.namedItem(key);
      if (field instanceof HTMLInputElement && field.value.trim() && !applied[key]) edited(key);
    }
    for (const key of skipped) delete suggestions[key];
    return fill(form, suggestions);
  }

  // A catalog number can span multiple pressings. Only borrow descriptive
  // fields on an explicit choice. Never infer the release, date, region or IDs.
  function borrow(form: HTMLFormElement, candidate: LookupCandidate) {
    const suggestions: Fill = {};
    for (const key of ["title", "creator", "publisher_or_label"] as const) {
      const value = candidate[key];
      if (value && !skipped.includes(key))
        suggestions[key] = { value, sources: ["Discogs"], weak: true };
    }
    return fill(form, suggestions);
  }

  function undo(form: HTMLFormElement | null, name?: LookupKey) {
    if (!form) return;
    for (const key of lookupKeys) {
      if (!applied[key] || (name && name !== key)) continue;
      if (vinyl && key === "creator") setArtist(priorArtist);
      else {
        const field = form.elements.namedItem(key);
        if (field instanceof HTMLInputElement) field.value = "";
      }
      setApplied((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
    changed();
  }

  function reset(form: HTMLFormElement | null) {
    undo(form);
    setResult(undefined);
    setSkipped([]);
  }

  function badge(name: string) {
    const key = name as LookupKey;
    const info = applied[key];
    if (!info) return null;
    return (
      <button
        className="lookup-badge"
        data-weak={info.weak}
        type="button"
        aria-label={`还原${fieldName(media, key)}`}
        onClick={(e) => undo(e.currentTarget.form, key)}
      >
        {info.sources.join("、")} ×
      </button>
    );
  }

  function choose(form: HTMLFormElement | null, key: LookupKey, option?: FieldOption) {
    if (!form) return;
    if (!option) return edited(key);
    if (!fill(form, { [key]: option })) {
      const field = form.elements.namedItem(key);
      if (field instanceof HTMLInputElement) field.focus();
    }
  }
  const open = [...(review?.fields ?? [])].filter(
    ([key]) => !applied[key] && !skipped.includes(key),
  );
  return {
    media,
    result,
    rows: review?.rows,
    applied,
    open,
    edited,
    receive,
    borrow,
    undo,
    reset,
    badge,
    choose,
  };
}

export type Completion = ReturnType<typeof useCompletion>;
