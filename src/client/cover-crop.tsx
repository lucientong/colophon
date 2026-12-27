import { useEffect, useRef, useState } from "react";
import { type Corners, frame, projection, rectify } from "./cover-transform.ts";
import "./cover-crop.css";

async function decode(file: File) {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(file.type) || file.size > 24 * 1024 * 1024)
    throw Error();
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  try {
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx || Math.min(canvas.width, canvas.height) < 48) throw Error();
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

type Props = {
  file: File;
  defer?: boolean;
  onSave: (file: File, credit: string) => void;
  onCancel: () => void;
};

const labels = ["左上", "右上", "右下", "左下"];
function clamp(n: number) {
  return Math.max(0, Math.min(1, n));
}

export function CoverCrop({ file, defer, onSave, onCancel }: Props) {
  const [source, setSource] = useState<ImageData>();
  const [corners, setCorners] = useState<Corners>(frame);
  const [preview, setPreview] = useState<ImageData>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const image = preview ?? source;
  useEffect(() => {
    let active = true;
    decode(file)
      .then((data) => {
        if (active) setSource(data);
      })
      .catch(() => {
        if (active) setError("无法读取照片，请选用 24 MB 以内的 JPEG、PNG 或 WebP 图片。");
      });
    return () => {
      active = false;
    };
  }, [file]);
  useEffect(() => {
    if (image) canvas.current?.getContext("2d")?.putImageData(image, 0, 0);
  }, [image]);
  function move(i: number, x: number, y: number) {
    const next: Corners = [...corners];
    next[i] = { x: clamp(x), y: clamp(y) };
    setCorners(next);
  }
  function save() {
    const el = canvas.current;
    if (!el || !preview || saving) return;
    setSaving(true);
    el.toBlob((blob) => {
      if (canvas.current !== el) return;
      setSaving(false);
      if (!blob) return setError("处理失败，请重新选图。");
      onSave(new File([blob], "cover.png", { type: "image/png" }), "封面来源 · 本地选图");
    }, "image/png");
  }
  const valid = source && projection(corners, source.width, source.height);
  return (
    <div className="cover-crop">
      {image && source ? (
        <>
          <p>
            {preview
              ? "核对校正结果。仅保存有权使用的图片，默认私密。"
              : "拖动四角对齐封面边缘，无需裁剪可直接预览。"}
          </p>
          <div
            className="crop-stage"
            style={{ width: `min(100% - 44px, ${(48 * image.width) / image.height}dvh)` }}
          >
            <canvas
              ref={canvas}
              width={image.width}
              height={image.height}
              aria-label={preview ? "校正后封面" : "封面原图"}
            />
            {!preview && (
              <>
                <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
                  <path
                    d={`M0 0H1V1H0Z M${corners.map((p) => `${p.x} ${p.y}`).join("L")}Z`}
                    fill="#0008"
                    fillRule="evenodd"
                  />
                  <polygon
                    points={corners.map((p) => `${p.x},${p.y}`).join(" ")}
                    fill="none"
                    stroke={valid ? "#ffdd76" : "#ff6969"}
                    strokeWidth="2"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
                {corners.map((p, i) => (
                  <button
                    type="button"
                    key={labels[i]}
                    aria-label={`调整${labels[i]}角`}
                    style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }}
                    onPointerDown={(event) =>
                      event.currentTarget.setPointerCapture(event.pointerId)
                    }
                    onPointerMove={(event) => {
                      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                      const bounds = canvas.current?.getBoundingClientRect();
                      if (bounds)
                        move(
                          i,
                          (event.clientX - bounds.left) / bounds.width,
                          (event.clientY - bounds.top) / bounds.height,
                        );
                    }}
                    onKeyDown={(event) => {
                      if (!event.key.startsWith("Arrow")) return;
                      event.preventDefault();
                      const step = event.shiftKey ? 0.05 : 0.005;
                      move(
                        i,
                        p.x +
                          (event.key === "ArrowLeft"
                            ? -step
                            : event.key === "ArrowRight"
                              ? step
                              : 0),
                        p.y +
                          (event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0),
                      );
                    }}
                  />
                ))}
              </>
            )}
          </div>
          {preview ? (
            <>
              <button type="button" disabled={saving} onClick={() => setPreview(undefined)}>
                重新裁剪
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  setPreview(rectify(preview, [frame[3], frame[0], frame[1], frame[2]]))
                }
              >
                旋转 90°
              </button>
              <button type="button" className="primary" disabled={saving} onClick={save}>
                {defer ? "确认选为私密封面" : "确认并保存私密封面"}
              </button>
            </>
          ) : (
            <>
              {!valid && <p role="status">请按顺序对齐四角，避免交叉或选区过小。</p>}
              <button
                type="button"
                disabled={!valid}
                onClick={() => setPreview(rectify(source, corners))}
              >
                预览校正结果
              </button>
              <button type="button" onClick={() => setCorners(frame)}>
                重置四角
              </button>
            </>
          )}
        </>
      ) : (
        !error && <p role="status">读取照片中…</p>
      )}
      {error && <p role="alert">{error}</p>}
      <button type="button" disabled={saving} onClick={onCancel}>
        取消选图
      </button>
    </div>
  );
}
