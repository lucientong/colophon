import { useEffect, useRef } from "react";

export function Camera({
  onRead,
  stop,
  signal,
}: {
  onRead: (value: string) => void;
  stop: (message: string) => void;
  signal: AbortSignal;
}) {
  const preview = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = preview.current;
    if (!video || signal.aborted) return;
    let cancelled = false;
    let timer: number | undefined;
    let stream: MediaStream | undefined;
    function release() {
      cancelled = true;
      window.clearTimeout(timer);
      for (const track of stream?.getTracks() ?? []) track.stop();
      if (video) video.srcObject = null;
    }
    function failed() {
      if (cancelled) return;
      release();
      stop("无法使用相机，请检查权限或改用扫码枪、手输。");
    }
    async function start(video: HTMLVideoElement) {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        stop("请通过 HTTPS 在支持相机的浏览器打开，或改用扫码枪、手输。");
        return;
      }
      const { decoder } = await import("./decode.ts");
      if (cancelled) return;
      const decode = decoder();
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } },
      });
      if (cancelled) return release();
      for (const track of stream.getTracks())
        track.addEventListener("ended", failed, { once: true });
      video.srcObject = stream;
      await video.play();
      let previous: string | undefined;
      function scan() {
        if (cancelled) return;
        try {
          const value = decode(video);
          if (value && value !== previous) onRead(value);
          previous = value;
          timer = window.setTimeout(scan, 220);
        } catch {
          failed();
        }
      }
      scan();
    }
    signal.addEventListener("abort", release);
    void start(video).catch(failed);
    return () => {
      signal.removeEventListener("abort", release);
      release();
    };
  }, [signal, stop, onRead]);

  return <video className="scan-preview" ref={preview} muted playsInline aria-label="相机预览" />;
}
