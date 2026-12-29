/**
 * Canonical TypeScript contracts for Cliporyx.
 * Zero external dependencies — aligned 1:1 with packages/contracts/schemas/*.json
 * and packages/contracts/python/src/osc_contracts/models.py.
 */

export type HexColor = `#${string}`;

export type TemplateId =
  | "classic-streamer-9x16"
  | "classic-streamer-pro"
  | "split-vertical-9x16"
  | "facecam-below-9x16"
  | "gameplay-focus-9x16"
  | "reaction-focus-9x16"
  | "gameplay-only-9x16";

export type OutputAspectRatio = "9:16" | "16:9" | "1:1";
export type GameplayFitMode = "fill-crop" | "blurred-gameplay" | "solid-color";
export type ContentFitMode = "cover" | "contain";
export type FacecamAspectRatio = "source" | "16:9" | "4:3" | "1:1" | "custom";
export type CaptionAnimationStyle =
  | "none"
  | "pop"
  | "highlight"
  | "clean"
  | "keyword-emphasis"
  | "active-word"
  | "bold-editorial"
  | "soft-background"
  | "minimal-subtitle"
  | "karaoke"
  | "fade"
  | "slide"
  | "bounce"
  | "underline";
export type CaptionHighlightMode = "none" | "active_color" | "keyword" | "karaoke";
export type CaptionFontWeight = "normal" | "bold";
export type CaptionAlignment = "left" | "center" | "right";
export type CaptionEasing = "linear" | "ease-out" | "ease-in-out" | "spring";
export type CaptionGlowFalloff = "smooth" | "tight" | "bloom";
export type CaptionLayerDepth = "above-facecam" | "below-facecam";
export type CaptionRegionAnchor = "canvas" | "gameplay" | "lower-matte" | "safe-area";
export type CaptionWordMotionEffect = "none" | "pop" | "fade" | "slide" | "bounce";
export type FacecamFallbackReason =
  | "none"
  | "no_facecam_detected"
  | "low_confidence"
  | "competing_clusters"
  | "manual_override"
  | "model_unavailable"
  | "edge_refined";
export type HighlightDensity = "low" | "normal" | "high";
export type EditingIntensity = "restrained" | "balanced" | "energetic";
export type DirectorProvider = "local-deterministic" | "gemini-api" | "openai-compatible";
export type PlatformSafeProfile =
  | "generic-1x1"
  | "generic-9x16"
  | "youtube-shorts"
  | "tiktok"
  | "instagram-reels"
  | "facebook-reels"
  | "universal-9x16";
export type HighlightContentState =
  | "gameplay"
  | "obs_interface"
  | "desktop_ui"
  | "menu_screen"
  | "loading_or_black"
  | "afk_static"
  | "transition"
  | "redundant"
  | "mixed";
export type HighlightReviewFlag =
  | "obs_or_desktop_ui"
  | "menu_or_static_screen"
  | "loading_or_black"
  | "low_activity_afk"
  | "redundant_footage"
  | "verify_boundary"
  | "manual_override_available";
export type CueTimeBase = "clip" | "source";
export type EncoderChoice = "auto" | "h264_nvenc" | "libx264";
export type EncoderPresetSpeed = "fast" | "medium" | "slow";
export type JobStage =
  | "probing"
  | "preparing"
  | "rendering"
  | "verifying"
  | "completed"
  | "failed";

export type ClipSourcePlatform =
  | "local"
  | "youtube"
  | "twitch"
  | "kick"
  | "studio"
  | "desktop"
  | "mcp"
  | "manual";

export type ClipRequestStatus =
  | "NEW_REQUEST"
  | "QUEUED"
  | "PROCESSING"
  | "READY_FOR_REVIEW"
  | "APPROVED"
  | "DELIVERED";

export type ApprovalStatus =
  | "PENDING"
  | "CHANGES_REQUESTED"
  | "APPROVED"
  | "REJECTED";

export interface NormalizedPoint {
  x: number;
  y: number;
}

export interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Resolution {
  width: number;
  height: number;
}

export interface GameplaySpec {
  fitMode: GameplayFitMode;
  sourceBox?: NormalizedRect | null;
  targetBox?: NormalizedRect | null;
  contentFit?: ContentFitMode | null;
  focusX?: number;
  focusY?: number;
  zoom?: number;
  blurSigma: number;
  eraseSourceWebcam?: boolean;
  eraseMarginPx?: number;
  backgroundColor: HexColor;
  opacity: number;
}

export interface FacecamSpec {
  enabled: boolean;
  sourceBox?: NormalizedRect | null;
  targetBox: NormalizedRect;
  aspectRatio: FacecamAspectRatio;
  contentFit?: ContentFitMode;
  anchorToGameplay?: boolean;
  marginRightPx?: number | null;
  marginTopPx?: number | null;
  aspectRatioLock?: boolean;
  borderWidthPx: number;
  borderColor: HexColor;
  borderRadiusPx: number;
  opacity: number;
}

export interface LogoSpec {
  enabled: boolean;
  assetPath?: string | null;
  position: NormalizedPoint;
  widthNorm: number;
  opacity: number;
}

export interface CreditPanelSpec {
  enabled: boolean;
  text: string;
  subtext?: string | null;
  box: NormalizedRect;
  backgroundColor: HexColor;
  textColor: HexColor;
  accentColor: HexColor;
  borderRadiusPx: number;
  opacity: number;
}

export interface CaptionBoxSpec {
  enabled: boolean;
  color: HexColor;
  opacity: number;
  paddingPx: number;
  borderRadiusPx?: number;
  borderWidthPx?: number;
  borderColor?: HexColor;
}

export interface CaptionGradientSpec {
  enabled: boolean;
  startColor: HexColor;
  endColor: HexColor;
  angleDeg: number;
}

export interface CaptionShadowSpec {
  enabled: boolean;
  color: HexColor;
  offsetX: number;
  offsetY: number;
  blurRadius: number;
  spreadPx: number;
  opacity: number;
}

export interface CaptionGlowSpec {
  enabled: boolean;
  color: HexColor;
  radiusPx: number;
  intensity: number;
  falloff: CaptionGlowFalloff;
  bloomLayers: number;
  innerGlow: boolean;
}

export interface CaptionUnderlineSpec {
  enabled: boolean;
  animated: boolean;
  color: HexColor;
  thicknessPx: number;
}

export interface CaptionOverlaySpec {
  enabled: boolean;
  fontName: string;
  fontSizePx: number;
  primaryColor: HexColor;
  highlightColor: HexColor;
  outlineColor: HexColor;
  outlineWidthPx: number;
  shadowDepthPx: number;
  verticalPosNorm: number;
  marginHorizontalNorm: number;
  uppercase: boolean;
  maxWordsPerLine: number;
  maxCharsPerCue?: number;
  maxPauseSeconds?: number;
  breakOnSentenceEnd?: boolean;
  cueHoldMs?: number;
  fontWeight?: CaptionFontWeight;
  activePopPercent?: number;
  highlightMode?: CaptionHighlightMode | null;
  box?: CaptionBoxSpec;
  presetId?: string | null;
  letterSpacingPx?: number;
  lineHeight?: number;
  alignment?: CaptionAlignment;
  positionXNorm?: number;
  regionAnchor?: CaptionRegionAnchor | null;
  regionOffsetY?: number;
  layerDepth?: CaptionLayerDepth;
  rotationDeg?: number;
  scale?: number;
  easing?: CaptionEasing;
  innerOutlineWidthPx?: number;
  innerOutlineColor?: HexColor;
  gradient?: CaptionGradientSpec;
  shadow?: CaptionShadowSpec;
  glow?: CaptionGlowSpec;
  underline?: CaptionUnderlineSpec;
  animationStyle: CaptionAnimationStyle;
  profanityFilter?: boolean;
  opacity: number;
}

export interface CreatorPreset {
  id: string;
  name: string;
  creatorWorkspaceId?: string | null;
  templateId: TemplateId;
  outputAspectRatio: OutputAspectRatio;
  outputResolution: Resolution;
  targetFps: number;
  gameplay: GameplaySpec;
  facecam: FacecamSpec;
  logo: LogoSpec;
  creditPanel: CreditPanelSpec;
  captions: CaptionOverlaySpec;
}

export interface CaptionKeyframe {
  timeNorm: number;
  opacity?: number | null;
  scale?: number | null;
  offsetY?: number | null;
}

export interface CaptionWord {
  startSeconds: number;
  endSeconds: number;
  word: string;
  color?: HexColor | null;
  fontSizeScale?: number | null;
  opacity?: number | null;
  emphasis?: boolean | null;
  underline?: boolean | null;
  motionEffect?: CaptionWordMotionEffect | null;
  keyframes?: CaptionKeyframe[];
}

export interface CaptionCue {
  startSeconds: number;
  endSeconds: number;
  text: string;
  emphasisWords?: number[];
  presetId?: string | null;
  colorOverride?: HexColor | null;
  confidence?: number | null;
  needsReview?: boolean;
  reviewReason?: string | null;
  words?: CaptionWord[];
}

export interface EncodingSpec {
  encoder: EncoderChoice;
  preset: EncoderPresetSpeed;
  crf: number;
  audioBitrateKbps: number;
  audioSampleRateHz: 44100 | 48000;
}

export interface ClipJobMetadata {
  requestId?: string | null;
  creatorWorkspaceId?: string | null;
  title?: string | null;
}

export interface KeepSegment {
  startSeconds: number;
  endSeconds: number;
  reason: string;
  transitionOut: "none" | "fade" | "crossfade";
  transitionDurationSeconds: number;
  confidence?: number;
}

export interface ZoomEvent {
  startSeconds: number;
  endSeconds: number;
  target: "gameplay" | "facecam";
  scale: number;
  anchorX: number;
  anchorY: number;
  easing: "linear" | "ease-in-out" | "spring";
  reason: string;
  confidence?: number;
  evidence?: string;
}

export interface SfxEvent {
  timeSeconds: number;
  kind: "whoosh" | "pop" | "riser" | "impact";
  label: string;
  volumeDb: number;
  reason: string;
}

export interface SpeedSegment {
  startSeconds: number;
  endSeconds: number;
  rate: number;
  reason: string;
}

export interface ColorGradeSpec {
  enabled: boolean;
  brightness: number;
  contrast: number;
  saturation: number;
  gamma: number;
}

export interface AudioTreatmentSpec {
  normalizeLoudness: boolean;
  targetLufs: number;
  musicTrackPath: string | null;
  musicVolumeDb: number;
  duckMusicUnderSpeech: boolean;
}

export interface DirectorRecommendation {
  providerUsed: DirectorProvider;
  modelUsed: string;
  externalTransferAllowed: boolean;
  intensity: EditingIntensity;
  recommendedTemplateId: TemplateId;
  recommendedCaptionPresetId: string;
  recommendedCaptionVerticalPosNorm: number;
  emphasisWordIndicesByCue: Record<string, number[]>;
  rationale: string;
  fallbackReason: string | null;
  capabilityMode?: "local-deterministic-av" | "text-and-metadata-only" | "sampled-frame-multimodal";
  hudProtectionApplied?: boolean;
  hudProtectionNotes?: string;
  requestedModel?: string | null;
  reportedModel?: string | null;
  reportedProvider?: string | null;
  routingStrategy?: string | null;
  circuitState?: string | null;
  cacheHit?: boolean;
  attemptsMade?: number;
}

export interface EditPlan {
  policyVersion?: string;
  policyEvidence?: string[];
  sourceAttribution?: "source-baked" | "cliporyx-generated" | "mixed" | "unverified";
  userOverrides?: string[];
  reactionBackground?: "context" | "blurred-camera";
  schemaVersion: "1.0.0";
  intensity: EditingIntensity;
  removeDeadSpace: boolean;
  keepSegments: KeepSegment[];
  zoomEvents: ZoomEvent[];
  speedSegments: SpeedSegment[];
  protectedHudRegions?: NormalizedRect[];
  sfxEvents?: SfxEvent[];
  colorGrade: ColorGradeSpec;
  audio: AudioTreatmentSpec;
  recommendation: DirectorRecommendation;
}

export interface VisualQCFinding {
  checkId: string;
  severity: "pass" | "warn" | "fail";
  message: string;
  autoFixable: boolean;
  autoFixApplied: boolean;
  metricValue?: number | null;
}

export interface VisualQCReport {
  profile: PlatformSafeProfile;
  passed: boolean;
  needsHumanReview: boolean;
  autoCorrectionsApplied: string[];
  metrics: Record<string, number | boolean | string>;
  findings: VisualQCFinding[];
  recompressionReport?: Record<string, number | boolean | string> | null;
}

export interface ClipJobSpec {
  schemaVersion: "1.0.0";
  jobId: string;
  inputPath: string;
  outputPath: string;
  startSeconds: number;
  endSeconds?: number | null;
  preset: CreatorPreset;
  cueTimeBase: CueTimeBase;
  captionCues: CaptionCue[];
  editPlan?: EditPlan | null;
  encoding: EncodingSpec;
  metadata?: ClipJobMetadata | null;
}

export interface VideoStreamInfo {
  index: number;
  codecName: string;
  width: number;
  height: number;
  pixFmt?: string | null;
  avgFps: number;
  rFps: number;
}

export interface AudioStreamInfo {
  index: number;
  codecName: string;
  sampleRateHz: number;
  channels: number;
}

export interface MediaProbeResult {
  path: string;
  formatName: string;
  durationSeconds: number;
  sizeBytes: number;
  bitRateBps?: number | null;
  hasVideo: boolean;
  hasAudio: boolean;
  isVariableFrameRate: boolean;
  videoStreams: VideoStreamInfo[];
  audioStreams: AudioStreamInfo[];
}

export interface RequesterInfo {
  id?: string | null;
  displayName?: string | null;
  role?: string | null;
}

export interface ClipRequest {
  requestId: string;
  sourcePlatform: ClipSourcePlatform;
  sourceRef: string;
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  requester?: RequesterInfo | null;
  creatorWorkspaceId: string;
  presetId: string;
  status: ClipRequestStatus;
  outputLocation?: string | null;
  approvalStatus: ApprovalStatus;
  assignedEditorId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface JobProgressEvent {
  jobId: string;
  stage: JobStage;
  percent: number;
  message: string;
  outputPath?: string | null;
  errorCode?: string | null;
}

export interface HighlightSignalBreakdown {
  audioEnergyZ: number;
  speechDensity: number;
  reactionScore: number;
  sceneChangeDensity: number;
}

export interface HighlightCandidate {
  rank: number;
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  peakSeconds: number;
  heuristicScore: number;
  signals: HighlightSignalBreakdown;
  signalContributions?: Record<string, number>;
  contentState?: HighlightContentState;
  contentStateConfidence?: number;
  reviewFlags?: HighlightReviewFlag[];
  reasons: string[];
  category?: string;
  hookAssessment?: string;
  payoffAssessment?: string;
  rejectionRisks?: string[];
  selectionReason?: string;
  semanticProvider?: string | null;
  semanticModel?: string | null;
  disclaimer: string;
}

export interface HighlightSuggestionResult {
  mediaPath: string;
  sourceDurationSeconds: number;
  analysisMs: number;
  targetDurationSeconds: number;
  minDurationSeconds: number;
  maxDurationSeconds: number;
  density?: HighlightDensity;
  dedupeIou?: number;
  flaggedCount?: number;
  candidates: HighlightCandidate[];
  diagnostics: string[];
}

export interface TranscriptWord {
  startSeconds: number;
  endSeconds: number;
  word: string;
  probability: number;
}

export interface TranscriptResult {
  language: string;
  languageProbability: number;
  displayLanguage: "English" | "Hindi" | "Hinglish" | "none";
  hinglishApplied: boolean;
  backendUsed: string;
  modelName: string;
  durationSeconds: number;
  transcriptionMs: number;
  words: TranscriptWord[];
  cues: CaptionCue[];
  noSpeechReason?: string | null;
  diagnostics: string[];
}

export interface SuggestedComposition {
  facecamEnabled?: boolean | null;
  recommendedPresetId: string;
  recommendedGameplaySourceBox?: NormalizedRect | null;
  recommendedFacecamAspect?: FacecamAspectRatio | null;
  notes: string;
}

export interface FacecamDetectionResult {
  status: "detected" | "not_detected" | "uncertain";
  confidence: number;
  sourceBox?: NormalizedRect | null;
  sourcePixels?: { x: number; y: number; width: number; height: number } | null;
  naturalAspectRatio?: number | null;
  placement?: string | null;
  sampleTimestamps: number[];
  clusterFramesMatched: number;
  sampleCount: number;
  modelAvailable: boolean;
  analysisMs: number;
  reason: string;
  fallbackReason?: FacecamFallbackReason;
  edgeScore?: number | null;
  streamCacheUsed?: boolean;
  suggestedComposition: SuggestedComposition;
}

export const DEFAULT_CLASSIC_STREAMER_PRESET: CreatorPreset = {
  id: "classic-streamer-9x16",
  name: "Classic Streamer (9:16)",
  creatorWorkspaceId: null,
  templateId: "classic-streamer-9x16",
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
    zoom: 1.0,
    blurSigma: 24.0,
    eraseSourceWebcam: false,
    eraseMarginPx: 10,
    backgroundColor: "#0A0A0E",
    opacity: 1.0,
  },
  facecam: {
    enabled: true,
    sourceBox: { x: 0.72, y: 0.04, width: 0.24, height: 0.24 },
    targetBox: { x: 0.56, y: 0.035, width: 0.4, height: 0.127 },
    aspectRatio: "16:9",
    contentFit: "cover",
    anchorToGameplay: false,
    marginRightPx: null,
    marginTopPx: null,
    aspectRatioLock: true,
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
    maxCharsPerCue: 28,
    maxPauseSeconds: 0.6,
    breakOnSentenceEnd: true,
    cueHoldMs: 150,
    fontWeight: "bold",
    activePopPercent: 0,
    highlightMode: null,
    box: {
      enabled: false,
      color: "#0F172AE0",
      opacity: 0.88,
      paddingPx: 16,
      borderRadiusPx: 12,
      borderWidthPx: 0,
      borderColor: "#FFFFFF",
    },
    presetId: null,
    letterSpacingPx: 0.0,
    lineHeight: 1.15,
    alignment: "center",
    positionXNorm: 0.5,
    regionAnchor: "canvas",
    regionOffsetY: 0.0,
    layerDepth: "above-facecam",
    rotationDeg: 0.0,
    scale: 1.0,
    easing: "ease-out",
    innerOutlineWidthPx: 0,
    innerOutlineColor: "#FFFFFF",
    gradient: {
      enabled: false,
      startColor: "#FFFFFF",
      endColor: "#A855F7",
      angleDeg: 90.0,
    },
    shadow: {
      enabled: true,
      color: "#000000",
      offsetX: 0,
      offsetY: 2,
      blurRadius: 4,
      spreadPx: 0,
      opacity: 0.75,
    },
    glow: {
      enabled: false,
      color: "#A855F7",
      radiusPx: 10,
      intensity: 0.8,
      falloff: "smooth",
      bloomLayers: 2,
      innerGlow: false,
    },
    underline: {
      enabled: false,
      animated: false,
      color: "#38BDF8",
      thicknessPx: 5,
    },
    animationStyle: "highlight",
    profanityFilter: false,
    opacity: 1.0,
  },
};

const HEX_COLOR_RE = /^#([0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/;

export function isValidHexColor(value: string): value is HexColor {
  return HEX_COLOR_RE.test(value);
}

export function validateNormalizedRect(rect: NormalizedRect, label: string): string[] {
  const errors: string[] = [];
  if (rect.x < 0 || rect.x > 1) errors.push(`${label}.x must be in [0, 1]`);
  if (rect.y < 0 || rect.y > 1) errors.push(`${label}.y must be in [0, 1]`);
  if (rect.width <= 0 || rect.width > 1) errors.push(`${label}.width must be in (0, 1]`);
  if (rect.height <= 0 || rect.height > 1) errors.push(`${label}.height must be in (0, 1]`);
  if (rect.x + rect.width > 1.0001) errors.push(`${label}.x + width must not exceed 1.0`);
  if (rect.y + rect.height > 1.0001) errors.push(`${label}.y + height must not exceed 1.0`);
  return errors;
}

export function validateClipJobSpecShape(spec: ClipJobSpec): string[] {
  const errors: string[] = [];
  if (spec.schemaVersion !== "1.0.0") errors.push("schemaVersion must be '1.0.0'");
  if (!spec.jobId) errors.push("jobId is required");
  if (!spec.inputPath) errors.push("inputPath is required");
  if (!spec.outputPath) errors.push("outputPath is required");
  if (spec.startSeconds < 0) errors.push("startSeconds must be >= 0");
  if (spec.endSeconds != null && spec.endSeconds <= spec.startSeconds) {
    errors.push("endSeconds must be greater than startSeconds");
  }
  errors.push(...validateNormalizedRect(spec.preset.facecam.targetBox, "preset.facecam.targetBox"));
  if (spec.preset.facecam.sourceBox) {
    errors.push(...validateNormalizedRect(spec.preset.facecam.sourceBox, "preset.facecam.sourceBox"));
  }
  errors.push(...validateNormalizedRect(spec.preset.creditPanel.box, "preset.creditPanel.box"));
  if (!isValidHexColor(spec.preset.facecam.borderColor)) {
    errors.push("preset.facecam.borderColor must be a valid hex color");
  }
  return errors;
}
export { CAPTION_PRESET_LIBRARY, type CaptionPresetItem } from "./caption-presets.ts";
