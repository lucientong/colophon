import { useState } from "react";
import type { BookInput } from "../shared/books.ts";
import { bookFields, type LookupCandidate, type LookupResult } from "../shared/lookup.ts";
import type { Media } from "../shared/media.ts";
import { type Artist, initialArtist } from "./artists.ts";
import type { PendingScan } from "./barcodes.ts";
import {
  type FieldOption,
  type Fill,
  type LookupKey,
  type LookupRow,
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
  changed: (form: HTMLFormElement) => void,
  savedBook?: BookInput,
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
          opt.weak === !!scan.chosenWeak &&
          opt.value === String(value ?? "") &&
          opt.sources.some((s) => s === scan.source)
        );
      });
      if (choice)
        selected[key] = { ...choice, sources: choice.sources.filter((s) => s === scan.source) };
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
      changed(form);
    }
    return Object.keys(added).length;
  }

  function receive(form: HTMLFormElement, next: LookupResult) {
    setResult(next);
    // A saved record or previous selection is preview-only. Don't add
    // fields from another edition while the owner is comparing providers.
    if (savedBook || (media === "book" && Object.keys(applied).length)) return 0;
    const details = reviewLookup(media, next);
    const suggestions = details.fill;
    for (const key of details.fields.keys()) {
      const field = form.elements.namedItem(key);
      if (field instanceof HTMLInputElement && field.value.trim() && !applied[key]) edited(key);
    }
    for (const key of skipped) delete suggestions[key];
    return fill(form, suggestions);
  }

  function original(key: LookupKey) {
    return String((key !== "discogs_id" && savedBook ? savedBook[key] : null) ?? "");
  }

  function adoptBook(form: HTMLFormElement, row: LookupRow) {
    if (media !== "book" || !review?.rows.includes(row)) return;
    const changes = [];
    const replacements = [];
    for (const key of bookFields) {
      const field = form.elements.namedItem(key);
      if (
        skipped.includes(key) ||
        !(field instanceof HTMLInputElement) ||
        field.matches(":disabled") ||
        field.value !== (applied[key]?.value ?? original(key))
      )
        continue;
      const value = String(row[key] ?? "").trim();
      // Remove stale autofill from the previous version, but never erase
      // saved facts when the new source lacks a field.
      if (!value && !applied[key]) continue;
      if (value && original(key) && value !== field.value)
        replacements.push(`${fieldName(media, key)} · ${field.value} → ${value}`);
      changes.push({ key, field, value });
    }
    if (!changes.length) return "已保留手填内容，没有可替换的字段。";
    if (
      replacements.length &&
      !window.confirm(
        [
          `使用 ${row.source} 替换以下内容？`,
          ...replacements,
          "手填内容保留，保存修改后才会写入收藏。",
        ].join("\n"),
      )
    )
      return;
    const next = { ...applied };
    for (const { key, field, value } of changes) {
      field.value = value || original(key);
      if (value) next[key] = { value, sources: [row.source], weak: !!row.weak };
      else delete next[key];
    }
    setApplied(next);
    changed(form);
    return "";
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
        if (field instanceof HTMLInputElement && field.value === applied[key].value)
          field.value = original(key);
      }
      setApplied((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
    changed(form);
  }

  function reset(form: HTMLFormElement | null, keepEdits = false) {
    undo(form);
    setResult(undefined);
    if (!keepEdits) setSkipped([]);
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
        {info.sources.join("、")}
        {media === "book" && info.weak ? " · 待核对" : ""} ×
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
    ([key]) => !applied[key] && !skipped.includes(key) && !original(key),
  );
  return {
    media,
    result,
    rows: review?.rows,
    recommendation: review?.recommendation,
    saved: !!savedBook,
    adoptBook,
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
