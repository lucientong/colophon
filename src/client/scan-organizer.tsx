import { useEffect, useRef, useState } from "react";
import { validTags } from "../shared/media.ts";
import type { BatchDefaults } from "../shared/scan-batches.ts";
import type { Shelf } from "../shared/shelves.ts";
import { parseTags, type Session, statusNames } from "./books.ts";
import type { useScanSync } from "./scan-sync.ts";
import "./scan-organizer.css";

type Props = {
  open: boolean;
  sync: ReturnType<typeof useScanSync>;
  session: Session;
  onExpire: () => void;
  recover: () => void;
  disabled: boolean;
};

function Defaults({
  sync,
  session,
  onExpire,
}: {
  sync: Props["sync"];
  session: Session;
  onExpire: () => void;
}) {
  const [shelves, setShelves] = useState<Shelf[]>();
  const [failure, setFailure] = useState(false);
  const [tags, setTags] = useState(sync.defaults.tags.join("，"));
  const [message, setMessage] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/admin/shelves", {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([controller.signal, session.signal, AbortSignal.timeout(10000)]),
    })
      .then(async (res) => {
        if (res.status === 401 || res.status === 403) return onExpire();
        if (!res.ok) throw new Error();
        const { shelves } = await res.json();
        if (!controller.signal.aborted) setShelves(shelves);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailure(true);
      });
    return () => controller.abort();
  }, [session, onExpire]);
  const { status, slot } = sync.defaults;
  return (
    <>
      <p>仅用于本轮新添加的收藏，已有记录不变。</p>
      <div className="organize-fields">
        <label>
          默认状态
          <select
            value={status}
            onChange={(event) =>
              sync.setDefaults({
                ...sync.defaults,
                status: event.target.value as BatchDefaults["status"],
                slot: undefined,
              })
            }
          >
            {(["owned", "preorder", "wishlist"] as const).map((key) => (
              <option key={key} value={key}>
                {statusNames[key]}
              </option>
            ))}
          </select>
        </label>
        <label>
          默认格位
          <select
            value={slot ?? ""}
            disabled={status !== "owned"}
            onChange={(event) =>
              sync.setDefaults({ ...sync.defaults, slot: event.target.value || undefined })
            }
          >
            <option value="">{status === "owned" ? "不分配" : "仅已拥有可分配"}</option>
            {slot && !shelves?.some((row) => row.id === slot) && (
              <option value={slot} disabled>
                {shelves ? "格位已删除" : "待核对"}
              </option>
            )}
            {shelves?.map((row) => (
              <option key={row.id} value={row.id}>
                {row.code} · {row.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {failure && <p>格位加载失败，请收起后重试。</p>}
      <label>
        默认标签
        <input
          placeholder="多个标签用逗号分隔"
          value={tags}
          onChange={(event) => {
            const value = event.target.value;
            setTags(value);
            const labels = parseTags(value);
            if (!validTags(labels)) return setMessage("标签未更新。最多 50 个，每个不超过 64 字。");
            setMessage("");
            sync.setDefaults({ ...sync.defaults, tags: labels });
          }}
        />
      </label>
      {message && <p role="alert">{message}</p>}
    </>
  );
}

export function ScanOrganizer({ open, sync, session, onExpire, recover, disabled }: Props) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (open) panel.current?.scrollIntoView({ block: "center" });
  }, [open]);
  const { tags, slot, status } = sync.defaults;
  const summary = [
    status !== "owned" && statusNames[status],
    slot && "已选格位",
    tags.length > 0 && tags.map((t) => `#${t}`).join(" "),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      {open && (
        <section className="scan-organizer" ref={panel}>
          <h3>待整理批次与默认设置</h3>
          <p>
            可跨设备恢复一个私密批次，最多 100 件。仅暂存队列，照片、智能参考和编辑页改动不会保存。
          </p>
          <div className="organize-buttons">
            {!sync.enabled && (
              <button
                type="button"
                disabled={disabled || sync.loading}
                onClick={() => void sync.connect(false)}
              >
                开启自动暂存
              </button>
            )}
            {(!sync.enabled || sync.conflict) && (
              <button
                type="button"
                disabled={disabled || sync.loading || sync.writing}
                onClick={recover}
              >
                恢复待整理
              </button>
            )}
            {sync.enabled && !sync.conflict && (
              <button
                type="button"
                disabled={disabled || sync.loading || sync.writing}
                onClick={() => void sync.clear()}
              >
                清空暂存并停用
              </button>
            )}
          </div>
          {sync.notice && <p>{sync.notice}</p>}
          <Defaults sync={sync} session={session} onExpire={onExpire} />
        </section>
      )}
      {summary && <p className="scan-defaults">本轮 · {summary}</p>}
      {sync.error ? (
        <p role="alert">
          {sync.error}{" "}
          {sync.conflict ? (
            <button type="button" onClick={recover} disabled={disabled}>
              恢复云端批次
            </button>
          ) : (
            <button type="button" onClick={sync.retry}>
              重试暂存
            </button>
          )}
        </p>
      ) : (
        <p className="scan-warning">
          {sync.loading
            ? "正在核对待整理批次…"
            : sync.enabled
              ? sync.writing || sync.dirty
                ? "正在暂存，请暂留此页…"
                : "已同步 · 可在其他设备恢复待整理批次。"
              : "切换应用可保留清单 5 分钟，刷新会清空。"}
        </p>
      )}
    </>
  );
}
