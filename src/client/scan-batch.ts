import { indexBarcodes, type PendingScan } from "./barcodes.ts";
import { indexBooks, requestBooks, type Session } from "./books.ts";
import { batchReady } from "./scan-review.ts";

// Recheck the live index before creating anything. Each confirmed entry keeps
// its original idempotency key, even after an interrupted response.
export async function saveScans(
  session: Session,
  entries: PendingScan[],
  onExpire: () => void,
  report: (id: string, warning?: string) => void,
) {
  const expired = (r: Response) => {
    if (r.status !== 401 && r.status !== 403) return false;
    onExpire();
    return true;
  };
  const latest = await requestBooks(session);
  if (expired(latest)) return;
  if (!latest.ok) throw new Error();
  const existing = indexBarcodes(indexBooks((await latest.json()).items));
  const seen = new Set(existing.keys());
  for (const entry of entries) {
    if (session.signal.aborted) return;
    if (!entry.draft || !batchReady(entry) || seen.has(entry.key)) {
      report(entry.scanId, "同码或资料已变化，请单独核对。");
      continue;
    }
    seen.add(entry.key);
    try {
      const response = await requestBooks(session, {
        method: "POST",
        scanId: entry.scanId,
        scanSlot: entry.defaults?.slot,
        onlyNew: true,
        body: {
          ...entry.draft,
          identifier_value: entry.value,
          status: entry.defaults?.status ?? "owned",
          tags: entry.defaults?.tags,
        },
      });
      if (expired(response)) return;
      if (response.status === 409) {
        const error = await response.json().catch(() => null);
        report(
          entry.scanId,
          error?.error === "slot_missing"
            ? "默认格位已删除，请重新选择。"
            : "发现同码或已提交，请核对收藏。",
        );
        continue;
      }
      if (!response.ok) throw new Error();
      const { item } = await response.json();
      if (!item?.id || item.visibility !== "private") throw new Error();
      report(entry.scanId);
    } catch {
      report(entry.scanId, "写入结果待核对，已暂停本批保存。");
      break;
    }
  }
}
