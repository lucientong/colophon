import { useEffect, useMemo, useRef, useState } from "react";
import {
  type Book,
  type BookInput,
  bookStatuses,
  bookTextLimits,
  isFormer,
} from "../shared/books.ts";
import {
  type KitType,
  kitTypes,
  type Media,
  mediaNames,
  type RecordFormat,
  recordFormats,
  validArtistId,
  validSetNumber,
} from "../shared/media.ts";
import { currentFirst, kitNumber } from "../shared/search.ts";
import { ArtistFields } from "./artist-fields.tsx";
import { artistIdInput, initialArtist, knownArtists } from "./artists.ts";
import { barcode, indexBarcodes, type PendingScan } from "./barcodes.ts";
import {
  canPublishBook,
  copyBook,
  copyStatus,
  indexBooks,
  parseTags,
  requestBooks,
  type Session,
  visibilityPatch,
} from "./books.ts";
import { ClueLookup } from "./clue-lookup.tsx";
import { CoverLookup, Credit } from "./cover-lookup.tsx";
import { GrantEditor } from "./grant-editor.tsx";
import { ImageManager } from "./image-manager.tsx";
import { LifecycleFields, readLifecycle, StatusSelect } from "./lifecycle.tsx";
import { Lookup } from "./lookup.tsx";
import { useCompletion } from "./lookup-fields.tsx";
import { MediaFields, readMetadata } from "./media-fields.tsx";
import { checkImages, imageForm, requestImages } from "./private-images.ts";
import { PublishPreview } from "./publish-preview.tsx";
import { PurchaseFields, purchaseInput } from "./purchase-fields.tsx";
import { QuickVariants } from "./quick-variants.tsx";
import type { SlotStart } from "./shelf-slots.tsx";
import { SignatureEditor } from "./signature-editor.tsx";
import { SupplementVariants } from "./variant-album.tsx";

export type Selection =
  | { mode: "new"; scan?: PendingScan; clue?: string; medium?: Media; format?: RecordFormat }
  | { mode: "copy"; book: Book; scan?: PendingScan }
  | { mode: "edit"; book: Book; receive?: boolean; seriesScan?: PendingScan };

type Props = {
  books: Book[] | undefined;
  selection: Selection;
  session: Session;
  onExpire: () => void;
  onClose: () => void;
  onImages: (book: Book) => void;
  onSlots: (start: SlotStart) => void;
  onCopy: (book: Book) => void;
  onRefresh: () => void;
  onSaved: (book: Book | null, visibility?: Book["visibility"], coverSaved?: boolean) => void;
};

const labels = {
  title: "书名",
  original_title: "原名",
  aliases: "别名",
  creator: "作者",
  identifier_value: "ISBN / 条形码",
  region: "发行地区",
  language: "语言",
  publisher_or_label: "出版社",
  edition_note: "版次说明",
  shelf_location: "存放位置（手填）",
  notes: "私人备注",
  signer_name: "签名人",
};

export function BookEditor({
  books,
  selection,
  session,
  onExpire,
  onClose,
  onImages,
  onSlots,
  onCopy,
  onRefresh,
  onSaved,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [grants, setGrants] = useState(false);
  const [cover, setCover] = useState<File>();
  const [scanCover, setScanCover] = useState<{ file: File; credit: string }>();
  const [photos, setPhotos] = useState(false);
  const [archive, setArchive] = useState(false);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const receiving = selection.mode === "edit" && selection.receive === true;
  const [changed, setChanged] = useState(receiving);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const current = selection.mode === "edit" ? selection.book : undefined;
  const readOnly = current?.visibility === "public";
  const [deleteConflict, setDeleteConflict] = useState<"image_conflict" | "signature_conflict">();
  // A signature archive can itself hold a photo. Resolve that dependency first.
  // A simple signer entered in this form can be deleted with the item.
  const hasArchive = current?.signer_editable === false || deleteConflict === "signature_conflict";
  const hasImages = current?.has_images || deleteConflict === "image_conflict";
  const blocked = current && !readOnly && (hasArchive || hasImages);
  const canPublish = current && canPublishBook(current);
  const scan = selection.mode === "edit" ? undefined : selection.scan;
  const initial: BookInput =
    selection.mode === "copy"
      ? copyBook(selection.book)
      : (current ?? {
          title: "",
          media_type: scan?.medium ?? (selection.mode === "new" ? selection.medium : undefined),
          ...scan?.draft,
        });
  if (scan) {
    initial.identifier_value = scan.value;
    if (scan.defaults) {
      initial.tags = scan.defaults.tags;
      initial.status = scan.defaults.status;
    }
  }
  const [media, setMedia] = useState<Media>(initial.media_type ?? "book");
  const [format, setFormat] = useState<RecordFormat>(
    (selection.mode === "new" ? (scan?.recordFormat ?? selection.format) : undefined) ??
      (initial.metadata?.format === "cd" ? "cd" : "vinyl"),
  );
  const recordFormat = media === "vinyl" ? format : undefined;
  const [kitType, setKitType] = useState<KitType>(initial.metadata?.kit_type ?? "plastic_model");
  const lego = media === "model_kit" && kitType === "lego";
  const publishers = useMemo(() => {
    const names = new Set<string>();
    for (const book of books ?? []) {
      if (book.media_type === media && book.publisher_or_label) names.add(book.publisher_or_label);
    }
    return [...names];
  }, [books, media]);
  const artists = useMemo(() => knownArtists(books, current?.id), [books, current?.id]);
  const [artist, setArtist] = useState(() =>
    initialArtist(
      artists,
      initial.media_type === "vinyl" ? initial : { title: "" },
      selection.mode === "new",
    ),
  );
  const [coverText, setCoverText] = useState({ title: initial.title, creator: initial.creator });
  function updateCoverText(form: HTMLFormElement) {
    if (!scan) return;
    const title = form.elements.namedItem("title");
    const creator = form.elements.namedItem("creator");
    if (title instanceof HTMLInputElement && creator instanceof HTMLInputElement)
      setCoverText({ title: title.value, creator: creator.value });
  }
  const completion = useCompletion(
    media,
    selection.mode === "new" ? scan : undefined,
    artists,
    artist,
    setArtist,
    (form) => {
      setChanged(true);
      updateCoverText(form);
    },
    current?.media_type === "book" ? current : undefined,
  );
  const [collectionStatus, setCollectionStatus] = useState(
    receiving ? "owned" : (initial.status ?? "owned"),
  );
  const series = selection.mode === "edit" ? selection.seriesScan?.draft : undefined;
  const [rows, setRows] = useState(initial.metadata?.variants ?? []);
  const [differentCode, setDifferentCode] = useState(false);
  const [checkedCode, setCheckedCode] = useState(barcode(initial.identifier_value)?.key);
  const [setNumber, setSetNumber] = useState(initial.metadata?.set_number ?? "");
  const copies = useMemo(() => {
    if (!books || media !== "model_kit") return [];
    const number = lego && setNumber.normalize("NFKC").trim().toLowerCase();
    const matches = new Set(checkedCode ? indexBarcodes(books).get(checkedCode) : []);
    if (number) for (const book of books) if (kitNumber(book) === number) matches.add(book);
    return currentFirst(
      [...matches].filter((book) => book.media_type === "model_kit" && book.id !== current?.id),
    );
  }, [books, media, checkedCode, current?.id, lego, setNumber]);
  const isBook = media === "book";
  const savedIsbn =
    current && isBook && barcode(checkedCode)?.kind.startsWith("ISBN") ? checkedCode : undefined;
  const canQuery =
    !!savedIsbn || (!!scan && ((isBook && scan.kind.startsWith("ISBN")) || media === "vinyl"));
  const activeSources = [
    ...new Set(Object.values(completion.applied).flatMap((field) => field.sources)),
  ];
  const caption = {
    ...labels,
    ...(!isBook && {
      title: media === "gacha" ? "系列名称" : "名称",
      creator: media === "vinyl" ? "艺人" : media === "game" ? "开发商" : "创作者",
      publisher_or_label: media === "vinyl" ? "厂牌" : "发行方",
      identifier_value: media === "model_kit" && !lego ? "JAN 码" : "条形码 / 编号",
      edition_note: "版本说明",
    }),
  };
  const title =
    selection.mode === "new"
      ? "添加收藏"
      : selection.mode === "copy"
        ? "复制添加"
        : readOnly
          ? "公开藏品"
          : "编辑藏品";

  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => modal?.close();
  }, []);

  function canLeave() {
    return !busy && (!changed || window.confirm("放弃未保存的修改？"));
  }

  function field(name: keyof typeof labels, placeholder?: string) {
    return (
      <div>
        <label>
          {caption[name]}
          {name === "title" && " *"}
          <input
            name={name}
            required={name === "title"}
            list={name === "publisher_or_label" ? "known-publishers" : undefined}
            maxLength={bookTextLimits[name]}
            defaultValue={
              name === "creator" && initial.media_type === "vinyl" ? "" : (initial[name] ?? "")
            }
            placeholder={placeholder}
            {...(name === "identifier_value" && {
              onBlur: (event) => setCheckedCode(barcode(event.currentTarget.value)?.key),
              onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
                if (savedIsbn && completion.result)
                  completion.reset(event.currentTarget.form, true);
                setCheckedCode(undefined);
                if (scan) {
                  const different = barcode(event.currentTarget.value)?.key !== scan.key;
                  if ((isBook || media === "vinyl") && different && !differentCode)
                    completion.reset(event.currentTarget.form, true);
                  if (different) setScanCover(undefined);
                  setDifferentCode(different);
                }
              },
              "aria-describedby": copies.length ? "kit-matches" : undefined,
            })}
          />
        </label>
        {completion.badge(name)}
      </div>
    );
  }

  async function write(
    input?:
      | BookInput
      | Pick<BookInput, "status" | "lifecycle">
      | ReturnType<typeof visibilityPatch>,
  ) {
    const visibility = input && "visibility" in input ? input.visibility : undefined;
    const statusOnly = input && "status" in input && !("title" in input);
    if (busy || stale || (readOnly && visibility !== "private" && !statusOnly)) return;
    if (
      current &&
      input &&
      "status" in input &&
      input.status &&
      isFormer(input.status) &&
      !isFormer(current.status) &&
      !window.confirm(
        `将《${current.title}》移至「曾拥有」？将撤回全部公开内容并解绑格位，照片和档案仍会保留。`,
      )
    )
      return;
    if (visibility === "public" && (!preview || changed)) return;
    if (
      !input &&
      (!current ||
        blocked ||
        !window.confirm(
          `删除《${current.title}》#${current.id.slice(-6)} 及其关联记录？此操作无法撤销。`,
        ))
    )
      return;
    setError("");
    setBusy(true);
    try {
      if (scan && input && "title" in input) {
        if (barcode(input.identifier_value)?.key !== scan.key) {
          setError("条码与扫描结果不一致，请核对或返回重新扫码。");
          return;
        }
        try {
          const latest = await requestBooks(session);
          if (latest.status === 401 || latest.status === 403) return onExpire();
          if (!latest.ok) throw new Error();
          const copies = indexBarcodes(indexBooks((await latest.json()).items)).get(scan.key);
          if (session.signal.aborted) return;
          const history = copies?.filter((book) => isFormer(book.status)).length ?? 0;
          const warning = history
            ? `同码记录 ${copies?.length} 件，其中曾拥有 ${history} 件，确认再收一件`
            : copies?.length
              ? `已经收过 ${copies.length} 件同码藏品，确认再收一件`
              : "确认添加";
          if (
            !window.confirm(
              `${warning}《${input.title}》？\n${mediaNames[media]} · ${scan.value} · 私密`,
            )
          )
            return;
        } catch {
          setError("暂时无法核对最新收藏，尚未保存，请稍后重试。");
          return;
        }
      }
      const response = await requestBooks(session, {
        method: !input ? "DELETE" : current ? "PATCH" : "POST",
        id: current?.id,
        scanId: scan?.scanId,
        scanSlot:
          input && "title" in input && input.status === "owned" ? scan?.defaults?.slot : undefined,
        body: current ? { ...input, revision: current.revision } : (input ?? {}),
      });
      if (session.signal.aborted) return;
      if (response.status === 401 || response.status === 403) return onExpire();
      if (response.status === 404 || response.status === 409) {
        const { error } = await response.json();
        if (scan && error === "slot_missing") {
          setError("默认格位已删除，请回到扫码页重新选择。");
          return;
        }
        if (scan && error === "scan_replayed") {
          setStale(true);
          setError("上次扫码已添加，未重复保存。请刷新收藏，核对已有藏品。");
          return;
        }
        if (error === "metadata_conflict") {
          setError("旧档案含其他格式的资料，已保留原值。请核对别名或媒介字段。");
          return;
        }
        if (
          visibility === "public" &&
          (error === "signature_conflict" || error === "image_conflict")
        ) {
          setStale(true);
          setError("封面或签名档案已变更，请刷新收藏并重新预览。");
          return;
        }
        if (!input && (error === "signature_conflict" || error === "image_conflict")) {
          setDeleteConflict(error);
          return;
        }
        setStale(true);
        setError("该藏品已被更新或删除。请先核对最新记录。");
        return;
      }
      if (response.status === 413) return setError("填写的内容过长，请缩短款名或备注后重试。");
      if (response.status === 400) {
        setError(
          visibility ? "未能更改公开状态，请核对记录。" : "请核对名称、年份及其他录入内容。",
        );
        return;
      }
      if (!response.ok) throw new Error();
      if (!input && response.status === 204) return onSaved(null);
      const { item } = await response.json();
      if (!item?.id || (visibility && (item.id !== current?.id || item.visibility !== visibility)))
        throw new Error();
      const chosen = scan ? scanCover?.file : cover;
      if (selection.mode === "new" && chosen) {
        // The item is already committed. A failed or uncertain image upload
        // must never put the editor back into a state that creates it again.
        let saved = false;
        try {
          if (item.visibility !== "private") throw new Error();
          const upload = await imageForm(chosen, "cover", item.revision, scanCover?.credit ?? "");
          session.signal.throwIfAborted();
          const response = await requestImages(session, item.id, session.signal, onExpire, upload);
          saved = checkImages(await response.json(), item.revision + 1).images.some(
            (image) => image.image_type === "cover",
          );
        } catch {
          saved = false;
        }
        if (!session.signal.aborted) onSaved(item, undefined, saved);
        return;
      }
      onSaved(item, visibility);
    } catch {
      setStale(true);
      setError("未能确认写入结果，请刷新收藏核对后再操作。");
    } finally {
      setBusy(false);
    }
  }

  function content() {
    if (grants && current && readOnly)
      return (
        <GrantEditor
          book={current}
          session={session}
          busy={busy}
          setBusy={setBusy}
          setChanged={setChanged}
          onExpire={onExpire}
          onBack={() => {
            if (!canLeave()) return;
            setChanged(false);
            setGrants(false);
          }}
          onRefresh={onRefresh}
          onSaved={onSaved}
        />
      );
    if (photos && current)
      return (
        <ImageManager
          book={current}
          books={books}
          session={session}
          item={current.id}
          title={current.title}
          revision={current.revision}
          busy={busy}
          setBusy={setBusy}
          onExpire={onExpire}
          onBack={() => setPhotos(false)}
          onReviewGrants={
            readOnly
              ? () => {
                  setPhotos(false);
                  setGrants(true);
                }
              : undefined
          }
          stale={stale}
          setStale={setStale}
          onRefresh={onRefresh}
          onChange={({ revision, images }) => {
            if (deleteConflict === "image_conflict") setDeleteConflict(undefined);
            onImages({ ...current, revision, has_images: images.length > 0 });
          }}
        />
      );
    if (archive && current && !readOnly)
      return (
        <SignatureEditor
          book={current}
          session={session}
          busy={busy}
          changed={changed}
          setBusy={setBusy}
          setChanged={setChanged}
          onBack={() => setArchive(false)}
          onExpire={onExpire}
          onSaved={() => onSaved(current)}
          onRefresh={onRefresh}
        />
      );
    if (preview && current) {
      return (
        <PublishPreview
          session={session}
          onExpire={onExpire}
          book={current}
          busy={busy}
          stale={stale}
          error={error}
          onBack={() => setPreview(false)}
          onRefresh={onRefresh}
          onConfirm={(includeSigner, coverId) =>
            void write(visibilityPatch(current, includeSigner, coverId))
          }
        />
      );
    }
    if (
      selection.mode === "edit" &&
      selection.seriesScan &&
      current?.media_type === "gacha" &&
      current.status === "owned" &&
      !readOnly
    )
      return (
        <QuickVariants
          book={current}
          reference={series?.media_type === "gacha" ? series.metadata : undefined}
          busy={busy}
          stale={stale}
          error={error}
          onSave={(metadata) => void write({ title: current.title, metadata })}
          onChange={() => setChanged(true)}
          onRefresh={() => {
            if (canLeave()) onRefresh();
          }}
          onClose={() => {
            if (canLeave()) onClose();
          }}
        />
      );
    return (
      <form
        autoComplete="off"
        onChange={(event) => {
          setChanged(true);
          if (event.target instanceof HTMLInputElement) {
            completion.edited(event.target.name);
            if (event.target.name === "title" || event.target.name === "creator")
              updateCoverText(event.currentTarget);
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          const value = (name: string) => String(fields.get(name) ?? "").trim();
          const status = bookStatuses.find((key) => key === value("status"));
          if (!status) return setError("请选择收藏状态。");
          const lifecycle = readLifecycle(status, fields);
          if (readOnly) {
            if (changed) void write({ status, lifecycle });
            return;
          }
          let purchase: ReturnType<typeof purchaseInput>;
          try {
            purchase = purchaseInput(fields);
          } catch (error) {
            const panel = event.currentTarget.querySelector<HTMLDetailsElement>(".purchase-fields");
            if (panel) {
              panel.open = true;
              panel.scrollIntoView({ block: "nearest" });
            }
            return setError(error instanceof Error ? error.message : "请核对购买记录。");
          }
          const input: BookInput & { purchase?: ReturnType<typeof purchaseInput> } = {
            ...(purchase && { purchase }),
            title: value("title"),
            status,
            ...(status === "lent" || isFormer(status) ? { lifecycle } : {}),
            release_year: Number(value("release_year")) || null,
          };
          if (!input.title) return setError("请填写名称。");
          for (const key of Object.keys(labels) as (keyof typeof labels)[]) {
            if (key !== "title" && fields.has(key)) input[key] = value(key) || null;
          }
          if (current && input.aliases === (current.aliases ?? null)) delete input.aliases;
          if (!current) input.media_type = media;
          const metadata = readMetadata(media, fields, rows);
          if (current && media === "vinyl" && !current.metadata?.format && format === "vinyl")
            delete metadata.format;
          if (current && media === "model_kit" && !current.metadata?.kit_type && !lego)
            delete metadata.kit_type;
          if (lego && metadata.set_number && !validSetNumber(metadata.set_number))
            return setError("套装编号请使用英文字母、数字或 - . / _，以字母或数字开头。");
          if (media === "vinyl") {
            const id = artistIdInput(artist.id);
            if (id && !validArtistId(id))
              return setError(
                "请在「署名与艺人别名」核对艺人 ID，格式为 discogs:数字、musicbrainz:UUID 或 wikidata:Q数字。",
              );
            if (id || initial.metadata?.artist_id) metadata.artist_id = id;
            if (artist.credit.trim() || initial.metadata?.artist_credit)
              metadata.artist_credit = artist.credit.trim();
            if (artist.aliases.trim() || initial.metadata?.artist_aliases)
              metadata.artist_aliases = artist.aliases.trim();
          }
          if (Object.keys(metadata).length) input.metadata = metadata;
          if (value("tags") !== (current?.tags ?? []).join("，"))
            input.tags = parseTags(value("tags"));
          if (
            media === "model_kit" &&
            (status === "preorder" || status === "wishlist") &&
            (initial.metadata?.build_status ||
              initial.metadata?.techniques?.length ||
              value("build_status") ||
              fields.has("techniques")) &&
            !window.confirm("保存后将清除这盒模型的拼装进度与制作工艺，是否继续？")
          )
            return;
          void write(input);
        }}
      >
        <div className="editor-nav">
          <h2 id="editor-heading">{title}</h2>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (canLeave()) onClose();
            }}
          >
            关闭
          </button>
        </div>
        <div className="editor-content">
          <div className="editor-visibility">
            <p>
              {current && `#${current.id.slice(-6)}　`}
              {readOnly
                ? "已公开，可补图或更新收藏状态。编辑其他资料需先转为私密。"
                : "私密收藏，仅自己可见。"}
            </p>
            {readOnly && (
              <button
                type="button"
                className="primary"
                disabled={changed || busy || stale}
                onClick={() => setGrants(true)}
              >
                管理公开内容
              </button>
            )}
            {canPublish && (
              <button
                className="primary"
                type="button"
                disabled={changed || busy || stale}
                onClick={() => {
                  setError("");
                  setPreview(true);
                }}
              >
                转为公开
              </button>
            )}
            {current && (
              <button
                type="button"
                disabled={changed || busy || stale}
                onClick={() => setPhotos(true)}
              >
                管理图片
              </button>
            )}
            {current && !readOnly && (
              <button
                className="secondary"
                type="button"
                disabled={busy || stale || changed}
                onClick={() => setArchive(true)}
              >
                签名档案
              </button>
            )}
          </div>
          {current && !readOnly && changed && !isFormer(collectionStatus) && (
            <p>请先保存修改，再管理格位、图片、签名档案或转为公开。</p>
          )}
          {readOnly && (
            <fieldset disabled={busy || stale}>
              <StatusSelect
                status={collectionStatus}
                current={current}
                setStatus={setCollectionStatus}
              />
              <LifecycleFields key={collectionStatus} status={collectionStatus} current={current} />
            </fieldset>
          )}
          {current && !isFormer(current.status) && !isFormer(collectionStatus) && (
            <div className="slot-link">
              <strong>
                {current.shelf_slot_id
                  ? `格位 · ${current.shelf_slot_code}　${current.shelf_slot_name}`
                  : "尚未分配格位"}
              </strong>
              <div className="slot-actions">
                {current.shelf_slot_id && (
                  <button
                    type="button"
                    disabled={changed || busy || stale}
                    onClick={() =>
                      onSlots({ page: "detail", id: current.shelf_slot_id, book: current })
                    }
                  >
                    查看所在格位
                  </button>
                )}
                <button
                  type="button"
                  disabled={changed || busy || stale}
                  onClick={() => onSlots({ page: "move", book: current })}
                >
                  {current.shelf_slot_id ? "移动格位" : "分配格位"}
                </button>
                {current.shelf_slot_id && (
                  <button
                    type="button"
                    disabled={changed || busy || stale}
                    onClick={() => onSlots({ page: "unbind", book: current })}
                  >
                    解绑格位
                  </button>
                )}
              </div>
            </div>
          )}
          {readOnly && !changed && <p>转为私密后，访客将无法再次查看该藏品。</p>}
          {selection.mode === "new" && !scan && session.gemini && (
            <ClueLookup
              session={session}
              onExpire={onExpire}
              start={selection.clue}
              disabled={busy || stale}
              cover={cover}
              setCover={setCover}
            />
          )}
          {scan && (
            <p>
              扫码 · {scan.value}
              {selection.mode === "new" && scan.source && !scan.lookup
                ? ` · ${scan.source}`
                : scan.chosen && activeSources.length
                  ? ` · ${activeSources.join("、")}`
                  : ""}
              ，请核对媒介和版本后保存。
            </p>
          )}
          {scan && <fieldset disabled={busy || readOnly}>{field("title")}</fieldset>}
          {differentCode && <p role="status">条码已更改，请恢复原条码或重新扫码。</p>}
          {!differentCode &&
            !readOnly &&
            (canQuery || (scan && completion.result) || (media === "vinyl" && session.discogs)) && (
              <Lookup
                recordFormat={recordFormat}
                key={media + (recordFormat ?? "") + (scan?.key ?? savedIsbn ?? "")}
                canQuery={canQuery}
                isbn={scan?.key ?? savedIsbn ?? ""}
                session={session}
                onExpire={onExpire}
                completion={completion}
                disabled={busy || stale}
              />
            )}
          {scan && selection.mode === "new" && !differentCode && (media === "vinyl" || isBook) && (
            <fieldset disabled={busy || stale}>
              {scanCover ? (
                <p>
                  保存收藏时同时保存私密封面 · <Credit caption={scanCover.credit} />
                  <button type="button" onClick={() => setScanCover(undefined)}>
                    取消选用
                  </button>
                </p>
              ) : (
                <CoverLookup
                  key={media + (recordFormat ?? "") + scan.key}
                  book={{
                    media_type: media,
                    title: coverText.title,
                    creator: media === "vinyl" ? artist.name : coverText.creator,
                    identifier_value: scan.value,
                    metadata: recordFormat ? { format: recordFormat } : undefined,
                  }}
                  books={books}
                  session={session}
                  onExpire={onExpire}
                  defer
                  onSave={(file, credit) => setScanCover({ file, credit })}
                />
              )}
            </fieldset>
          )}
          {receiving && <p>已选“已拥有”，请核对版本后保存。</p>}
          {selection.mode === "copy" && (
            <p>
              {media === "model_kit"
                ? lego
                  ? "已沿用套装资料，新盒的拼装进度请另填。"
                  : "已沿用模型规格和 JAN 码，新盒的进度与工艺请另填。"
                : "沿用版本信息，签名、位置和款式数量请另填。"}
            </p>
          )}
          {media === "model_kit" && selection.mode === "new" && (
            <p>每盒单独添加。同款多盒可在保存后使用“复制添加”。</p>
          )}
          <fieldset disabled={busy || readOnly}>
            <label>
              媒介
              <select
                value={media}
                disabled={selection.mode !== "new"}
                onChange={(e) => {
                  completion.reset(e.currentTarget.form);
                  setScanCover(undefined);
                  setMedia(e.target.value as Media);
                }}
              >
                {Object.entries(mediaNames).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {recordFormat && (
              <label>
                唱片介质
                <select
                  name="record_format"
                  value={recordFormat}
                  onChange={(event) => {
                    completion.reset(event.currentTarget.form);
                    // A pressing ID cannot be shared between a CD and an LP.
                    const release = event.currentTarget.form?.elements.namedItem("discogs_id");
                    if (release instanceof HTMLInputElement) release.value = "";
                    setScanCover(undefined);
                    setFormat(event.currentTarget.value as RecordFormat);
                  }}
                >
                  {Object.entries(recordFormats).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {media === "model_kit" && (
              <label>
                模型类型
                <select
                  name="kit_type"
                  value={kitType}
                  onChange={(event) => {
                    setKitType(event.currentTarget.value as KitType);
                    setSetNumber(initial.metadata?.set_number ?? "");
                  }}
                >
                  {Object.entries(kitTypes).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {!scan && field("title")}
            <div className={readOnly ? undefined : "book-pair"}>
              {media === "vinyl" ? (
                <div key="vinyl">
                  <label>
                    艺人
                    <input
                      name="creator"
                      maxLength={bookTextLimits.creator}
                      value={artist.name}
                      onChange={(event) => setArtist({ ...artist, name: event.target.value })}
                    />
                  </label>
                  {completion.badge("creator")}
                </div>
              ) : (
                field("creator")
              )}
              {!readOnly && (
                <StatusSelect
                  status={collectionStatus}
                  current={current}
                  setStatus={setCollectionStatus}
                />
              )}
            </div>
            {!readOnly && (
              <LifecycleFields key={collectionStatus} status={collectionStatus} current={current} />
            )}
            {media === "vinyl" && (
              <ArtistFields
                artist={artist}
                artists={artists}
                readOnly={readOnly}
                update={(next) => {
                  completion.edited("creator");
                  setArtist(next);
                  setChanged(true);
                }}
              />
            )}
            {media === "gacha" &&
              !readOnly &&
              series?.media_type === "gacha" &&
              series.metadata?.variants && (
                <SupplementVariants
                  rows={rows}
                  reference={series.metadata.variants}
                  update={(next) => {
                    setRows(next);
                    setChanged(true);
                  }}
                />
              )}
            <MediaFields
              kitType={kitType}
              recordFormat={recordFormat}
              checkNumber={setSetNumber}
              books={books}
              media={media}
              initial={
                media === "vinyl" &&
                ((selection.mode === "new" && scan?.lookup && !completion.applied.discogs_id) ||
                  format !== (initial.metadata?.format === "cd" ? "cd" : "vinyl"))
                  ? { ...initial.metadata, discogs_id: undefined }
                  : initial.metadata
              }
              releaseBadge={completion.badge("discogs_id")}
              owned={collectionStatus !== "preorder" && collectionStatus !== "wishlist"}
              rows={rows}
              update={(next) => {
                setRows(next);
                setChanged(true);
              }}
            />
            <div>
              {field("identifier_value")}
              <div role="status" id="kit-matches">
                {copies.length > 0 && (
                  <div className="kit-matches">
                    <strong>
                      {copies.some((b) => isFormer(b.status))
                        ? "含曾拥有记录，共"
                        : current
                          ? "另有"
                          : "已有"}{" "}
                      {copies.length} 盒{lego ? "同条码或套装编号的积木" : "同码模型"}
                    </strong>
                    {current ? "，请核对盒号。" : "，可继续添加另一盒。"}
                    <ul>
                      {copies.map((book) => (
                        <li key={book.id} data-former={isFormer(book.status)}>
                          {book.title} · {copyStatus(book)} #{book.id.slice(-6)}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </div>
            <label>
              标签
              <input
                name="tags"
                defaultValue={initial.tags?.join("，")}
                placeholder="多个标签用逗号或顿号分隔"
              />
            </label>
            {field("aliases", "多个别名用逗号分隔，仅自己可见")}
            <div className="book-pair">
              {field("publisher_or_label")}
              <datalist id="known-publishers">
                {publishers.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
              <div>
                {field("edition_note", isBook ? "如 第 27 次重印" : undefined)}
                {isBook && !readOnly && (
                  <div className="edition-hints">
                    {["初版一刷", "重印", "精装", "带腰封"].map((hint) => (
                      <button
                        type="button"
                        key={hint}
                        onClick={(e) => {
                          const input = e.currentTarget.form?.elements.namedItem("edition_note");
                          if (!(input instanceof HTMLInputElement)) return;
                          const existing = input.value.trim();
                          const next = existing ? `${existing} · ${hint}` : hint;
                          if (!existing.includes(hint) && next.length <= input.maxLength) {
                            input.value = next;
                            completion.edited("edition_note");
                            setChanged(true);
                          }
                          input.focus();
                        }}
                      >
                        {hint}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {field("region", "如 日本")}
              <div>
                <label>
                  {isBook ? "出版年" : "发行年份"}
                  <input
                    type="number"
                    name="release_year"
                    min="1"
                    max="9999"
                    inputMode="numeric"
                    defaultValue={initial.release_year ?? ""}
                  />
                </label>
                {completion.badge("release_year")}
              </div>
              {field("original_title")}
              {field("language")}
            </div>
            <div className="book-pair">
              {current?.signer_editable === false ? (
                <p>
                  {readOnly ? "签名档案只读" : "请在签名档案中编辑"}　
                  {current.signer_names.join("、")}
                </p>
              ) : (
                field("signer_name")
              )}
              {field("shelf_location", "如 书房 A-1")}
            </div>
            <label>
              私人备注
              <textarea
                name="notes"
                rows={3}
                maxLength={bookTextLimits.notes}
                defaultValue={initial.notes ?? ""}
              />
            </label>
          </fieldset>
          <PurchaseFields
            book={current}
            session={session}
            onExpire={onExpire}
            disabled={busy || stale}
          />
        </div>
        <div className="editor-bottom">
          {error && <p role="alert">{error}</p>}
          {blocked && (
            <div className="delete-hint">
              <span id="delete-reason" role="status">
                删除前请先移除
                {hasArchive ? (hasImages ? "签名档案和图片" : "签名档案") : "关联图片"}
              </span>
              <button
                type="button"
                disabled={changed || busy || stale}
                onClick={() => (hasArchive ? setArchive(true) : setPhotos(true))}
              >
                {hasArchive ? "查看签名档案" : "前往管理图片"}
              </button>
            </div>
          )}
          <div className="book-actions">
            {current && !readOnly && (
              <button
                type="button"
                className="danger"
                disabled={busy || stale || blocked}
                aria-describedby={blocked ? "delete-reason" : undefined}
                onClick={() => void write()}
              >
                删除
              </button>
            )}
            {current && (
              <button
                type="button"
                disabled={busy || stale}
                onClick={() => {
                  if (canLeave()) onCopy(current);
                }}
              >
                {isFormer(current.status) ? "再收一件" : "复制添加"}
              </button>
            )}
            {stale ? (
              <button
                type="button"
                className="primary"
                onClick={() => {
                  if (canLeave()) onRefresh();
                }}
              >
                刷新收藏
              </button>
            ) : readOnly && current && !changed ? (
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => void write(visibilityPatch(current))}
              >
                {busy ? "提交中…" : "转为私密"}
              </button>
            ) : (
              <button type="submit" disabled={busy} className="primary">
                {busy ? "提交中…" : readOnly ? "保存状态" : current ? "保存修改" : "保存收藏"}
              </button>
            )}
          </div>
        </div>
      </form>
    );
  }

  return (
    <dialog
      ref={dialog}
      className="book-editor"
      aria-labelledby="editor-heading"
      onCancel={(event) => {
        event.preventDefault();
        if (photos && !busy) {
          if (stale) onRefresh();
          else setPhotos(false);
        } else if (canLeave()) onClose();
      }}
    >
      {content()}
    </dialog>
  );
}
