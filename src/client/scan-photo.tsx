import { useEffect, useRef, useState } from "react";

type Props = {
  signal: AbortSignal;
  onRead: (value: string) => void;
  onMessage: (message: string) => void;
};

export function ScanPhoto({ signal, onRead, onMessage }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => pending.current?.abort(), []);

  async function scan(file: File) {
    if (signal.aborted || pending.current) return;
    if (file.size > 16 * 1024 * 1024) {
      onMessage("照片超过 16 MB，请裁剪到条码附近再试。");
      return;
    }
    const controller = new AbortController();
    const active = AbortSignal.any([signal, controller.signal]);
    pending.current = controller;
    setBusy(true);
    onMessage("正在本机识别条码，照片不会上传。");
    try {
      const { decodePhoto } = await import("./decode.ts");
      const code = await decodePhoto(file, active);
      if (active.aborted) return;
      if (code) onRead(code);
      else onMessage("未读到商品条码，请选一张条码清晰、两侧留白的照片。");
    } catch {
      if (!active.aborted) onMessage("无法读取照片，请换用 JPEG 或 PNG，或手输条码。");
    } finally {
      pending.current = undefined;
      if (!active.aborted) setBusy(false);
    }
  }

  return (
    <>
      <input
        hidden
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void scan(file);
        }}
      />
      <button type="button" disabled={busy} onClick={() => input.current?.click()}>
        <svg
          aria-hidden="true"
          width="20"
          height="20"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth="1.7"
          fill="none"
          strokeLinejoin="round"
        >
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <circle cx="9" cy="9" r="2" />
          <path d="m3 18 5-5 3 3 5-6 5 5" />
        </svg>
        {busy ? "识别中…" : "从相册识码"}
      </button>
    </>
  );
}
