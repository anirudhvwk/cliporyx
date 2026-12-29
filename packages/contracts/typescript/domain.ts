/**
 * Phase 2 control-plane and studio domain contracts for Cliporyx.
 * Re-uses canonical rendering & request types from ./index.ts with zero external deps.
 */

import type {
  ApprovalStatus,
  CaptionCue,
  ClipRequestStatus,
  ClipSourcePlatform,
  CreatorPreset,
  EditPlan,
  EncoderChoice,
  HexColor,
  JobStage,
  MediaProbeResult,
  NormalizedRect,
} from "./index.ts";

export type CreatorPlatform = "twitch" | "youtube" | "kick" | "multi";

export interface CreatorBrandingSettings {
  creditText: string;
  creditSubtext?: string | null;
  accentColor: HexColor;
  facecamBorderColor: HexColor;
  facecamBorderWidthPx: number;
  defaultFacecamSourceBox?: NormalizedRect | null;
  captionPrimaryColor: HexColor;
  captionHighlightColor: HexColor;
}

export interface CreatorWorkspace {
  id: string;
  name: string;
  handle: string;
  platform: CreatorPlatform;
  bio: string;
  logoAssetId?: string | null;
  logoUrl?: string | null;
  branding: CreatorBrandingSettings;
  defaultPresetId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MediaSourceRecord {
  id: string;
  kind: "upload" | "library";
  displayName: string;
  sizeBytes: number;
  mimeType?: string | null;
  probe?: MediaProbeResult | null;
  createdAt: string;
}

export interface ClipRequestRecord {
  id: string;
  sourcePlatform: ClipSourcePlatform;
  sourceMediaId?: string | null;
  sourceLabel: string;
  title: string;
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  requesterName?: string | null;
  creatorWorkspaceId: string;
  presetId: string;
  presetOverride?: CreatorPreset | null;
  captionCues: CaptionCue[];
  editPlan?: EditPlan | null;
  status: ClipRequestStatus;
  approvalStatus: ApprovalStatus;
  reviewNote?: string | null;
  latestJobId?: string | null;
  outputArtifactName?: string | null;
  deliveredAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type MediaJobStatus = "QUEUED" | "PROCESSING" | "COMPLETED" | "FAILED";

export interface ExportVerificationSummary {
  width: number;
  height: number;
  durationSeconds: number;
  sizeBytes: number;
  hasAudio: boolean;
  codecName: string;
}

export interface MediaJobRecord {
  id: string;
  clipRequestId: string;
  status: MediaJobStatus;
  stage: JobStage;
  progressPercent: number;
  message: string;
  encoderUsed?: string | null;
  verification?: ExportVerificationSummary | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt?: string | null;
}

export interface ReviewEventRecord {
  id: string;
  clipRequestId: string;
  action: "RENDER_COMPLETED" | "APPROVED" | "CHANGES_REQUESTED" | "DELIVERED";
  note?: string | null;
  createdAt: string;
}

export interface AppSettingsRecord {
  outputDir: string;
  allowedSourceDirs: string[];
  preferredEncoder: EncoderChoice;
  defaultTargetFps: number;
}

export const REFERENCE_CINEMA_PRESET: CreatorPreset = {
  id: "reference-cinema-9x16",
  name: "Reference Cinema (9:16)",
  creatorWorkspaceId: null,
  templateId: "classic-streamer-9x16",
  outputAspectRatio: "9:16",
  outputResolution: { width: 1080, height: 1920 },
  targetFps: 30,
  gameplay: {
    fitMode: "solid-color",
    sourceBox: null,
    blurSigma: 24.0,
    backgroundColor: "#000000",
    opacity: 1.0,
  },
  facecam: {
    enabled: true,
    sourceBox: { x: 0.57, y: 0.02, width: 0.39, height: 0.27 },
    targetBox: { x: 0.565, y: 0.195, width: 0.405, height: 0.16 },
    aspectRatio: "4:3",
    borderWidthPx: 4,
    borderColor: "#FFFFFF",
    borderRadiusPx: 0,
    opacity: 1.0,
  },
  logo: {
    enabled: false,
    assetPath: null,
    position: { x: 0.04, y: 0.04 },
    widthNorm: 0.14,
    opacity: 0.9,
  },
  creditPanel: {
    enabled: true,
    text: "via @CreatorHandle",
    subtext: null,
    box: { x: 0.26, y: 0.92, width: 0.48, height: 0.045 },
    backgroundColor: "#000000CC",
    textColor: "#FFFFFF",
    accentColor: "#FFFFFF",
    borderRadiusPx: 10,
    opacity: 0.95,
  },
  captions: {
    enabled: true,
    fontName: "Arial",
    fontSizePx: 54,
    primaryColor: "#FFFFFF",
    highlightColor: "#FACC15",
    outlineColor: "#000000",
    outlineWidthPx: 4,
    shadowDepthPx: 2,
    verticalPosNorm: 0.80,
    marginHorizontalNorm: 0.08,
    uppercase: false,
    maxWordsPerLine: 4,
    animationStyle: "highlight",
    opacity: 1.0,
  },
};

export const BLURRED_BACKDROP_PRESET: CreatorPreset = {
  id: "blurred-backdrop-9x16",
  name: "Blurred Gameplay (9:16)",
  creatorWorkspaceId: null,
  templateId: "classic-streamer-9x16",
  outputAspectRatio: "9:16",
  outputResolution: { width: 1080, height: 1920 },
  targetFps: 30,
  gameplay: {
    fitMode: "blurred-gameplay",
    sourceBox: null,
    blurSigma: 28.0,
    backgroundColor: "#0A0A0E",
    opacity: 1.0,
  },
  facecam: {
    enabled: true,
    sourceBox: { x: 0.72, y: 0.04, width: 0.24, height: 0.24 },
    targetBox: { x: 0.62, y: 0.035, width: 0.34, height: 0.108 },
    aspectRatio: "16:9",
    borderWidthPx: 5,
    borderColor: "#FFFFFF",
    borderRadiusPx: 18,
    opacity: 1.0,
  },
  logo: {
    enabled: false,
    assetPath: null,
    position: { x: 0.04, y: 0.04 },
    widthNorm: 0.14,
    opacity: 0.9,
  },
  creditPanel: {
    enabled: false,
    text: "@CreatorHandle",
    subtext: "Live Highlights",
    box: { x: 0.04, y: 0.80, width: 0.46, height: 0.055 },
    backgroundColor: "#111827D9",
    textColor: "#F9FAFB",
    accentColor: "#8B5CF6",
    borderRadiusPx: 16,
    opacity: 0.95,
  },
  captions: {
    enabled: true,
    fontName: "Arial",
    fontSizePx: 58,
    primaryColor: "#FFFFFF",
    highlightColor: "#FACC15",
    outlineColor: "#000000",
    outlineWidthPx: 4,
    shadowDepthPx: 2,
    verticalPosNorm: 0.72,
    marginHorizontalNorm: 0.08,
    uppercase: false,
    maxWordsPerLine: 4,
    animationStyle: "highlight",
    opacity: 1.0,
  },
};

export const SPLIT_VERTICAL_PRESET: CreatorPreset = {
  id: "split-vertical-9x16",
  name: "Facecam Above Gameplay (9:16)",
  creatorWorkspaceId: null,
  templateId: "split-vertical-9x16",
  outputAspectRatio: "9:16",
  outputResolution: { width: 1080, height: 1920 },
  targetFps: 30,
  gameplay: {
    fitMode: "fill-crop",
    sourceBox: null,
    targetBox: { x: 0.0, y: 0.3167, width: 1.0, height: 0.6833 },
    contentFit: "cover",
    focusX: 0.5,
    focusY: 0.5,
    blurSigma: 24.0,
    eraseSourceWebcam: false,
    eraseMarginPx: 10,
    backgroundColor: "#0A0E17",
    opacity: 1.0,
  },
  facecam: {
    enabled: true,
    sourceBox: { x: 0.72, y: 0.04, width: 0.24, height: 0.24 },
    targetBox: { x: 0.0, y: 0.0, width: 1.0, height: 0.3167 },
    aspectRatio: "16:9",
    contentFit: "cover",
    borderWidthPx: 0,
    borderColor: "#FFFFFF",
    borderRadiusPx: 0,
    opacity: 1.0,
  },
  logo: {
    enabled: false,
    assetPath: null,
    position: { x: 0.04, y: 0.04 },
    widthNorm: 0.14,
    opacity: 0.9,
  },
  creditPanel: {
    enabled: false,
    text: "@CreatorHandle",
    subtext: "Live on Stream",
    box: { x: 0.04, y: 0.8, width: 0.46, height: 0.055 },
    backgroundColor: "#111827D9",
    textColor: "#F9FAFB",
    accentColor: "#8B5CF6",
    borderRadiusPx: 16,
    opacity: 0.95,
  },
  captions: {
    enabled: true,
    fontName: "Arial",
    fontSizePx: 58,
    primaryColor: "#FFFFFF",
    highlightColor: "#FACC15",
    outlineColor: "#000000",
    outlineWidthPx: 4,
    shadowDepthPx: 2,
    verticalPosNorm: 0.78,
    marginHorizontalNorm: 0.08,
    uppercase: false,
    maxWordsPerLine: 4,
    animationStyle: "highlight",
    profanityFilter: false,
    opacity: 1.0,
  },
};

export const FACECAM_BELOW_PRESET: CreatorPreset = {
  ...structuredClone(SPLIT_VERTICAL_PRESET),
  id: "facecam-below-9x16",
  name: "Facecam Below Gameplay (9:16)",
  templateId: "facecam-below-9x16",
  gameplay: {
    ...structuredClone(SPLIT_VERTICAL_PRESET.gameplay),
    targetBox: { x: 0.0, y: 0.0, width: 1.0, height: 0.6833 },
  },
  facecam: {
    ...structuredClone(SPLIT_VERTICAL_PRESET.facecam),
    targetBox: { x: 0.0, y: 0.6833, width: 1.0, height: 0.3167 },
  },
  captions: {
    ...structuredClone(SPLIT_VERTICAL_PRESET.captions),
    verticalPosNorm: 0.6,
  },
};

export const REACTION_FOCUS_PRESET: CreatorPreset = {
  ...structuredClone(SPLIT_VERTICAL_PRESET),
  id: "reaction-focus-9x16",
  name: "Reaction Focus (9:16)",
  templateId: "reaction-focus-9x16",
  gameplay: {
    ...structuredClone(SPLIT_VERTICAL_PRESET.gameplay),
    targetBox: { x: 0.0, y: 0.45, width: 1.0, height: 0.55 },
  },
  facecam: {
    ...structuredClone(SPLIT_VERTICAL_PRESET.facecam),
    targetBox: { x: 0.0, y: 0.0, width: 1.0, height: 0.45 },
    aspectRatio: "custom",
  },
  captions: {
    ...structuredClone(SPLIT_VERTICAL_PRESET.captions),
    verticalPosNorm: 0.78,
  },
};

export const WIDE_GAMEPLAY_PRESET: CreatorPreset = {
  id: "gameplay-focus-9x16",
  name: "Wide Gameplay / HUD Priority (9:16)",
  creatorWorkspaceId: null,
  templateId: "gameplay-focus-9x16",
  outputAspectRatio: "9:16",
  outputResolution: { width: 1080, height: 1920 },
  targetFps: 30,
  gameplay: {
    fitMode: "blurred-gameplay",
    sourceBox: null,
    targetBox: { x: 0.0, y: 0.25, width: 1.0, height: 0.48 },
    contentFit: "contain",
    focusX: 0.5,
    focusY: 0.5,
    blurSigma: 26.0,
    eraseSourceWebcam: false,
    eraseMarginPx: 10,
    backgroundColor: "#090D16",
    opacity: 1.0,
  },
  facecam: {
    enabled: true,
    sourceBox: { x: 0.72, y: 0.04, width: 0.24, height: 0.24 },
    targetBox: { x: 0.54, y: 0.04, width: 0.42, height: 0.133 },
    aspectRatio: "16:9",
    contentFit: "cover",
    borderWidthPx: 5,
    borderColor: "#FFFFFF",
    borderRadiusPx: 16,
    opacity: 1.0,
  },
  logo: {
    enabled: false,
    assetPath: null,
    position: { x: 0.04, y: 0.04 },
    widthNorm: 0.14,
    opacity: 0.9,
  },
  creditPanel: {
    enabled: false,
    text: "@CreatorHandle",
    subtext: "Live on Stream",
    box: { x: 0.04, y: 0.8, width: 0.46, height: 0.055 },
    backgroundColor: "#111827D9",
    textColor: "#F9FAFB",
    accentColor: "#8B5CF6",
    borderRadiusPx: 16,
    opacity: 0.95,
  },
  captions: {
    enabled: true,
    fontName: "Arial",
    fontSizePx: 56,
    primaryColor: "#FFFFFF",
    highlightColor: "#FACC15",
    outlineColor: "#000000",
    outlineWidthPx: 4,
    shadowDepthPx: 2,
    verticalPosNorm: 0.78,
    marginHorizontalNorm: 0.08,
    uppercase: false,
    maxWordsPerLine: 4,
    animationStyle: "highlight",
    profanityFilter: false,
    opacity: 1.0,
  },
};

export const GAMEPLAY_ONLY_PRESET: CreatorPreset = {
  id: "gameplay-only-9x16",
  name: "Gameplay Only (9:16)",
  creatorWorkspaceId: null,
  templateId: "gameplay-only-9x16",
  outputAspectRatio: "9:16",
  outputResolution: { width: 1080, height: 1920 },
  targetFps: 30,
  gameplay: {
    fitMode: "fill-crop",
    sourceBox: null,
    targetBox: null,
    contentFit: null,
    focusX: 0.5,
    focusY: 0.5,
    blurSigma: 24.0,
    eraseSourceWebcam: false,
    eraseMarginPx: 10,
    backgroundColor: "#0A0A0E",
    opacity: 1.0,
  },
  facecam: {
    enabled: false,
    sourceBox: { x: 0.72, y: 0.04, width: 0.24, height: 0.24 },
    targetBox: { x: 0.56, y: 0.035, width: 0.4, height: 0.127 },
    aspectRatio: "16:9",
    contentFit: "cover",
    borderWidthPx: 5,
    borderColor: "#FFFFFF",
    borderRadiusPx: 18,
    opacity: 1.0,
  },
  logo: {
    enabled: false,
    assetPath: null,
    position: { x: 0.04, y: 0.04 },
    widthNorm: 0.14,
    opacity: 0.9,
  },
  creditPanel: {
    enabled: false,
    text: "@CreatorHandle",
    subtext: "Live on Stream",
    box: { x: 0.04, y: 0.8, width: 0.46, height: 0.055 },
    backgroundColor: "#111827D9",
    textColor: "#F9FAFB",
    accentColor: "#8B5CF6",
    borderRadiusPx: 16,
    opacity: 0.95,
  },
  captions: {
    enabled: true,
    fontName: "Arial",
    fontSizePx: 58,
    primaryColor: "#FFFFFF",
    highlightColor: "#FACC15",
    outlineColor: "#000000",
    outlineWidthPx: 4,
    shadowDepthPx: 2,
    verticalPosNorm: 0.78,
    marginHorizontalNorm: 0.08,
    uppercase: false,
    maxWordsPerLine: 4,
    animationStyle: "highlight",
    profanityFilter: false,
    opacity: 1.0,
  },
};

export const CLASSIC_STREAMER_PRO_PRESET: CreatorPreset = {
  id: "classic-streamer-pro",
  name: "Classic Streamer Pro (9:16)",
  creatorWorkspaceId: null,
  templateId: "classic-streamer-pro",
  outputAspectRatio: "9:16",
  outputResolution: { width: 1080, height: 1920 },
  targetFps: 30,
  gameplay: {
    fitMode: "solid-color",
    sourceBox: null,
    targetBox: { x: 0.0, y: 0.23, width: 1.0, height: 0.54 },
    contentFit: "cover",
    focusX: 0.5,
    focusY: 0.5,
    zoom: 1.0,
    blurSigma: 24.0,
    eraseSourceWebcam: false,
    eraseMarginPx: 10,
    backgroundColor: "#000000",
    opacity: 1.0,
  },
  facecam: {
    enabled: true,
    sourceBox: { x: 0.72, y: 0.04, width: 0.24, height: 0.24 },
    targetBox: { x: 0.6074, y: 0.2417, width: 0.37, height: 0.1167 },
    aspectRatio: "source",
    contentFit: "cover",
    anchorToGameplay: true,
    marginRightPx: 24,
    marginTopPx: 22,
    aspectRatioLock: true,
    borderWidthPx: 4,
    borderColor: "#FFFFFF",
    borderRadiusPx: 0,
    opacity: 1.0,
  },
  logo: {
    enabled: false,
    assetPath: null,
    position: { x: 0.04, y: 0.04 },
    widthNorm: 0.14,
    opacity: 0.9,
  },
  creditPanel: {
    enabled: false,
    text: "@CreatorHandle",
    subtext: null,
    box: { x: 0.26, y: 0.92, width: 0.48, height: 0.045 },
    backgroundColor: "#000000CC",
    textColor: "#FFFFFF",
    accentColor: "#FFFFFF",
    borderRadiusPx: 0,
    opacity: 0.95,
  },
  captions: {
    enabled: true,
    fontName: "Arial",
    fontSizePx: 56,
    primaryColor: "#FFFFFF",
    highlightColor: "#FACC15",
    outlineColor: "#000000",
    outlineWidthPx: 4,
    shadowDepthPx: 2,
    verticalPosNorm: 0.79,
    marginHorizontalNorm: 0.08,
    uppercase: false,
    maxWordsPerLine: 4,
    animationStyle: "clean",
    profanityFilter: false,
    opacity: 1.0,
  },
};
