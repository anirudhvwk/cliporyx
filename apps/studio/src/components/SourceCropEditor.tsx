import { useEffect, useRef } from "react";
import type { CreatorPreset, NormalizedRect } from "@open-stream-clipper/contracts";
import {
  clampNormalizedRect,
  DEFAULT_FACECAM_SOURCE_BOX,
  resolveRectPixels,
} from "../utils/facecamGeometry";

interface SourceCropEditorProps {
  preset: CreatorPreset;
  sourceStreamUrl?: string | null;
  sourceDimensions: { width: number; height: number };
  previewTimeSeconds?: number;
  onChangePreset: (updater: (prev: CreatorPreset) => CreatorPreset) => void;
  onBackToVerticalCanvas: () => void;
}

type CropHandle = "move" | "nw" | "ne" | "sw" | "se";

export function SourceCropEditor({
  preset,
  sourceStreamUrl,
  sourceDimensions,
  previewTimeSeconds = 0,
  onChangePreset,
  onBackToVerticalCanvas,
}: SourceCropEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const dragRef = useRef<{
    handle: CropHandle;
    startClientX: number;
    startClientY: number;
    origBox: NormalizedRect;
  } | null>(null);

  const srcBox = preset.facecam.sourceBox ?? DEFAULT_FACECAM_SOURCE_BOX;
  const srcPx = resolveRectPixels(srcBox, sourceDimensions.width, sourceDimensions.height);

  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    if (Math.abs(vid.currentTime - previewTimeSeconds) > 0.25 && vid.readyState >= 1) {
      vid.currentTime = previewTimeSeconds;
    }
  }, [previewTimeSeconds, sourceStreamUrl]);

  useEffect(() => {
    const handleMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      const boxEl = containerRef.current;
      if (!drag || !boxEl || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;

      const rect = boxEl.getBoundingClientRect();
      const dx = (e.clientX - drag.startClientX) / Math.max(1, rect.width);
      const dy = (e.clientY - drag.startClientY) / Math.max(1, rect.height);
      const o = drag.origBox;
      const minSize = 0.06;

      let next: NormalizedRect;
      if (drag.handle === "move") {
        next = clampNormalizedRect({
          x: o.x + dx,
          y: o.y + dy,
          width: o.width,
          height: o.height,
        }, minSize);
      } else if (drag.handle === "se") {
        const maxW = 1 - o.x;
        const maxH = 1 - o.y;
        next = clampNormalizedRect({
          x: o.x,
          y: o.y,
          width: Math.max(minSize, Math.min(maxW, o.width + dx)),
          height: Math.max(minSize, Math.min(maxH, o.height + dy)),
        }, minSize);
      } else if (drag.handle === "sw") {
        const right = o.x + o.width;
        const nextX = Math.max(0, Math.min(right - minSize, o.x + dx));
        const maxH = 1 - o.y;
        next = clampNormalizedRect({
          x: nextX,
          y: o.y,
          width: right - nextX,
          height: Math.max(minSize, Math.min(maxH, o.height + dy)),
        }, minSize);
      } else if (drag.handle === "ne") {
        const bottom = o.y + o.height;
        const nextY = Math.max(0, Math.min(bottom - minSize, o.y + dy));
        const maxW = 1 - o.x;
        next = clampNormalizedRect({
          x: o.x,
          y: nextY,
          width: Math.max(minSize, Math.min(maxW, o.width + dx)),
          height: bottom - nextY,
        }, minSize);
      } else {
        // nw
        const right = o.x + o.width;
        const bottom = o.y + o.height;
        const nextX = Math.max(0, Math.min(right - minSize, o.x + dx));
        const nextY = Math.max(0, Math.min(bottom - minSize, o.y + dy));
        next = clampNormalizedRect({
          x: nextX,
          y: nextY,
          width: right - nextX,
          height: bottom - nextY,
        }, minSize);
      }

      onChangePreset((prev) => ({
        ...prev,
        facecam: {
          ...prev.facecam,
          sourceBox: next,
        },
      }));
    };

    const handleUp = () => {
      dragRef.current = null;
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
    };
  }, [onChangePreset]);

  function startDrag(handle: CropHandle, e: React.PointerEvent) {
    e.stopPropagation();
    e.preventDefault();
    dragRef.current = {
      handle,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origBox: { ...srcBox },
    };
  }

  function snapCropAspect(targetRatio: number) {
    const srcRatio = sourceDimensions.width / Math.max(1, sourceDimensions.height);
    const widthNorm = srcBox.width;
    const heightNorm = (widthNorm * srcRatio) / targetRatio;
    const adjusted = clampNormalizedRect({
      x: srcBox.x,
      y: srcBox.y,
      width: widthNorm,
      height: heightNorm,
    });
    onChangePreset((prev) => ({
      ...prev,
      facecam: { ...prev.facecam, sourceBox: adjusted },
    }));
  }

  const handleStyle = (cursor: string): React.CSSProperties => ({
    position: "absolute",
    width: 12,
    height: 12,
    background: "#ffffff",
    border: "2px solid #8b5cf6",
    borderRadius: 3,
    cursor,
    zIndex: 3,
  });

  return (
    <div className="stack" style={{ width: "100%", alignItems: "center", gap: 12 }}>
      <div className="row-between" style={{ width: "100%", flexWrap: "wrap" }}>
        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => snapCropAspect(16 / 9)}
          >
            Snap 16:9 Crop
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => snapCropAspect(4 / 3)}
          >
            Snap 4:3 Crop
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => snapCropAspect(1)}
          >
            Snap 1:1 Crop
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              onChangePreset((prev) => ({
                ...prev,
                facecam: { ...prev.facecam, sourceBox: { ...DEFAULT_FACECAM_SOURCE_BOX } },
              }))
            }
          >
            Reset Upper-Right
          </button>
        </div>
        <button type="button" className="btn btn-sm btn-primary" onClick={onBackToVerticalCanvas}>
          Apply & View 9:16 Stage
        </button>
      </div>

      <div
        ref={containerRef}
        data-testid="source-crop-stage"
        style={{
          position: "relative",
          width: "100%",
          maxWidth: 520,
          aspectRatio: `${sourceDimensions.width} / ${sourceDimensions.height}`,
          background: "#070b14",
          borderRadius: 10,
          overflow: "hidden",
          border: "1px solid var(--border-strong)",
          userSelect: "none",
        }}
      >
        {sourceStreamUrl ? (
          <video
            ref={videoRef}
            src={sourceStreamUrl}
            muted
            playsInline
            onLoadedMetadata={(e) => {
              e.currentTarget.currentTime = previewTimeSeconds;
            }}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "fill",
              display: "block",
              pointerEvents: "none",
            }}
          />
        ) : (
          <div
            style={{
              width: "100%",
              height: "100%",
              background:
                "linear-gradient(135deg, #102a43 0%, #1e293b 60%, #0f172a 100%)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "rgba(255,255,255,0.45)",
              fontSize: 12,
            }}
          >
            Source Recording Frame ({sourceDimensions.width}×{sourceDimensions.height})
          </div>
        )}

        {/* Draggable & resizable source crop box */}
        <div
          data-testid="source-crop-box"
          onPointerDown={(e) => startDrag("move", e)}
          style={{
            position: "absolute",
            left: `${srcBox.x * 100}%`,
            top: `${srcBox.y * 100}%`,
            width: `${srcBox.width * 100}%`,
            height: `${srcBox.height * 100}%`,
            border: "2px solid #8b5cf6",
            boxShadow: "0 0 0 9999px rgba(5, 7, 11, 0.56)",
            cursor: "move",
          }}
        >
          <div
            style={{
              position: "absolute",
              top: 4,
              left: 4,
              padding: "2px 6px",
              borderRadius: 4,
              background: "rgba(17, 22, 34, 0.85)",
              fontSize: 10,
              fontWeight: 600,
              color: "#e2e8f0",
              pointerEvents: "none",
            }}
          >
            Facecam Source
          </div>

          <div
            data-testid="source-crop-handle-nw"
            onPointerDown={(e) => startDrag("nw", e)}
            style={{ ...handleStyle("nwse-resize"), top: -6, left: -6 }}
          />
          <div
            data-testid="source-crop-handle-ne"
            onPointerDown={(e) => startDrag("ne", e)}
            style={{ ...handleStyle("nesw-resize"), top: -6, right: -6 }}
          />
          <div
            data-testid="source-crop-handle-sw"
            onPointerDown={(e) => startDrag("sw", e)}
            style={{ ...handleStyle("nesw-resize"), bottom: -6, left: -6 }}
          />
          <div
            data-testid="source-crop-handle-se"
            onPointerDown={(e) => startDrag("se", e)}
            style={{ ...handleStyle("nwse-resize"), bottom: -6, right: -6 }}
          />
        </div>
      </div>

      <div className="muted mono" data-testid="source-crop-readout" style={{ fontSize: 11.5 }}>
        Source Crop Pixels ({sourceDimensions.width}×{sourceDimensions.height}): x={srcPx.x}, y={srcPx.y}, w={srcPx.width}, h={srcPx.height}
      </div>
    </div>
  );
}
