import { describe, expect, it } from "vitest";
import { DEFAULT_CLASSIC_STREAMER_PRESET } from "@open-stream-clipper/contracts";
import {
  CLASSIC_STREAMER_PRO_PRESET,
  SPLIT_VERTICAL_PRESET,
  WIDE_GAMEPLAY_PRESET,
} from "@open-stream-clipper/contracts/domain";
import {
  clampNormalizedRect,
  computeCroppedVideoCss,
  computeFacecamGeometry,
  computeGameplayGeometry,
  evenInt,
  roundHalfToEven,
} from "../src/utils/facecamGeometry";

describe("Facecam Geometry & Browser Crop Math (Synced with osc_engine.composer)", () => {
  it("computes exact pixel source/target boxes matching composer.py for 16:9 source + 4:3 facecam", () => {
    const facecam = {
      ...DEFAULT_CLASSIC_STREAMER_PRESET.facecam,
      aspectRatio: "4:3" as const,
      contentFit: "cover" as const,
      sourceBox: { x: 0.72, y: 0.04, width: 0.24, height: 0.24 },
      targetBox: { x: 0.62, y: 0.035, width: 0.34, height: 0.108 },
    };

    const geom = computeFacecamGeometry(facecam, 1920, 1080, 1080, 1920);
    expect(geom.srcX).toBe(1382);
    expect(geom.srcY).toBe(43);
    expect(geom.srcW).toBe(462);
    expect(geom.srcH).toBe(260);
    expect(geom.dstX).toBe(670);
    expect(geom.dstY).toBe(67);
    expect(geom.dstW).toBe(368);
    expect(geom.dstH).toBe(276);
    expect(geom.dstW / geom.dstH).toBeCloseTo(4 / 3, 2);
    // Cover mode crops source horizontally to preserve 4:3 proportions without stretching
    expect(geom.fitSrcW).toBeLessThan(geom.srcW);
    expect(geom.fitSrcH).toBe(260);
    expect(geom.fitSrcW / geom.fitSrcH).toBeCloseTo(4 / 3, 1);
  });

  it("matches Python round-half-to-even at .5 midpoints and supports contain mode without distortion", () => {
    expect(roundHalfToEven(340.5)).toBe(340);
    expect(evenInt(340.5)).toBe(340);

    const cam = {
      ...DEFAULT_CLASSIC_STREAMER_PRESET.facecam,
      sourceBox: { x: 0, y: 0, width: 0.25, height: 184 / 720 },
      targetBox: { x: 0.06, y: 0.045, width: 0.42, height: 0.17 },
      aspectRatio: "4:3" as const,
      contentFit: "cover" as const,
    };
    const gCover = computeFacecamGeometry(cam, 1280, 720, 1080, 1920);
    expect(gCover.dstW).toBe(454);
    expect(gCover.dstH).toBe(340); // Exact 0px match with Python round(340.5) == 340

    const gContain = computeFacecamGeometry({ ...cam, contentFit: "contain" }, 1280, 720, 1080, 1920);
    expect(gContain.fitSrcW).toBe(320);
    expect(gContain.fitSrcH).toBe(184);
    expect(gContain.fitDstW).toBe(454);
    expect(gContain.fitDstH).toBeLessThan(340);
    expect(gContain.fitDstW / gContain.fitDstH).toBeCloseTo(320 / 184, 1);
  });

  it("computes proportion-preserving gameplay geometry for split, wide, landscape, portrait, and square sources", () => {
    const gSplit = computeGameplayGeometry(SPLIT_VERTICAL_PRESET.gameplay, 1280, 720, 1080, 1920);
    expect(gSplit.fitModeUsed).toBe("cover");
    expect(gSplit.fitSrcW / gSplit.fitSrcH).toBeCloseTo(gSplit.fitDstW / gSplit.fitDstH, 2);

    const gWide = computeGameplayGeometry(WIDE_GAMEPLAY_PRESET.gameplay, 1280, 720, 1080, 1920);
    expect(gWide.fitModeUsed).toBe("contain");
    expect(gWide.fitDstW / gWide.fitDstH).toBeCloseTo(16 / 9, 2);

    const gPort = computeGameplayGeometry(DEFAULT_CLASSIC_STREAMER_PRESET.gameplay, 720, 1280, 1080, 1920);
    const gSq = computeGameplayGeometry(DEFAULT_CLASSIC_STREAMER_PRESET.gameplay, 720, 720, 1080, 1920);
    expect(gPort.fitSrcW / gPort.fitSrcH).toBeCloseTo(1080 / 1920, 2);
    expect(gSq.fitSrcW / gSq.fitSrcH).toBeCloseTo(1080 / 1920, 2);
  });

  it("maps arbitrary sourceBox coordinates so cropped edges align to 0%..100% of inset", () => {
    const facecam = {
      ...DEFAULT_CLASSIC_STREAMER_PRESET.facecam,
      aspectRatio: "16:9" as const,
      sourceBox: { x: 0.1, y: 0.5, width: 0.3, height: 0.25 },
      targetBox: { x: 0.5, y: 0.1, width: 0.4, height: 0.12 },
    };

    const geom = computeFacecamGeometry(facecam, 1920, 1080, 1080, 1920);
    const css = computeCroppedVideoCss(geom.cropNorm);
    expect(css.objectFit).toBe("fill");

    const widthPct = parseFloat(css.width);
    const heightPct = parseFloat(css.height);
    const leftPct = parseFloat(css.left);
    const topPct = parseFloat(css.top);

    // Source left edge (cropNorm.x) maps to 0% of container; right edge maps to 100%
    expect(leftPct + geom.cropNorm.x * widthPct).toBeCloseTo(0, 1);
    expect(leftPct + (geom.cropNorm.x + geom.cropNorm.width) * widthPct).toBeCloseTo(100, 1);
    expect(topPct + geom.cropNorm.y * heightPct).toBeCloseTo(0, 1);
    expect(topPct + (geom.cropNorm.y + geom.cropNorm.height) * heightPct).toBeCloseTo(100, 1);
  });

  it("matches Python Classic Streamer Pro pixel coordinates and gameplay zoom identically", () => {
    const pro = structuredClone(CLASSIC_STREAMER_PRO_PRESET);
    pro.facecam.sourceBox = { x: 0, y: 0, width: 318 / 1280, height: 178 / 720 };
    const gp = computeGameplayGeometry(pro.gameplay, 1280, 720, 1080, 1920);
    expect([gp.dstX, gp.dstY, gp.dstW, gp.dstH]).toEqual([0, 442, 1080, 1038]);

    const fc = computeFacecamGeometry(pro.facecam, 1280, 720, 1080, 1920, gp);
    expect([fc.dstX, fc.dstY, fc.dstW, fc.dstH]).toEqual([656, 464, 400, 224]);

    const zoomed = computeGameplayGeometry({ ...pro.gameplay, zoom: 1.5 }, 1280, 720, 1080, 1920);
    expect(zoomed.fitSrcW).toBeLessThan(gp.fitSrcW);
    expect(zoomed.fitSrcW / zoomed.fitSrcH).toBeCloseTo(gp.fitSrcW / gp.fitSrcH, 2);
  });

  it("clamps normalized crop rects cleanly inside 0..1 bounds", () => {
    const clamped = clampNormalizedRect({ x: 0.9, y: 0.85, width: 0.25, height: 0.3 });
    expect(clamped.x + clamped.width).toBeLessThanOrEqual(1.0);
    expect(clamped.y + clamped.height).toBeLessThanOrEqual(1.0);
  });
});
