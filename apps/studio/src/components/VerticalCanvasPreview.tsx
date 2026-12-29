import { useEffect, useRef, useState } from "react";
import type { CaptionCue, CreatorPreset, NormalizedRect, PlatformSafeProfile } from "@open-stream-clipper/contracts";
import {
  computeCroppedVideoCss,
  computeFacecamGeometry,
  computeGameplayGeometry,
  resolveWebcamExclusion,
} from "../utils/facecamGeometry";
import { alignTimedWords, cueTokens } from "../utils/captionTiming";
import { applyCaptionPresetPatch } from "../utils/captionPresets";
import {
  resolveCaptionVerticalPos,
  resolvePreviewFontFamily,
  wrapCaptionTokens,
} from "../utils/captionLayout";
import type { EditPlan } from "@open-stream-clipper/contracts";

interface VerticalCanvasPreviewProps {
  preset: CreatorPreset;
  sourceStreamUrl?: string | null;
  sourceDimensions?: { width: number; height: number } | null;
  logoPreviewUrl?: string | null;
  previewTimeSeconds?: number;
  clipTimeSeconds?: number;
  playing?: boolean;
  clipStart?: number;
  clipEnd?: number;
  onPlaybackTime?: (time: number) => void;
  onPlaybackStop?: () => void;
  captionCues: CaptionCue[];
  editPlan?: EditPlan | null;
  simulateEditPlan?: boolean;
  exactFrameUrl?: string | null;
  previewZoom?: number;
  selectedWordIndex?: number | null;
  selectedZoomIndex?: number | null;
  onSelectWord?: (wordIndex: number) => void;
  onChangeZoomAnchor?: (index: number, anchorX: number, anchorY: number) => void;
  showSafeAreas: boolean;
  platformSafeProfile?: PlatformSafeProfile;
  selectedOverlay: "gameplay" | "facecam" | "logo" | "credit" | "captions" | null;
  onSelectOverlay: (layer: "gameplay" | "facecam" | "logo" | "credit" | "captions") => void;
  onChangePreset: (updater: (prev: CreatorPreset) => CreatorPreset) => void;
  onDetectedSourceDimensions?: (dims: { width: number; height: number }) => void;
}

const PREVIEW_STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "but", "by", "can", "did", "do",
  "for", "from", "get", "got", "had", "has", "have", "he", "her", "here", "him", "his",
  "how", "i", "if", "in", "into", "is", "it", "its", "just", "me", "my", "no", "not",
  "now", "of", "on", "or", "our", "out", "she", "so", "that", "the", "their", "them",
  "then", "there", "these", "they", "this", "to", "too", "up", "us", "was", "we",
  "were", "what", "when", "where", "which", "who", "will", "with", "you", "your",
]);
const PREVIEW_EMPHASIS = new Set([
  "clutch", "ace", "insane", "crazy", "wild", "massive", "huge", "impossible",
  "unbelievable", "omg", "wtf", "bro", "win", "won", "dead", "down", "headshot",
  "reloading", "wait", "watch", "careful", "run", "go", "spike", "cleanup", "last", "standing",
]);
const PREVIEW_MASK_WORDS = new Set([
  "fuck", "fucking", "fucked", "fucker", "motherfucker", "shit", "shitty", "bullshit",
  "bitch", "bitches", "pussy", "dick", "cock", "cunt", "ass", "asshole", "bastard",
]);

function maskPreviewWord(w: string): string {
  const core = w.toLowerCase().replace(/[^a-z]/g, "");
  if (
    PREVIEW_MASK_WORDS.has(core) ||
    core.startsWith("fuck") ||
    core.startsWith("motherf") ||
    core.startsWith("shit")
  ) {
    return `${w[0]}${"*".repeat(Math.max(2, w.length - 1))}`;
  }
  return w;
}

function pickPreviewKeywordIndices(tokens: string[]): Set<number> {
  const scored: Array<[number, number]> = [];
  tokens.forEach((raw, idx) => {
    const clean = raw.toLowerCase().replace(/\W+/g, "");
    if (!clean || PREVIEW_STOPWORDS.has(clean)) return;
    let pts = clean.length * 0.25;
    if (PREVIEW_EMPHASIS.has(clean) || raw.includes("!")) pts += 3.0;
    if (raw === raw.toUpperCase() && clean.length >= 2) pts += 1.0;
    scored.push([pts, idx]);
  });
  if (scored.length === 0 && tokens.length > 0) {
    let best = 0;
    tokens.forEach((t, i) => {
      if (t.length > tokens[best].length) best = i;
    });
    return new Set([best]);
  }
  scored.sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  return new Set(scored.slice(0, Math.min(2, Math.max(1, Math.floor(tokens.length / 3) || 1))).map((x) => x[1]));
}

type DragAction =
  | { kind: "move"; target: "gameplay" | "gameplay-focus" | "facecam" | "logo" | "credit" | "captions" }
  | { kind: "zoom-focal"; zoomIndex: number }
  | { kind: "resize-gameplay" }
  | { kind: "resize-facecam"; corner: "se" | "sw" | "ne" | "nw" }
  | { kind: "resize-logo" }
  | { kind: "resize-credit" };

export function VerticalCanvasPreview({
  preset,
  sourceStreamUrl,
  sourceDimensions,
  logoPreviewUrl,
  previewTimeSeconds = 0,
  clipTimeSeconds = 0,
  playing = false, clipStart = 0, clipEnd = Infinity, onPlaybackTime, onPlaybackStop,
  captionCues,
  editPlan,
  simulateEditPlan = true,
  exactFrameUrl,
  previewZoom = 1,
  selectedWordIndex = null,
  selectedZoomIndex = null,
  onSelectWord,
  onChangeZoomAnchor,
  showSafeAreas,
  platformSafeProfile = "generic-9x16",
  selectedOverlay,
  onSelectOverlay,
  onChangePreset,
  onDetectedSourceDimensions,
}: VerticalCanvasPreviewProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const bgVideoRef = useRef<HTMLVideoElement | null>(null);
  const fgVideoRef = useRef<HTMLVideoElement | null>(null);
  const playbackRef = useRef({ onPlaybackTime, onPlaybackStop, previewTimeSeconds, editPlan, simulateEditPlan });
  playbackRef.current = { onPlaybackTime, onPlaybackStop, previewTimeSeconds, editPlan, simulateEditPlan };
  const camVideoRef = useRef<HTMLVideoElement | null>(null);
  const [stageWidth, setStageWidth] = useState(360);
  const [intrinsicDims, setIntrinsicDims] = useState<{ width: number; height: number } | null>(null);

  const dragStateRef = useRef<{
    action: DragAction;
    startClientX: number;
    startClientY: number;
    origRect: NormalizedRect;
    origPoint: { x: number; y: number };
    origLogoW: number;
  } | null>(null);

  const effectiveSrcDims = sourceDimensions ?? intrinsicDims ?? { width: 1920, height: 1080 };
  const outW = preset.outputResolution.width || 1080;
  const outH = preset.outputResolution.height || 1920;

  useEffect(() => {
    if (!stageRef.current) return;
    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 0) setStageWidth(w);
    });
    observer.observe(stageRef.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (playing) return;
    for (const vid of [bgVideoRef.current, fgVideoRef.current, camVideoRef.current]) {
      if (!vid) continue;
      if (Math.abs(vid.currentTime - previewTimeSeconds) > 0.005 && vid.readyState >= 1) {
        vid.currentTime = previewTimeSeconds;
      }
    }
  }, [playing, previewTimeSeconds, sourceStreamUrl]);

  useEffect(() => {
    if (!playing || !fgVideoRef.current) return;
    const master = fgVideoRef.current;
    const followers = [bgVideoRef.current, camVideoRef.current].filter((v): v is HTMLVideoElement => Boolean(v));
    const start = playbackRef.current.previewTimeSeconds;
    let frame = 0;
    master.muted = false;
    if (master.readyState >= 1) master.currentTime = start >= clipEnd ? clipStart : start;
    const tick = () => {
      if (master.ended || master.currentTime >= clipEnd) {
        playbackRef.current.onPlaybackTime?.(Math.min(master.currentTime, clipEnd) - clipStart);
        playbackRef.current.onPlaybackStop?.();
        return;
      }
      const relTime = Math.max(0, master.currentTime - clipStart);
      const ep = playbackRef.current.simulateEditPlan ? playbackRef.current.editPlan : null;
      if (ep) {
        if (ep.keepSegments.length > 0) {
          const inKeep = ep.keepSegments.some((s) => relTime >= s.startSeconds - 0.02 && relTime <= s.endSeconds + 0.02);
          if (!inKeep) {
            const nextSeg = ep.keepSegments.find((s) => s.startSeconds > relTime);
            if (nextSeg) {
              master.currentTime = clipStart + nextSeg.startSeconds;
            } else {
              playbackRef.current.onPlaybackStop?.();
              return;
            }
          }
        }
        const sp = ep.speedSegments.find((s) => relTime >= s.startSeconds && relTime <= s.endSeconds);
        const targetRate = sp ? Math.max(0.5, Math.min(2.0, sp.rate)) : 1.0;
        if (Math.abs(master.playbackRate - targetRate) > 0.02) {
          master.playbackRate = targetRate;
        }
      } else if (Math.abs(master.playbackRate - 1.0) > 0.02) {
        master.playbackRate = 1.0;
      }
      for (const follower of followers) {
        if (follower.readyState >= 1 && Math.abs(follower.currentTime - master.currentTime) > 0.09) {
          follower.currentTime = master.currentTime;
        }
        if (Math.abs(follower.playbackRate - master.playbackRate) > 0.02) {
          follower.playbackRate = master.playbackRate;
        }
      }
      playbackRef.current.onPlaybackTime?.(Math.max(0, master.currentTime - clipStart));
      frame = requestAnimationFrame(tick);
    };
    void master.play().then(() => { if (!master.paused) frame = requestAnimationFrame(tick); })
      .catch(() => playbackRef.current.onPlaybackStop?.());
    for (const follower of followers) void follower.play().catch(() => {});
    return () => {
      cancelAnimationFrame(frame);
      master.pause();
      master.muted = true;
      for (const follower of followers) follower.pause();
    };
  }, [playing, sourceStreamUrl, clipStart, clipEnd]);

  useEffect(() => {
    const handleMove = (e: PointerEvent) => {
      const drag = dragStateRef.current;
      const stage = stageRef.current;
      if (!drag || !stage || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
      const rect = stage.getBoundingClientRect();
      const dx = (e.clientX - drag.startClientX) / Math.max(1, rect.width);
      const dy = (e.clientY - drag.startClientY) / Math.max(1, rect.height);

      onChangePreset((prev) => {
        const { action } = drag;

        if (action.kind === "zoom-focal") {
          const ax = Number(Math.max(0.1, Math.min(0.9, drag.origPoint.x + dx)).toFixed(3));
          const ay = Number(Math.max(0.1, Math.min(0.9, drag.origPoint.y + dy)).toFixed(3));
          onChangeZoomAnchor?.(action.zoomIndex, ax, ay);
          return prev;
        }

        if (action.kind === "move" && action.target === "gameplay-focus") {
          const fx = Number(Math.max(0, Math.min(1, drag.origPoint.x - dx)).toFixed(4));
          const fy = Number(Math.max(0, Math.min(1, drag.origPoint.y - dy)).toFixed(4));
          return { ...prev, gameplay: { ...prev.gameplay, focusX: fx, focusY: fy } };
        }

        if (action.kind === "move" && action.target === "captions") {
          return { ...prev, captions: { ...prev.captions,
            regionAnchor: "canvas",
            regionOffsetY: 0,
            positionXNorm: Number(Math.max(.15, Math.min(.85, drag.origPoint.x + dx)).toFixed(4)),
            verticalPosNorm: Number(Math.max(.06, Math.min(.94, drag.origPoint.y + dy)).toFixed(4)),
          } };
        }

        if (action.kind === "move" && action.target === "gameplay") {
          const curTarget = prev.gameplay.targetBox ?? { x: 0, y: 0, width: 1, height: 1 };
          const nextX = Math.max(0, Math.min(1 - curTarget.width, drag.origRect.x + dx));
          const nextY = Math.max(0, Math.min(1 - curTarget.height, drag.origRect.y + dy));
          return {
            ...prev,
            gameplay: {
              ...prev.gameplay,
              targetBox: {
                ...curTarget,
                x: Number(nextX.toFixed(4)),
                y: Number(nextY.toFixed(4)),
              },
            },
          };
        }

        if (action.kind === "resize-gameplay") {
          const curTarget = prev.gameplay.targetBox ?? { x: 0, y: 0, width: 1, height: 1 };
          const nextW = Math.max(0.25, Math.min(1 - drag.origRect.x, drag.origRect.width + dx));
          const nextH = Math.max(0.2, Math.min(1 - drag.origRect.y, drag.origRect.height + dy));
          return {
            ...prev,
            gameplay: {
              ...prev.gameplay,
              targetBox: {
                ...curTarget,
                width: Number(nextW.toFixed(4)),
                height: Number(nextH.toFixed(4)),
              },
            },
          };
        }

        if (action.kind === "move" && action.target === "facecam") {
          const canvasW = prev.outputResolution.width || 1080;
          const canvasH = prev.outputResolution.height || 1920;
          const gpGeom = computeGameplayGeometry(
            prev.gameplay,
            effectiveSrcDims.width,
            effectiveSrcDims.height,
            canvasW,
            canvasH,
          );
          const geom = computeFacecamGeometry(
            prev.facecam,
            effectiveSrcDims.width,
            effectiveSrcDims.height,
            canvasW,
            canvasH,
            gpGeom,
          );
          const camW = geom.targetNorm.width;
          const camH = geom.targetNorm.height;
          const nextX = Math.max(0, Math.min(1 - camW, drag.origRect.x + dx));
          const nextY = Math.max(0, Math.min(1 - camH, drag.origRect.y + dy));
          if (prev.facecam.anchorToGameplay) {
            const gx0 = gpGeom.dstX + gpGeom.fitDstX;
            const gy0 = gpGeom.dstY + gpGeom.fitDstY;
            const gw = gpGeom.fitDstW;
            const newDstX = Math.round(nextX * canvasW);
            const newDstY = Math.round(nextY * canvasH);
            const mr = Math.max(0, Math.min(240, gx0 + gw - (newDstX + geom.dstW)));
            const mt = Math.max(0, Math.min(240, newDstY - gy0));
            return {
              ...prev,
              facecam: {
                ...prev.facecam,
                marginRightPx: mr,
                marginTopPx: mt,
                targetBox: {
                  ...prev.facecam.targetBox,
                  x: Number(nextX.toFixed(4)),
                  y: Number(nextY.toFixed(4)),
                },
              },
            };
          }
          return {
            ...prev,
            facecam: {
              ...prev.facecam,
              targetBox: {
                ...prev.facecam.targetBox,
                x: Number(nextX.toFixed(4)),
                y: Number(nextY.toFixed(4)),
              },
            },
          };
        }

        if (action.kind === "resize-facecam") {
          const minW = 0.14;
          const minH = 0.08;
          const o = drag.origRect;
          let nextX = o.x;
          let nextY = o.y;
          let nextW = o.width;
          let nextH = o.height;

          if (action.corner === "se") {
            nextW = Math.max(minW, Math.min(1 - o.x, o.width + dx));
            nextH = Math.max(minH, Math.min(1 - o.y, o.height + dy));
          } else if (action.corner === "sw") {
            const right = o.x + o.width;
            nextX = Math.max(0, Math.min(right - minW, o.x + dx));
            nextW = right - nextX;
            nextH = Math.max(minH, Math.min(1 - o.y, o.height + dy));
          } else if (action.corner === "ne") {
            const bottom = o.y + o.height;
            nextW = Math.max(minW, Math.min(1 - o.x, o.width + dx));
            nextY = Math.max(0, Math.min(bottom - minH, o.y + dy));
            nextH = bottom - nextY;
          } else {
            const right = o.x + o.width;
            const bottom = o.y + o.height;
            nextX = Math.max(0, Math.min(right - minW, o.x + dx));
            nextY = Math.max(0, Math.min(bottom - minH, o.y + dy));
            nextW = right - nextX;
            nextH = bottom - nextY;
          }

          const unlocked = prev.facecam.aspectRatioLock === false;
          const canvasW = prev.outputResolution.width || 1080;
          const canvasH = prev.outputResolution.height || 1920;
          const gpGeom = computeGameplayGeometry(
            prev.gameplay,
            effectiveSrcDims.width,
            effectiveSrcDims.height,
            canvasW,
            canvasH,
          );
          // Clamp width if aspect-locked so derived height still fits canvas
          const candidateFacecam = {
            ...prev.facecam,
            aspectRatio: unlocked ? ("custom" as const) : prev.facecam.aspectRatio,
            targetBox: {
              x: Number(nextX.toFixed(4)),
              y: Number(nextY.toFixed(4)),
              width: Number(Math.min(0.85, nextW).toFixed(4)),
              height: Number(
                (unlocked || prev.facecam.aspectRatio === "custom" ? nextH : prev.facecam.targetBox.height).toFixed(4),
              ),
            },
          };
          const derived = computeFacecamGeometry(
            candidateFacecam,
            effectiveSrcDims.width,
            effectiveSrcDims.height,
            canvasW,
            canvasH,
            gpGeom,
          );
          if (derived.targetNorm.y + derived.targetNorm.height > 1.0) {
            candidateFacecam.targetBox.y = Number(
              Math.max(0, 1.0 - derived.targetNorm.height).toFixed(4),
            );
          }
          return {
            ...prev,
            facecam: candidateFacecam,
          };
        }

        if (action.kind === "move" && action.target === "logo") {
          const nextX = Math.max(0, Math.min(1 - prev.logo.widthNorm, drag.origPoint.x + dx));
          const nextY = Math.max(0, Math.min(0.92, drag.origPoint.y + dy));
          return {
            ...prev,
            logo: {
              ...prev.logo,
              position: { x: Number(nextX.toFixed(4)), y: Number(nextY.toFixed(4)) },
            },
          };
        }

        if (action.kind === "resize-logo") {
          const nextW = Math.max(0.05, Math.min(0.5, Math.min(1 - prev.logo.position.x, drag.origLogoW + dx)));
          return {
            ...prev,
            logo: {
              ...prev.logo,
              widthNorm: Number(nextW.toFixed(4)),
            },
          };
        }

        if (action.kind === "move" && action.target === "credit") {
          const nextX = Math.max(0, Math.min(1 - prev.creditPanel.box.width, drag.origRect.x + dx));
          const nextY = Math.max(0, Math.min(1 - prev.creditPanel.box.height, drag.origRect.y + dy));
          return {
            ...prev,
            creditPanel: {
              ...prev.creditPanel,
              box: {
                ...prev.creditPanel.box,
                x: Number(nextX.toFixed(4)),
                y: Number(nextY.toFixed(4)),
              },
            },
          };
        }

        // resize-credit
        const nextW = Math.max(0.18, Math.min(1 - drag.origRect.x, drag.origRect.width + dx));
        const nextH = Math.max(0.035, Math.min(1 - drag.origRect.y, drag.origRect.height + dy));
        return {
          ...prev,
          creditPanel: {
            ...prev.creditPanel,
            box: {
              ...prev.creditPanel.box,
              width: Number(nextW.toFixed(4)),
              height: Number(nextH.toFixed(4)),
            },
          },
        };
      });
    };

    const handleUp = () => {
      dragStateRef.current = null;
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
    };
  }, [effectiveSrcDims.width, effectiveSrcDims.height, onChangePreset]);

  const scale = stageWidth / outW;
  const baseGameplayGeom = computeGameplayGeometry(
    preset.gameplay,
    effectiveSrcDims.width,
    effectiveSrcDims.height,
    outW,
    outH,
  );
  const { geometry: gameplayGeom, warning: webcamWarning } = resolveWebcamExclusion(
    baseGameplayGeom, preset.gameplay, preset.facecam, effectiveSrcDims.width, effectiveSrcDims.height,
  );
  const facecamGeom = computeFacecamGeometry(
    preset.facecam,
    effectiveSrcDims.width,
    effectiveSrcDims.height,
    outW,
    outH,
    gameplayGeom,
  );
  const croppedCamVideoStyle = computeCroppedVideoCss(facecamGeom.fitCropNorm);
  const borderPx =
    preset.facecam.borderWidthPx > 0 ? Math.max(1, preset.facecam.borderWidthPx * scale) : 0;
  const radiusPx = Math.round(preset.facecam.borderRadiusPx * scale);

  const croppedGameplayBgCss = computeCroppedVideoCss(gameplayGeom.cropNorm);
  const croppedGameplayFgCss = computeCroppedVideoCss(gameplayGeom.fitCropNorm);
  const gameplayBgFillCanvas =
    preset.gameplay.fitMode === "blurred-gameplay" &&
    !(
      gameplayGeom.dstX + gameplayGeom.fitDstX === 0 &&
      gameplayGeom.dstY + gameplayGeom.fitDstY === 0 &&
      gameplayGeom.fitDstW === outW &&
      gameplayGeom.fitDstH === outH
    );

  const activeCue =
    captionCues.find(
      (c) => clipTimeSeconds >= c.startSeconds && clipTimeSeconds < c.endSeconds,
    ) ??
    { startSeconds: 0, endSeconds: 0, text: "" };

  const effectiveCaptions = activeCue.presetId
    ? applyCaptionPresetPatch(preset.captions, activeCue.presetId)
    : preset.captions;

  const rawTokens = cueTokens(activeCue.text);
  const captionWords = rawTokens.map((tok) => {
    let t = effectiveCaptions.profanityFilter ? maskPreviewWord(tok) : tok;
    if (effectiveCaptions.uppercase) t = t.toUpperCase();
    return t;
  });
  const capStyle = effectiveCaptions.animationStyle;
  const highlightMode =
    effectiveCaptions.highlightMode ??
    (capStyle === "keyword-emphasis"
      ? "keyword"
      : capStyle === "karaoke"
        ? "karaoke"
        : capStyle === "active-word" ||
            capStyle === "bold-editorial" ||
            capStyle === "soft-background" ||
            capStyle === "underline" ||
            capStyle === "slide" ||
            capStyle === "bounce" ||
            capStyle === "highlight"
          ? "active_color"
          : capStyle === "pop"
            ? "active_pop"
            : "none");
  const usesActiveWord =
    highlightMode === "active_color" ||
    highlightMode === "active_pop" ||
    highlightMode === "karaoke";
  const timedWords = alignTimedWords(activeCue);
  const activeWordIndex = usesActiveWord ? timedWords.findIndex(
    (w) => w && clipTimeSeconds >= w.startSeconds && clipTimeSeconds < w.endSeconds,
  ) : -1;
  const manualEmph = new Set(activeCue.emphasisWords ?? []);
  const keywordIndices =
    manualEmph.size > 0
      ? manualEmph
      : highlightMode === "keyword"
        ? pickPreviewKeywordIndices(captionWords)
        : new Set<number>();
  const captionFontWeight = effectiveCaptions.fontWeight === "normal" ? 500 : 800;
  const captionBoxEnabled = Boolean(effectiveCaptions.box?.enabled) || capStyle === "soft-background";
  const captionBoxBg = effectiveCaptions.box?.color ?? "rgba(15, 23, 42, 0.88)";
  const captionBoxOpacity = effectiveCaptions.box?.opacity ?? 0.86;
  const captionBoxPadPx = Math.max(4, Math.round((effectiveCaptions.box?.paddingPx ?? 14) * scale));
  const captionBoxRadiusPx = Math.max(2, Math.round((effectiveCaptions.box?.borderRadiusPx ?? 12) * scale));
  const captionBoxBorderPx = effectiveCaptions.box?.borderWidthPx
    ? Math.max(1, Math.round(effectiveCaptions.box.borderWidthPx * scale))
    : 0;
  const safeCaptionMarginLrPct = Math.max(6, effectiveCaptions.marginHorizontalNorm * 100);
  const gpStageYNorm = gameplayGeom.dstNorm.y + gameplayGeom.fitInnerNorm.y * gameplayGeom.dstNorm.height;
  const gpStageHNorm = gameplayGeom.fitInnerNorm.height * gameplayGeom.dstNorm.height;
  const resolvedCapYNorm = resolveCaptionVerticalPos(effectiveCaptions, gpStageYNorm, gpStageHNorm);
  const safeCaptionTopPct = resolvedCapYNorm * 100;
  const captionPosXPct = Math.max(15, Math.min(85, (effectiveCaptions.positionXNorm ?? 0.5) * 100));
  const captionAlign = effectiveCaptions.alignment ?? "center";
  const captionZIndex = effectiveCaptions.layerDepth === "below-facecam" ? 1 : 4;
  const paginateSingleWord =
    effectiveCaptions.maxWordsPerLine === 1 &&
    captionWords.length > 1 &&
    timedWords.every(Boolean);
  const wrappedLines = paginateSingleWord
    ? (activeWordIndex >= 0 ? [[captionWords[activeWordIndex]]] : [])
    : wrapCaptionTokens(
        captionWords,
        effectiveCaptions.maxWordsPerLine === 1 ? 4 : effectiveCaptions.maxWordsPerLine,
        effectiveCaptions.maxCharsPerCue ?? 28,
      );
  const captionShadowCss = (() => {
    const shadows: string[] = [];
    if (effectiveCaptions.shadow?.enabled) {
      const sx = Math.round((effectiveCaptions.shadow.offsetX ?? 0) * scale);
      const sy = Math.round((effectiveCaptions.shadow.offsetY ?? 2) * scale);
      const sb = Math.max(1, Math.round((effectiveCaptions.shadow.blurRadius ?? 4) * scale));
      shadows.push(`${sx}px ${sy}px ${sb}px ${effectiveCaptions.shadow.color}`);
    } else if (!captionBoxEnabled) {
      shadows.push(`0 2px ${Math.max(2, effectiveCaptions.outlineWidthPx)}px ${effectiveCaptions.outlineColor}`);
    }
    if (effectiveCaptions.glow?.enabled && effectiveCaptions.glow.radiusPx > 0) {
      const layers = Math.max(1, Math.min(3, effectiveCaptions.glow.bloomLayers ?? 2));
      for (let i = 1; i <= layers; i++) {
        const gr = Math.max(2, Math.round((effectiveCaptions.glow.radiusPx * scale * i) / layers));
        shadows.push(`0 0 ${gr}px ${effectiveCaptions.glow.color}`);
      }
    }
    return shadows.length > 0 ? shadows.join(", ") : "none";
  })();

  const activeEditZoom =
    simulateEditPlan && editPlan
      ? editPlan.zoomEvents.find((z) => clipTimeSeconds >= z.startSeconds && clipTimeSeconds <= z.endSeconds)
      : null;
  const selectedZoomEvent =
    selectedZoomIndex !== null && editPlan ? editPlan.zoomEvents[selectedZoomIndex] ?? null : null;
  const reactionZoomProgress = (() => {
    if (!activeEditZoom || activeEditZoom.target !== "facecam") return 0;
    const dur = Math.max(0.05, activeEditZoom.endSeconds - activeEditZoom.startSeconds);
    const ramp = Math.min(0.32, dur / 2);
    if (ramp <= 0) return 1;
    const into = activeEditZoom.startSeconds === 0 ? 1 : Math.max(0, Math.min(1, (clipTimeSeconds - activeEditZoom.startSeconds) / ramp));
    const out = Math.max(0, Math.min(1, (activeEditZoom.endSeconds - clipTimeSeconds) / ramp));
    return 1 - Math.pow(1 - Math.min(into, out), 3);
  })();
  const enlargedCamNorm = (() => {
    if (!preset.facecam.enabled || reactionZoomProgress <= 0.001) return null;
    const targetFrac = facecamGeom.srcW / Math.max(1, facecamGeom.srcH) <= 1.45 ? 0.63 : 0.73;
    const reactW = Math.min(0.78, targetFrac);
    const reactH = Math.min(0.78, (reactW * outW * facecamGeom.srcH) / Math.max(1, facecamGeom.srcW * outH));
    const reactX = (1 - reactW) / 2;
    const reactY = Math.max(0.05, 0.47 - reactH / 2);
    const p = reactionZoomProgress;
    return {
      x: facecamGeom.targetNorm.x + (reactX - facecamGeom.targetNorm.x) * p,
      y: facecamGeom.targetNorm.y + (reactY - facecamGeom.targetNorm.y) * p,
      width: facecamGeom.targetNorm.width + (reactW - facecamGeom.targetNorm.width) * p,
      height: facecamGeom.targetNorm.height + (reactH - facecamGeom.targetNorm.height) * p,
    };
  })();

  function syncVideoMetadata(vid: HTMLVideoElement) {
    if (vid.videoWidth > 0 && vid.videoHeight > 0) {
      const dims = { width: vid.videoWidth, height: vid.videoHeight };
      setIntrinsicDims(dims);
      onDetectedSourceDimensions?.(dims);
    }
    if (previewTimeSeconds > 0) {
      vid.currentTime = previewTimeSeconds;
    }
  }

  const resizeHandleStyle = (cursor: string): React.CSSProperties => ({
    position: "absolute",
    width: 10,
    height: 10,
    borderRadius: 2,
    background: "#ffffff",
    border: "2px solid #8b5cf6",
    cursor,
    zIndex: 5,
  });

  return (
    <div className="canvas-stage-shell">
      {webcamWarning && <p role="status" className="muted">{webcamWarning}</p>}
      <div
        ref={stageRef}
        className="canvas-9x16"
        data-testid="studio-9x16-canvas"
        style={{
          aspectRatio: `${outW} / ${outH}`,
          maxWidth: outW === outH ? 380 : undefined,
          backgroundColor:
            preset.gameplay.fitMode === "solid-color" ? preset.gameplay.backgroundColor : "#07090f",
          transform: previewZoom !== 1 ? `scale(${previewZoom})` : undefined,
          transformOrigin: "top center",
        }}
      >
        {exactFrameUrl ? (
          <img
            src={exactFrameUrl}
            data-testid="exact-engine-preview-frame"
            alt="Exact Python engine rendered frame"
            style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", zIndex: 10 }}
          />
        ) : null}
        {/* Background layer for blurred-gameplay */}
        {gameplayBgFillCanvas &&
          (sourceStreamUrl ? (
            <div
              style={{
                position: "absolute",
                left: "50%",
                top: "50%",
                transform: "translate(-50%, -50%) scale(1.08)",
                width:
                  gameplayGeom.srcW / Math.max(1, gameplayGeom.srcH) >= outW / Math.max(1, outH)
                    ? undefined
                    : "100%",
                height:
                  gameplayGeom.srcW / Math.max(1, gameplayGeom.srcH) >= outW / Math.max(1, outH)
                    ? "100%"
                    : undefined,
                aspectRatio: `${gameplayGeom.srcW} / ${gameplayGeom.srcH}`,
                overflow: "hidden",
                filter: `blur(${Math.max(4, Math.round(preset.gameplay.blurSigma * scale * 1.4))}px) brightness(0.72)`,
                pointerEvents: "none",
              }}
            >
              <video
                ref={bgVideoRef}
                src={sourceStreamUrl}
                muted
                playsInline
                onLoadedMetadata={(e) => syncVideoMetadata(e.currentTarget)}
                style={croppedGameplayBgCss}
              />
            </div>
          ) : (
            <div
              style={{
                position: "absolute",
                inset: 0,
                background:
                  "radial-gradient(circle at 30% 35%, rgba(56, 189, 248, 0.22), transparent 55%), radial-gradient(circle at 75% 70%, rgba(139, 92, 246, 0.28), #070b14)",
                filter: "blur(10px)",
              }}
            />
          ))}

        {/* Main Gameplay Layer (Matches osc_engine.composer compute_gameplay_geometry 1:1) */}
        <div
          data-testid="overlay-gameplay"
          onPointerDown={(e) => {
            onSelectOverlay("gameplay");
            if (gameplayGeom.dstNorm.width < 0.99 || gameplayGeom.dstNorm.height < 0.99) {
              e.stopPropagation();
              dragStateRef.current = {
                action: { kind: "move", target: "gameplay" },
                startClientX: e.clientX,
                startClientY: e.clientY,
                origRect: { ...gameplayGeom.dstNorm },
                origPoint: { x: 0, y: 0 },
                origLogoW: 0,
              };
            } else {
              e.stopPropagation();
              dragStateRef.current = {
                action: { kind: "move", target: "gameplay-focus" },
                startClientX: e.clientX,
                startClientY: e.clientY,
                origRect: { ...gameplayGeom.dstNorm },
                origPoint: { x: preset.gameplay.focusX ?? 0.5, y: preset.gameplay.focusY ?? 0.5 },
                origLogoW: 0,
              };
            }
          }}
          style={{
            position: "absolute",
            left: `${gameplayGeom.dstNorm.x * 100}%`,
            top: `${gameplayGeom.dstNorm.y * 100}%`,
            width: `${gameplayGeom.dstNorm.width * 100}%`,
            height: `${gameplayGeom.dstNorm.height * 100}%`,
            opacity: preset.gameplay.opacity,
            filter: reactionZoomProgress > 0.01 ? `blur(${(6 * reactionZoomProgress).toFixed(1)}px) brightness(${(1 - 0.38 * reactionZoomProgress).toFixed(2)})` : undefined,
            overflow: "hidden",
            cursor: "move",
            boxShadow:
              selectedOverlay === "gameplay" && gameplayGeom.dstNorm.height < 0.99
                ? "inset 0 0 0 2px #38bdf8"
                : undefined,
          }}
        >
          {sourceStreamUrl ? (
            <div
              data-testid="gameplay-crop-frame"
              style={{
                position: "absolute",
                left: `${gameplayGeom.fitInnerNorm.x * 100}%`,
                top: `${gameplayGeom.fitInnerNorm.y * 100}%`,
                width: `${gameplayGeom.fitInnerNorm.width * 100}%`,
                height: `${gameplayGeom.fitInnerNorm.height * 100}%`,
                overflow: "hidden",
              }}
            >
              <video
                ref={fgVideoRef}
                src={sourceStreamUrl}
                muted={!playing}
                playsInline
                onLoadedMetadata={(e) => syncVideoMetadata(e.currentTarget)}
                style={{
                  ...croppedGameplayFgCss,
                  transform: activeEditZoom && activeEditZoom.target === "gameplay"
                    ? `scale(${activeEditZoom.scale})`
                    : undefined,
                  transformOrigin: activeEditZoom && activeEditZoom.target === "gameplay"
                    ? `${activeEditZoom.anchorX * 100}% ${activeEditZoom.anchorY * 100}%`
                    : undefined,
                }}
              />
            </div>
          ) : (
            <div
              style={{
                position: "absolute",
                left: `${gameplayGeom.fitInnerNorm.x * 100}%`,
                top: `${gameplayGeom.fitInnerNorm.y * 100}%`,
                width: `${gameplayGeom.fitInnerNorm.width * 100}%`,
                height: `${gameplayGeom.fitInnerNorm.height * 100}%`,
                background:
                  gameplayGeom.fitModeUsed === "cover"
                    ? "linear-gradient(160deg, #102a43 0%, #1e293b 52%, #0f172a 100%)"
                    : "linear-gradient(160deg, #152238 0%, #1d2d44 100%)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "rgba(255,255,255,0.45)",
                fontSize: 12,
                letterSpacing: "0.04em",
                textTransform: "uppercase",
              }}
            >
              Gameplay ({gameplayGeom.fitModeUsed})
            </div>
          )}
          {selectedOverlay === "gameplay" && gameplayGeom.dstNorm.height < 0.99 && (
            <div
              data-testid="gameplay-resize-se"
              onPointerDown={(e) => {
                e.stopPropagation();
                e.preventDefault();
                dragStateRef.current = {
                  action: { kind: "resize-gameplay" },
                  startClientX: e.clientX,
                  startClientY: e.clientY,
                  origRect: { ...gameplayGeom.dstNorm },
                  origPoint: { x: 0, y: 0 },
                  origLogoW: 0,
                };
              }}
              style={{ ...resizeHandleStyle("nwse-resize"), right: 4, bottom: 4 }}
            />
          )}
        </div>

        {/* Floating Facecam Layer (Matches osc_engine.composer crop + target geometry 1:1) */}
        {preset.facecam.enabled && (
          <div
            data-testid="overlay-facecam"
            onPointerDown={(e) => {
              e.stopPropagation();
              onSelectOverlay("facecam");
              dragStateRef.current = {
                action: { kind: "move", target: "facecam" },
                startClientX: e.clientX,
                startClientY: e.clientY,
                origRect: { ...facecamGeom.targetNorm },
                origPoint: { x: 0, y: 0 },
                origLogoW: 0,
              };
            }}
            style={{
              position: "absolute",
              left: `${(enlargedCamNorm ?? facecamGeom.targetNorm).x * 100}%`,
              top: `${(enlargedCamNorm ?? facecamGeom.targetNorm).y * 100}%`,
              width: `${(enlargedCamNorm ?? facecamGeom.targetNorm).width * 100}%`,
              height: `${(enlargedCamNorm ?? facecamGeom.targetNorm).height * 100}%`,
              opacity: preset.facecam.opacity,
              zIndex: enlargedCamNorm ? 6 : 2,
              cursor: "grab",
              boxShadow:
                selectedOverlay === "facecam"
                  ? "0 0 0 2px #8b5cf6, 0 12px 28px rgba(0,0,0,0.55)"
                  : enlargedCamNorm
                    ? "0 18px 44px rgba(0,0,0,0.72)"
                    : "0 8px 24px rgba(0,0,0,0.45)",
              borderRadius: `${enlargedCamNorm ? 0 : radiusPx}px`,
            }}
          >
            {/* Clipped rounded video viewport + outer border overlay */}
            <div
              data-testid="facecam-clip-viewport"
              style={{
                position: "relative",
                width: "100%",
                height: "100%",
                overflow: "hidden",
                borderRadius: `${radiusPx}px`,
                background: "#0A0A0E",
              }}
            >
              <div
                style={{
                  position: "absolute",
                  left: `${facecamGeom.innerNorm.x * 100}%`,
                  top: `${facecamGeom.innerNorm.y * 100}%`,
                  width: `${facecamGeom.innerNorm.width * 100}%`,
                  height: `${facecamGeom.innerNorm.height * 100}%`,
                  overflow: "hidden",
                  background: "linear-gradient(135deg, #f97316, #ec4899)",
                }}
              >
                {sourceStreamUrl ? (
                  <video
                    ref={camVideoRef}
                    data-testid="facecam-cropped-video"
                    src={sourceStreamUrl}
                    muted
                    playsInline
                    onLoadedMetadata={(e) => syncVideoMetadata(e.currentTarget)}
                    style={{
                      ...croppedCamVideoStyle,
                      pointerEvents: "none",
                    }}
                  />
                ) : (
                  <div
                    style={{
                      width: "100%",
                      height: "100%",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 2,
                    }}
                  >
                    <span style={{ fontSize: 10, fontWeight: 700, color: "#fff", textShadow: "0 1px 3px #000" }}>
                      FACECAM
                    </span>
                    <span style={{ fontSize: 8.5, color: "rgba(255,255,255,0.88)" }}>
                      {facecamGeom.fitSrcW}×{facecamGeom.fitSrcH} ({preset.facecam.contentFit ?? "cover"})
                    </span>
                  </div>
                )}
              </div>

              <div
                data-testid="facecam-border-overlay"
                style={{
                  position: "absolute",
                  inset: 0,
                  border: borderPx > 0 && !enlargedCamNorm ? `${borderPx}px solid ${preset.facecam.borderColor}` : "none",
                  borderRadius: `${enlargedCamNorm ? 0 : radiusPx}px`,
                  boxSizing: "border-box",
                  pointerEvents: "none",
                }}
              />
            </div>

            {selectedOverlay === "facecam" && (
              <>
                {(["nw", "ne", "sw", "se"] as const).map((corner) => (
                  <div
                    key={corner}
                    data-testid={`facecam-resize-${corner}`}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      e.preventDefault();
                      dragStateRef.current = {
                        action: { kind: "resize-facecam", corner },
                        startClientX: e.clientX,
                        startClientY: e.clientY,
                        origRect: { ...facecamGeom.targetNorm },
                        origPoint: { x: 0, y: 0 },
                        origLogoW: 0,
                      };
                    }}
                    style={{
                      ...resizeHandleStyle(corner === "nw" || corner === "se" ? "nwse-resize" : "nesw-resize"),
                      top: corner.startsWith("n") ? -5 : undefined,
                      bottom: corner.startsWith("s") ? -5 : undefined,
                      left: corner.endsWith("w") ? -5 : undefined,
                      right: corner.endsWith("e") ? -5 : undefined,
                    }}
                  />
                ))}
              </>
            )}
          </div>
        )}

        {/* Optional Custom Logo */}
        {preset.logo.enabled && (
          <div
            data-testid="overlay-logo"
            onPointerDown={(e) => {
              e.stopPropagation();
              onSelectOverlay("logo");
              dragStateRef.current = {
                action: { kind: "move", target: "logo" },
                startClientX: e.clientX,
                startClientY: e.clientY,
                origRect: { x: 0, y: 0, width: 0.1, height: 0.1 },
                origPoint: { ...preset.logo.position },
                origLogoW: preset.logo.widthNorm,
              };
            }}
            style={{
              position: "absolute",
              left: `${preset.logo.position.x * 100}%`,
              top: `${preset.logo.position.y * 100}%`,
              width: `${preset.logo.widthNorm * 100}%`,
              opacity: preset.logo.opacity,
              cursor: "grab",
              outline: selectedOverlay === "logo" ? "2px dashed #8b5cf6" : undefined,
              borderRadius: 6,
            }}
          >
            {logoPreviewUrl ? (
              <img
                src={logoPreviewUrl}
                alt="Creator logo"
                style={{ width: "100%", height: "auto", display: "block", pointerEvents: "none" }}
              />
            ) : (
              <div
                style={{
                  aspectRatio: "1 / 1",
                  borderRadius: "50%",
                  background: "rgba(16, 185, 129, 0.9)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 10,
                  fontWeight: 700,
                }}
              >
                LOGO
              </div>
            )}
            {selectedOverlay === "logo" && (
              <div
                data-testid="logo-resize-se"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  dragStateRef.current = {
                    action: { kind: "resize-logo" },
                    startClientX: e.clientX,
                    startClientY: e.clientY,
                    origRect: { x: 0, y: 0, width: 0.1, height: 0.1 },
                    origPoint: { ...preset.logo.position },
                    origLogoW: preset.logo.widthNorm,
                  };
                }}
                style={{ ...resizeHandleStyle("nwse-resize"), right: -5, bottom: -5 }}
              />
            )}
          </div>
        )}

        {/* Optional Creator Credit Panel */}
        {preset.creditPanel.enabled && preset.creditPanel.text.trim() && (
          <div
            data-testid="overlay-credit"
            onPointerDown={(e) => {
              e.stopPropagation();
              onSelectOverlay("credit");
              dragStateRef.current = {
                action: { kind: "move", target: "credit" },
                startClientX: e.clientX,
                startClientY: e.clientY,
                origRect: { ...preset.creditPanel.box },
                origPoint: { x: 0, y: 0 },
                origLogoW: 0,
              };
            }}
            style={{
              position: "absolute",
              left: `${preset.creditPanel.box.x * 100}%`,
              top: `${preset.creditPanel.box.y * 100}%`,
              width: `${preset.creditPanel.box.width * 100}%`,
              height: `${preset.creditPanel.box.height * 100}%`,
              backgroundColor: preset.creditPanel.backgroundColor,
              color: preset.creditPanel.textColor,
              borderRadius: `${Math.round(preset.creditPanel.borderRadiusPx * scale)}px`,
              opacity: preset.creditPanel.opacity,
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: "0 8px",
              cursor: "grab",
              outline: selectedOverlay === "credit" ? "2px dashed #8b5cf6" : undefined,
            }}
          >
            <div
              style={{
                width: 4,
                height: "65%",
                borderRadius: 3,
                backgroundColor: preset.creditPanel.accentColor,
                flexShrink: 0,
              }}
            />
            <div style={{ minWidth: 0, overflow: "hidden" }}>
              <div
                style={{
                  fontSize: Math.max(9, Math.round(28 * scale)),
                  fontWeight: 700,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                {preset.creditPanel.text}
              </div>
              {preset.creditPanel.subtext && (
                <div
                  style={{
                    fontSize: Math.max(7, Math.round(20 * scale)),
                    opacity: 0.8,
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                  }}
                >
                  {preset.creditPanel.subtext}
                </div>
              )}
            </div>
            {selectedOverlay === "credit" && (
              <div
                data-testid="credit-resize-se"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  dragStateRef.current = {
                    action: { kind: "resize-credit" },
                    startClientX: e.clientX,
                    startClientY: e.clientY,
                    origRect: { ...preset.creditPanel.box },
                    origPoint: { x: 0, y: 0 },
                    origLogoW: 0,
                  };
                }}
                style={{ ...resizeHandleStyle("nwse-resize"), right: -5, bottom: -5 }}
              />
            )}
          </div>
        )}

        {/* Live Captions Layer */}
        {effectiveCaptions.enabled && (captionWords.length > 0 || !sourceStreamUrl) && (
          <div
            data-testid="overlay-captions"
            onPointerDown={(e) => {
              if (activeCue.presetId) return;
              dragStateRef.current = {
                action: { kind: "move", target: "captions" },
                startClientX: e.clientX, startClientY: e.clientY,
                origRect: { x: 0, y: 0, width: 1, height: 1 },
                origPoint: { x: effectiveCaptions.positionXNorm ?? .5, y: resolvedCapYNorm },
                origLogoW: 0,
              };
            }}
            onClick={() => onSelectOverlay("captions")}
            style={{
              position: "absolute",
              left: `${Math.max(safeCaptionMarginLrPct, captionPosXPct - (100 - 2 * safeCaptionMarginLrPct) / 2)}%`,
              width: `${Math.max(30, 100 - 2 * safeCaptionMarginLrPct)}%`,
              top: `${safeCaptionTopPct}%`,
              transform: `translateY(-50%) rotate(${effectiveCaptions.rotationDeg ?? 0}deg) scale(${effectiveCaptions.scale ?? 1})`,
              transformOrigin: "center center",
              textAlign: captionAlign,
              fontFamily: resolvePreviewFontFamily(effectiveCaptions.fontName),
              fontSize: `${Math.max(12, Math.round(effectiveCaptions.fontSizePx * scale))}px`,
              fontWeight: captionFontWeight,
              letterSpacing: `${((effectiveCaptions.letterSpacingPx ?? 0) * scale).toFixed(1)}px`,
              lineHeight: effectiveCaptions.lineHeight ?? 1.15,
              opacity: effectiveCaptions.opacity,
              zIndex: captionZIndex,
              outline: selectedOverlay === "captions" ? "1px dashed rgba(167, 139, 250, 0.75)" : undefined,
              borderRadius: 6,
              cursor: "pointer",
            }}
          >
            <span
              data-testid="overlay-captions-pill"
              style={{
                display: "inline-block",
                padding: captionBoxEnabled
                  ? `${Math.max(2, Math.round(captionBoxPadPx * 0.55))}px ${captionBoxPadPx}px`
                  : undefined,
                borderRadius: captionBoxEnabled ? captionBoxRadiusPx : undefined,
                backgroundColor: captionBoxEnabled ? captionBoxBg.slice(0, 7) : undefined,
                borderStyle:
                  (captionBoxEnabled && captionBoxBorderPx > 0) || effectiveCaptions.underline?.enabled
                    ? "solid"
                    : undefined,
                borderTopWidth:
                  captionBoxEnabled && captionBoxBorderPx > 0 ? captionBoxBorderPx : 0,
                borderRightWidth:
                  captionBoxEnabled && captionBoxBorderPx > 0 ? captionBoxBorderPx : 0,
                borderLeftWidth:
                  captionBoxEnabled && captionBoxBorderPx > 0 ? captionBoxBorderPx : 0,
                borderBottomWidth: effectiveCaptions.underline?.enabled
                  ? Math.max(2, Math.round((effectiveCaptions.underline.thicknessPx ?? 5) * scale))
                  : captionBoxEnabled && captionBoxBorderPx > 0
                    ? captionBoxBorderPx
                    : 0,
                borderTopColor:
                  captionBoxEnabled && captionBoxBorderPx > 0
                    ? (effectiveCaptions.box?.borderColor ?? "#FFFFFF")
                    : undefined,
                borderRightColor:
                  captionBoxEnabled && captionBoxBorderPx > 0
                    ? (effectiveCaptions.box?.borderColor ?? "#FFFFFF")
                    : undefined,
                borderLeftColor:
                  captionBoxEnabled && captionBoxBorderPx > 0
                    ? (effectiveCaptions.box?.borderColor ?? "#FFFFFF")
                    : undefined,
                borderBottomColor: effectiveCaptions.underline?.enabled
                  ? effectiveCaptions.underline.color
                  : captionBoxEnabled && captionBoxBorderPx > 0
                    ? (effectiveCaptions.box?.borderColor ?? "#FFFFFF")
                    : undefined,
                opacity: captionBoxEnabled ? captionBoxOpacity : 1,
                textShadow: captionShadowCss,
                WebkitTextStroke: captionBoxEnabled
                  ? undefined
                  : `${Math.max(0.5, effectiveCaptions.outlineWidthPx * scale * 0.85)}px ${effectiveCaptions.outlineColor}`,
                paintOrder: "stroke fill",
              }}
            >
              {(wrappedLines.length > 0 ? wrappedLines : [captionWords]).map((lineWords, li) => {
                const lineOffset = (wrappedLines.length > 0 ? wrappedLines : [captionWords])
                  .slice(0, li)
                  .reduce((acc, l) => acc + l.length, 0);
                return (
                  <div key={li} style={{ display: "block" }}>
                    {lineWords.map((word, wi) => {
                      const idx = paginateSingleWord ? activeWordIndex : lineOffset + wi;
                      const wSpec = activeCue.words?.[idx];
                      const isEmph =
                        wSpec?.emphasis !== undefined && wSpec?.emphasis !== null
                          ? Boolean(wSpec.emphasis)
                          : manualEmph.has(idx);
                      const isHighlighted =
                        isEmph ||
                        (usesActiveWord
                          ? highlightMode === "karaoke"
                            ? idx <= activeWordIndex
                            : idx === activeWordIndex
                          : highlightMode === "keyword"
                            ? keywordIndices.has(idx)
                            : false);
                      const popPercent =
                        highlightMode === "active_pop" && isHighlighted
                          ? Math.max(8, effectiveCaptions.activePopPercent ?? 12)
                          : 0;
                      const useGradient =
                        Boolean(effectiveCaptions.gradient?.enabled) &&
                        !isHighlighted &&
                        !wSpec?.color;
                      const wScale = (wSpec?.fontSizeScale ?? 1) * (popPercent > 0 ? 1 + popPercent / 100 : 1);
                      const wUnderline =
                        wSpec?.underline !== undefined && wSpec?.underline !== null
                          ? Boolean(wSpec.underline)
                          : Boolean(effectiveCaptions.underline?.enabled && (!usesActiveWord || idx === activeWordIndex));
                      return (
                        <span
                          key={`${word}-${idx}`}
                          onClick={(ev) => {
                            if (onSelectWord) {
                              ev.stopPropagation();
                              onSelectWord(idx);
                            }
                          }}
                          style={{
                            display: "inline-block",
                            color: wSpec?.color
                              ? wSpec.color
                              : isHighlighted
                                ? effectiveCaptions.highlightColor
                                : activeCue.colorOverride ?? effectiveCaptions.primaryColor,
                            backgroundImage: useGradient
                              ? `linear-gradient(${effectiveCaptions.gradient!.angleDeg}deg, ${effectiveCaptions.gradient!.startColor}, ${effectiveCaptions.gradient!.endColor})`
                              : undefined,
                            WebkitBackgroundClip: useGradient ? "text" : undefined,
                            WebkitTextFillColor: useGradient ? "transparent" : undefined,
                            opacity: wSpec?.opacity ?? 1,
                            transform: wScale !== 1 ? `scale(${wScale.toFixed(2)})` : undefined,
                            textDecoration: wUnderline ? "underline" : undefined,
                            textDecorationColor: effectiveCaptions.underline?.color,
                            outline: selectedWordIndex === idx ? "1px solid #a78bfa" : undefined,
                            borderRadius: 3,
                            marginRight: wi < lineWords.length - 1 ? 3 : 0,
                          }}
                        >
                          {word}
                          {wi < lineWords.length - 1 ? " " : ""}
                        </span>
                      );
                    })}
                  </div>
                );
              })}
            </span>
          </div>
        )}

        {/* Selected Zoom Focal Point Crosshair */}
        {selectedZoomEvent && selectedZoomIndex !== null && (
          <div
            data-testid="zoom-focal-handle"
            title={`Zoom focal point (${Math.round(selectedZoomEvent.anchorX * 100)}%, ${Math.round(selectedZoomEvent.anchorY * 100)}%) — drag to adjust`}
            onPointerDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              dragStateRef.current = {
                action: { kind: "zoom-focal", zoomIndex: selectedZoomIndex },
                startClientX: e.clientX,
                startClientY: e.clientY,
                origRect: { x: 0, y: 0, width: 1, height: 1 },
                origPoint: { x: selectedZoomEvent.anchorX, y: selectedZoomEvent.anchorY },
                origLogoW: 0,
              };
            }}
            style={{
              position: "absolute",
              left: `${selectedZoomEvent.anchorX * 100}%`,
              top: `${selectedZoomEvent.anchorY * 100}%`,
              width: 22,
              height: 22,
              transform: "translate(-50%, -50%)",
              borderRadius: "50%",
              border: "2px solid #38bdf8",
              background: "rgba(14, 165, 233, 0.25)",
              boxShadow: "0 0 0 2px rgba(0,0,0,0.65)",
              cursor: "crosshair",
              zIndex: 9,
            }}
          />
        )}

        {/* UI-Only Safe Area & Platform Overlay Simulation (never baked into exported video) */}
        {showSafeAreas && (() => {
          const margins: Record<PlatformSafeProfile, { top: string; bottom: string; left: string; right: string; label: string }> = {
            "generic-1x1": { top: "6%", bottom: "6%", left: "6%", right: "6%", label: "Generic 1:1 Safe Area (Not Rendered)" },
            "generic-9x16": { top: "6%", bottom: "8%", left: "6%", right: "6%", label: "Generic 9:16 Safe Area (Not Rendered)" },
            "youtube-shorts": { top: "15%", bottom: "35%", left: "4.5%", right: "17.8%", label: "YouTube Shorts Organic UI Safe Zone (Not Rendered)" },
            tiktok: { top: "12.5%", bottom: "34.4%", left: "11.1%", right: "16.7%", label: "TikTok Organic UI Safe Zone (Not Rendered)" },
            "instagram-reels": { top: "14%", bottom: "35%", left: "6%", right: "11.1%", label: "Instagram Reels UI Safe Zone (Not Rendered)" },
            "facebook-reels": { top: "14%", bottom: "35%", left: "6%", right: "11.1%", label: "Facebook Reels UI Safe Zone (Not Rendered)" },
            "universal-9x16": { top: "15%", bottom: "35%", left: "11.1111111111%", right: "17.7777777778%", label: "Universal Cross-Platform Safe Zone (Not Rendered)" },
          };
          const m = margins[platformSafeProfile] ?? margins["generic-9x16"];
          const showChrome = platformSafeProfile !== "generic-9x16" && platformSafeProfile !== "generic-1x1";
          return (
            <div
              data-testid="platform-safe-zone-overlay"
              style={{
                position: "absolute",
                inset: 0,
                pointerEvents: "none",
                border: "1px dashed rgba(56, 189, 248, 0.45)",
              }}
            >
              <div
                style={{
                  position: "absolute",
                  top: m.top,
                  left: m.left,
                  right: m.right,
                  bottom: m.bottom,
                  border: "1.5px dashed rgba(250, 204, 21, 0.72)",
                  borderRadius: 6,
                }}
              />
              {showChrome && (
                <>
                  <div
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      right: 0,
                      height: m.top,
                      background: "rgba(15, 23, 42, 0.34)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: 9,
                      color: "rgba(226, 232, 240, 0.78)",
                    }}
                  >
                    Platform Top Navigation Chrome (Preview Only)
                  </div>
                  <div
                    style={{
                      position: "absolute",
                      right: 6,
                      bottom: m.bottom,
                      width: m.right,
                      height: "28%",
                      borderRadius: 6,
                      background: "rgba(15, 23, 42, 0.42)",
                      border: "1px dotted rgba(248, 113, 113, 0.65)",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "space-around",
                      fontSize: 8,
                      color: "rgba(248, 250, 252, 0.8)",
                    }}
                  >
                    <span>♥</span>
                    <span>💬</span>
                    <span>↗</span>
                  </div>
                  <div
                    style={{
                      position: "absolute",
                      left: 0,
                      right: 0,
                      bottom: 0,
                      height: m.bottom,
                      background: "linear-gradient(to top, rgba(2, 6, 23, 0.62), rgba(2, 6, 23, 0.18))",
                      display: "flex",
                      alignItems: "flex-end",
                      padding: "6px 10px",
                      fontSize: 9,
                      color: "rgba(248, 250, 252, 0.78)",
                    }}
                  >
                    @creator • Title, caption &amp; audio UI zone
                  </div>
                </>
              )}
              <div
                style={{
                  position: "absolute",
                  bottom: 6,
                  right: 8,
                  fontSize: 9,
                  color: "rgba(250, 204, 21, 0.9)",
                  background: "rgba(0,0,0,0.65)",
                  padding: "2px 5px",
                  borderRadius: 4,
                }}
              >
                {m.label}
              </div>
            </div>
          );
        })()}
      </div>
      <div className="muted" data-testid="facecam-geometry-readout" style={{ fontSize: 11.5 }}>
        Facecam: {facecamGeom.dstW}×{facecamGeom.dstH}px ({preset.facecam.contentFit ?? "cover"}) from source crop ({facecamGeom.srcX},{facecamGeom.srcY} {facecamGeom.srcW}×{facecamGeom.srcH}) • Drag to move/resize.
      </div>
    </div>
  );
}
