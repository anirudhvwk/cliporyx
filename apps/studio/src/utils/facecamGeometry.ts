import editingDna from "../../../../engine/python/src/osc_engine/resources/editing-dna-v1.json";
import type {
  ContentFitMode,
  CreatorPreset,
  FacecamSpec,
  GameplaySpec,
  NormalizedRect,
} from "@open-stream-clipper/contracts";

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ComputedFacecamGeometry {
  srcX: number;
  srcY: number;
  srcW: number;
  srcH: number;
  fitSrcX: number;
  fitSrcY: number;
  fitSrcW: number;
  fitSrcH: number;
  dstX: number;
  dstY: number;
  dstW: number;
  dstH: number;
  fitDstX: number;
  fitDstY: number;
  fitDstW: number;
  fitDstH: number;
  cropNorm: NormalizedRect;
  fitCropNorm: NormalizedRect;
  targetNorm: NormalizedRect;
  innerNorm: NormalizedRect;
}

export interface ComputedGameplayGeometry {
  srcX: number;
  srcY: number;
  srcW: number;
  srcH: number;
  fitSrcX: number;
  fitSrcY: number;
  fitSrcW: number;
  fitSrcH: number;
  dstX: number;
  dstY: number;
  dstW: number;
  dstH: number;
  fitDstX: number;
  fitDstY: number;
  fitDstW: number;
  fitDstH: number;
  fitModeUsed: ContentFitMode;
  cropNorm: NormalizedRect;
  fitCropNorm: NormalizedRect;
  dstNorm: NormalizedRect;
  fitInnerNorm: NormalizedRect;
}

export const DEFAULT_FACECAM_SOURCE_BOX: NormalizedRect = {
  x: 0.72,
  y: 0.04,
  width: 0.24,
  height: 0.24,
};

/**
 * Banker's round-half-to-even matching Python's built-in round(float)
 * so JS and Python always agree on exact .5 midpoints (e.g. 454 * 3/4 = 340.5 -> 340).
 */
export function roundHalfToEven(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (Math.abs(diff - 0.5) < 1e-9) {
    return floor % 2 === 0 ? floor : floor + 1;
  }
  return Math.round(value);
}

/**
 * Round a numeric value to the nearest positive even integer (matching osc_engine.overlays.even_int).
 */
export function evenInt(value: number, minimum = 2): number {
  const rounded = Math.max(minimum, roundHalfToEven(value));
  return rounded % 2 === 0 ? rounded : rounded + 1;
}

/**
 * Mirror osc_engine.composer._resolve_rect_pixels exactly.
 */
export function resolveRectPixels(
  rect: NormalizedRect,
  refW: number,
  refH: number,
): PixelRect {
  const safeRefW = Math.max(4, roundHalfToEven(refW));
  const safeRefH = Math.max(4, roundHalfToEven(refH));
  const x = Math.max(0, Math.min(safeRefW - 2, roundHalfToEven(rect.x * safeRefW)));
  const y = Math.max(0, Math.min(safeRefH - 2, roundHalfToEven(rect.y * safeRefH)));
  let w = evenInt(rect.width * safeRefW);
  let h = evenInt(rect.height * safeRefH);
  const maxW = (safeRefW - x) % 2 === 0 ? safeRefW - x : safeRefW - x - 1;
  const maxH = (safeRefH - y) % 2 === 0 ? safeRefH - y : safeRefH - y - 1;
  w = Math.min(w, maxW);
  h = Math.min(h, maxH);
  return {
    x,
    y,
    width: Math.max(2, w),
    height: Math.max(2, h),
  };
}

function resolveAspectPreservingFit(
  srcX: number,
  srcY: number,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  contentFit: ContentFitMode,
  focusX = 0.5,
  focusY = 0.5,
): {
  fitSrcX: number;
  fitSrcY: number;
  fitSrcW: number;
  fitSrcH: number;
  fitDstX: number;
  fitDstY: number;
  fitDstW: number;
  fitDstH: number;
} {
  const safeSrcW = Math.max(2, srcW);
  const safeSrcH = Math.max(2, srcH);
  const safeDstW = Math.max(2, dstW);
  const safeDstH = Math.max(2, dstH);
  const srcRatio = safeSrcW / safeSrcH;
  const dstRatio = safeDstW / safeDstH;

  if (contentFit === "contain") {
    let fitDstW: number;
    let fitDstH: number;
    if (srcRatio > dstRatio) {
      fitDstW = safeDstW;
      fitDstH = Math.min(safeDstH, evenInt(safeDstW / srcRatio));
    } else {
      fitDstH = safeDstH;
      fitDstW = Math.min(safeDstW, evenInt(safeDstH * srcRatio));
    }
    const fitDstX = Math.max(0, Math.floor((safeDstW - fitDstW) / 2));
    const fitDstY = Math.max(0, Math.floor((safeDstH - fitDstH) / 2));
    return {
      fitSrcX: srcX,
      fitSrcY: srcY,
      fitSrcW: safeSrcW,
      fitSrcH: safeSrcH,
      fitDstX,
      fitDstY,
      fitDstW,
      fitDstH,
    };
  }

  // "cover": crop source proportionally around focus point so scaled pixels match SAR 1:1
  let fitSrcW = safeSrcW;
  let fitSrcH = safeSrcH;
  let fitSrcX = srcX;
  let fitSrcY = srcY;

  if (Math.abs(srcRatio - dstRatio) > 1e-3) {
    if (srcRatio > dstRatio) {
      fitSrcW = Math.min(safeSrcW, evenInt(safeSrcH * dstRatio));
      const slackX = Math.max(0, safeSrcW - fitSrcW);
      fitSrcX = srcX + roundHalfToEven(slackX * Math.max(0, Math.min(1, focusX)));
    } else {
      fitSrcH = Math.min(safeSrcH, evenInt(safeSrcW / dstRatio));
      const slackY = Math.max(0, safeSrcH - fitSrcH);
      fitSrcY = srcY + roundHalfToEven(slackY * Math.max(0, Math.min(1, focusY)));
    }
  }

  return {
    fitSrcX,
    fitSrcY,
    fitSrcW: Math.max(2, fitSrcW),
    fitSrcH: Math.max(2, fitSrcH),
    fitDstX: 0,
    fitDstY: 0,
    fitDstW: safeDstW,
    fitDstH: safeDstH,
  };
}

/**
 * Mirror osc_engine.composer.compute_facecam_geometry line-for-line so preview
 * boxes, content-fit crops, and FFmpeg outputs match identically with zero stretching.
 */
export function computeFacecamGeometry(
  facecam: FacecamSpec,
  srcW: number,
  srcH: number,
  canvasW: number,
  canvasH: number,
  gameplayGeom?: ComputedGameplayGeometry,
): ComputedFacecamGeometry {
  const safeSrcW = Math.max(4, roundHalfToEven(srcW));
  const safeSrcH = Math.max(4, roundHalfToEven(srcH));
  const safeCanvasW = evenInt(canvasW || 1080, 128);
  const safeCanvasH = evenInt(canvasH || 1920, 128);

  const srcRect = facecam.sourceBox ?? DEFAULT_FACECAM_SOURCE_BOX;
  const srcPx = resolveRectPixels(srcRect, safeSrcW, safeSrcH);

  let dstW = evenInt(Math.min(facecam.targetBox.width * safeCanvasW, safeCanvasW));
  let rawH: number;
  if (facecam.aspectRatio === "16:9") {
    rawH = (dstW * 9.0) / 16.0;
  } else if (facecam.aspectRatio === "4:3") {
    rawH = (dstW * 3.0) / 4.0;
  } else if (facecam.aspectRatio === "1:1") {
    rawH = dstW;
  } else if (facecam.aspectRatio === "source") {
    rawH = dstW * (srcPx.height / Math.max(1, srcPx.width));
  } else {
    rawH = facecam.targetBox.height * safeCanvasH;
  }

  let dstX: number;
  let dstY: number;
  let dstH = evenInt(Math.min(rawH, safeCanvasH - 2));

  if (facecam.anchorToGameplay && gameplayGeom) {
    const gx0 = gameplayGeom.dstX + gameplayGeom.fitDstX;
    const gy0 = gameplayGeom.dstY + gameplayGeom.fitDstY;
    const gw = gameplayGeom.fitDstW;
    const mr = facecam.marginRightPx == null ? 24 : Math.max(0, Math.round(facecam.marginRightPx));
    const mt = facecam.marginTopPx == null ? 22 : Math.max(0, Math.round(facecam.marginTopPx));
    dstX = Math.max(0, Math.min(safeCanvasW - dstW, gx0 + gw - mr - dstW));
    dstY = Math.max(0, Math.min(safeCanvasH - dstH, gy0 + mt));
  } else {
    dstX = Math.max(
      0,
      Math.min(safeCanvasW - 2, roundHalfToEven(facecam.targetBox.x * safeCanvasW)),
    );
    dstY = Math.max(
      0,
      Math.min(safeCanvasH - 2, roundHalfToEven(facecam.targetBox.y * safeCanvasH)),
    );
    dstW = evenInt(Math.min(facecam.targetBox.width * safeCanvasW, safeCanvasW - dstX));
    dstH = evenInt(Math.min(rawH, safeCanvasH - dstY));
  }

  const fit = resolveAspectPreservingFit(
    srcPx.x,
    srcPx.y,
    srcPx.width,
    srcPx.height,
    dstW,
    dstH,
    facecam.contentFit ?? "cover",
    0.5,
    0.5,
  );

  return {
    srcX: srcPx.x,
    srcY: srcPx.y,
    srcW: srcPx.width,
    srcH: srcPx.height,
    fitSrcX: fit.fitSrcX,
    fitSrcY: fit.fitSrcY,
    fitSrcW: fit.fitSrcW,
    fitSrcH: fit.fitSrcH,
    dstX,
    dstY,
    dstW,
    dstH,
    fitDstX: fit.fitDstX,
    fitDstY: fit.fitDstY,
    fitDstW: fit.fitDstW,
    fitDstH: fit.fitDstH,
    cropNorm: {
      x: srcPx.x / safeSrcW,
      y: srcPx.y / safeSrcH,
      width: srcPx.width / safeSrcW,
      height: srcPx.height / safeSrcH,
    },
    fitCropNorm: {
      x: fit.fitSrcX / safeSrcW,
      y: fit.fitSrcY / safeSrcH,
      width: fit.fitSrcW / safeSrcW,
      height: fit.fitSrcH / safeSrcH,
    },
    targetNorm: {
      x: dstX / safeCanvasW,
      y: dstY / safeCanvasH,
      width: dstW / safeCanvasW,
      height: dstH / safeCanvasH,
    },
    innerNorm: {
      x: fit.fitDstX / dstW,
      y: fit.fitDstY / dstH,
      width: fit.fitDstW / dstW,
      height: fit.fitDstH / dstH,
    },
  };
}

/**
 * Mirror osc_engine.composer.compute_gameplay_geometry line-for-line.
 */
export function computeGameplayGeometry(
  gameplay: GameplaySpec,
  srcW: number,
  srcH: number,
  canvasW: number,
  canvasH: number,
): ComputedGameplayGeometry {
  const safeSrcW = Math.max(4, roundHalfToEven(srcW));
  const safeSrcH = Math.max(4, roundHalfToEven(srcH));
  const safeCanvasW = evenInt(canvasW || 1080, 128);
  const safeCanvasH = evenInt(canvasH || 1920, 128);

  const gpSrcRect: NormalizedRect = gameplay.sourceBox ?? {
    x: 0,
    y: 0,
    width: 1,
    height: 1,
  };
  const srcPx = resolveRectPixels(gpSrcRect, safeSrcW, safeSrcH);

  const gpTargetRect: NormalizedRect = gameplay.targetBox ?? {
    x: 0,
    y: 0,
    width: 1,
    height: 1,
  };
  const dstPx = resolveRectPixels(gpTargetRect, safeCanvasW, safeCanvasH);

  const fitModeUsed: ContentFitMode =
    gameplay.contentFit ?? (gameplay.fitMode === "fill-crop" ? "cover" : "contain");
  const focusX = gameplay.focusX ?? 0.5;
  const focusY = gameplay.focusY ?? 0.5;

  const fit = resolveAspectPreservingFit(
    srcPx.x,
    srcPx.y,
    srcPx.width,
    srcPx.height,
    dstPx.width,
    dstPx.height,
    fitModeUsed,
    focusX,
    focusY,
  );
  const zoom = Math.max(1.0, Math.min(2.5, gameplay.zoom ?? 1.0));
  if (zoom > 1.001) {
    const origFsw = fit.fitSrcW;
    const origFsh = fit.fitSrcH;
    const zw = evenInt(Math.max(16, origFsw / zoom), 16);
    const zh = evenInt(Math.max(16, origFsh / zoom), 16);
    fit.fitSrcX = fit.fitSrcX + roundHalfToEven(Math.max(0, origFsw - zw) * Math.max(0, Math.min(1, focusX)));
    fit.fitSrcY = fit.fitSrcY + roundHalfToEven(Math.max(0, origFsh - zh) * Math.max(0, Math.min(1, focusY)));
    fit.fitSrcW = zw;
    fit.fitSrcH = zh;
  }

  return {
    srcX: srcPx.x,
    srcY: srcPx.y,
    srcW: srcPx.width,
    srcH: srcPx.height,
    fitSrcX: fit.fitSrcX,
    fitSrcY: fit.fitSrcY,
    fitSrcW: fit.fitSrcW,
    fitSrcH: fit.fitSrcH,
    dstX: dstPx.x,
    dstY: dstPx.y,
    dstW: dstPx.width,
    dstH: dstPx.height,
    fitDstX: fit.fitDstX,
    fitDstY: fit.fitDstY,
    fitDstW: fit.fitDstW,
    fitDstH: fit.fitDstH,
    fitModeUsed,
    cropNorm: {
      x: srcPx.x / safeSrcW,
      y: srcPx.y / safeSrcH,
      width: srcPx.width / safeSrcW,
      height: srcPx.height / safeSrcH,
    },
    fitCropNorm: {
      x: fit.fitSrcX / safeSrcW,
      y: fit.fitSrcY / safeSrcH,
      width: fit.fitSrcW / safeSrcW,
      height: fit.fitSrcH / safeSrcH,
    },
    dstNorm: {
      x: dstPx.x / safeCanvasW,
      y: dstPx.y / safeCanvasH,
      width: dstPx.width / safeCanvasW,
      height: dstPx.height / safeCanvasH,
    },
    fitInnerNorm: {
      x: fit.fitDstX / dstPx.width,
      y: fit.fitDstY / dstPx.height,
      width: fit.fitDstW / dstPx.width,
      height: fit.fitDstH / dstPx.height,
    },
  };
}

/**
 * Compute CSS positioning for an HTML <video> element inside an overflow-hidden
 * container so the exact normalized sub-rectangle fills 100% of the container,
 * matching FFmpeg `crop=sw:sh:sx:sy,scale=dst_w:dst_h`.
 */
export function resolveWebcamExclusion(
  geometry: ComputedGameplayGeometry,
  gameplay: GameplaySpec,
  facecam: FacecamSpec,
  sourceWidth: number,
  sourceHeight: number,
): { geometry: ComputedGameplayGeometry; warning: string | null } {
  if (!facecam.enabled || !facecam.sourceBox) return { geometry, warning: null };
  const camera = resolveRectPixels(facecam.sourceBox, sourceWidth, sourceHeight);
  const guard = evenInt(sourceWidth * 0.004, 4);
  const left = Math.max(0, camera.x - guard);
  const top = Math.max(0, camera.y - guard);
  const right = Math.min(sourceWidth, camera.x + camera.width + guard);
  const bottom = Math.min(sourceHeight, camera.y + camera.height + guard);
  const { fitSrcX: x, fitSrcY: y, fitSrcW: w, fitSrcH: h } = geometry;
  const overlaps = (px: number, py: number) =>
    px < right && px + w > left && py < bottom && py + h > top;
  if (gameplay.fitMode === "blurred-gameplay") {
    return { geometry, warning: "Review embedded webcam visibility in the blurred background." };
  }
  if (!overlaps(x, y)) return { geometry, warning: null };
  if (gameplay.sourceBox || gameplay.eraseSourceWebcam) {
    return { geometry, warning: "The gameplay crop intersects the webcam. Adjust Gameplay Source Region or clear it to try automatic exclusion." };
  }
  const candidates = [
    [Math.floor((left - w) / 2) * 2, y], [Math.ceil(right / 2) * 2, y],
    [x, Math.floor((top - h) / 2) * 2], [x, Math.ceil(bottom / 2) * 2],
  ];
  const distance = ([px, py]: number[]) => Math.abs(px - x) + Math.abs(py - y);
  const chosen = candidates.filter(([px, py]) =>
    px >= 0 && py >= 0 && px + w <= sourceWidth && py + h <= sourceHeight &&
    Math.abs(px - x) <= Math.min(sourceWidth * 0.08, w * 0.15) &&
    Math.abs(py - y) <= Math.min(sourceHeight * 0.08, h * 0.15) &&
    !overlaps(px, py),
  ).sort((a, b) => distance(a) - distance(b) || a[1] - b[1] || a[0] - b[0])[0];
  if (!chosen) return { geometry, warning: "Webcam overlaps gameplay. Review the crop or choose another framing." };
  const [px, py] = chosen;
  return {
    geometry: {
      ...geometry,
      fitSrcX: px,
      fitSrcY: py,
      fitCropNorm: { ...geometry.fitCropNorm, x: px / sourceWidth, y: py / sourceHeight },
    },
    warning: null,
  };
}

export function computeCroppedVideoCss(cropNorm: NormalizedRect): {
  position: "absolute";
  maxWidth: string;
  maxHeight: string;
  width: string;
  height: string;
  left: string;
  top: string;
  objectFit: "fill";
} {
  const safeW = Math.max(0.01, cropNorm.width);
  const safeH = Math.max(0.01, cropNorm.height);
  return {
    position: "absolute",
    maxWidth: "none",
    maxHeight: "none",
    width: `${(100 / safeW).toFixed(4)}%`,
    height: `${(100 / safeH).toFixed(4)}%`,
    left: `${(-(cropNorm.x / safeW) * 100).toFixed(4)}%`,
    top: `${(-(cropNorm.y / safeH) * 100).toFixed(4)}%`,
    objectFit: "fill",
  };
}

export function clampNormalizedRect(rect: NormalizedRect, minSize = 0.05): NormalizedRect {
  const width = Math.max(minSize, Math.min(1, rect.width));
  const height = Math.max(minSize, Math.min(1, rect.height));
  const x = Math.max(0, Math.min(1 - width, rect.x));
  const y = Math.max(0, Math.min(1 - height, rect.y));
  return {
    x: Number(x.toFixed(4)),
    y: Number(y.toFixed(4)),
    width: Number(width.toFixed(4)),
    height: Number(height.toFixed(4)),
  };
}

/**
 * Adapt a preset cleanly between native 9:16 (1080x1920) and 1:1 (1080x1080) output
 * without distorting gameplay or facecam proportions.
 */
export function adaptPresetForAspect(
  preset: CreatorPreset,
  targetAspect: "9:16" | "1:1",
): CreatorPreset {
  const out = structuredClone(preset);
  if (targetAspect === "1:1") {
    out.outputAspectRatio = "1:1";
    out.outputResolution = { width: 1080, height: 1080 };
    const recipe = editingDna.layout_recipes.square;
    out.gameplay.fitMode = "blurred-gameplay";
    out.gameplay.targetBox = { ...recipe.gameplay };
    out.gameplay.contentFit = "contain";
    out.gameplay.zoom = 1;
    if (out.facecam.enabled) {
      out.facecam.anchorToGameplay = false;
      out.facecam.targetBox = { ...recipe.facecam };
      out.facecam.aspectRatio = "source";
      out.facecam.contentFit = "contain";
    }
    out.captions.regionAnchor = "canvas";
    out.captions.alignment = "center";
    const halfHeight = out.captions.fontSizePx * 0.65 / out.outputResolution.height;
    const belowGameplay = recipe.gameplay.y + recipe.gameplay.height + halfHeight + recipe.caption_gap;
    out.captions.verticalPosNorm = Math.min(1 - recipe.safe_inset - halfHeight, Math.max(recipe.caption_center, belowGameplay));
    return out;
  }
  out.outputAspectRatio = "9:16";
  out.outputResolution = { width: 1080, height: 1920 };
  if (out.gameplay.targetBox && [0.68, 0.5625].includes(out.gameplay.targetBox.height) && [0.14, 0.22].includes(out.gameplay.targetBox.y)) {
    out.gameplay.targetBox = { x: 0.0, y: 0.23, width: 1.0, height: 0.54 };
  }
  if (out.facecam.enabled && [0.31, 0.33].includes(out.facecam.targetBox.width) && [0.03, 0.02].includes(out.facecam.targetBox.y)) {
    out.facecam.targetBox = { x: 0.6074, y: 0.2417, width: 0.37, height: 0.1167 };
  }
  return out;
}
