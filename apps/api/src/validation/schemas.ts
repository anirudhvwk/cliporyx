import { z } from "zod";
import type { HexColor } from "@open-stream-clipper/contracts";

export const HexColorSchema = z
  .string()
  .regex(/^#([0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/, "Must be a valid #RRGGBB or #RRGGBBAA hex color")
  .transform((val) => val as HexColor);

export const NormalizedPointSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});

export const NormalizedRectSchema = z
  .object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().gt(0).max(1),
    height: z.number().gt(0).max(1),
  })
  .superRefine((rect, ctx) => {
    if (rect.x + rect.width > 1.0001) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "x + width must not exceed 1.0",
      });
    }
    if (rect.y + rect.height > 1.0001) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "y + height must not exceed 1.0",
      });
    }
  });

export const ResolutionSchema = z.object({
  width: z.number().int().min(128).max(3840),
  height: z.number().int().min(128).max(3840),
});

export const CreatorPresetSpecSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  creatorWorkspaceId: z.string().min(1).nullable().optional(),
  templateId: z.enum([
    "classic-streamer-9x16",
    "classic-streamer-pro",
    "split-vertical-9x16",
    "facecam-below-9x16",
    "gameplay-focus-9x16",
    "reaction-focus-9x16",
    "gameplay-only-9x16",
  ]),
  outputAspectRatio: z.enum(["9:16", "16:9", "1:1"]),
  outputResolution: ResolutionSchema,
  targetFps: z.number().int().min(15).max(120),
  gameplay: z.object({
    fitMode: z.enum(["fill-crop", "blurred-gameplay", "solid-color"]),
    sourceBox: NormalizedRectSchema.nullable().optional(),
    targetBox: NormalizedRectSchema.nullable().optional(),
    contentFit: z.enum(["cover", "contain"]).nullable().optional(),
    focusX: z.number().min(0).max(1).default(0.5),
    focusY: z.number().min(0).max(1).default(0.5),
    zoom: z.number().min(1).max(2.5).default(1.0),
    blurSigma: z.number().min(1).max(80),
    eraseSourceWebcam: z.boolean().default(false),
    eraseMarginPx: z.number().int().min(0).max(40).default(10),
    backgroundColor: HexColorSchema,
    opacity: z.number().min(0).max(1),
  }),
  facecam: z.object({
    enabled: z.boolean(),
    sourceBox: NormalizedRectSchema.nullable().optional(),
    targetBox: NormalizedRectSchema,
    aspectRatio: z.enum(["source", "16:9", "4:3", "1:1", "custom"]),
    contentFit: z.enum(["cover", "contain"]).default("cover"),
    anchorToGameplay: z.boolean().default(false),
    marginRightPx: z.number().int().min(0).max(240).nullable().optional(),
    marginTopPx: z.number().int().min(0).max(240).nullable().optional(),
    aspectRatioLock: z.boolean().default(true),
    borderWidthPx: z.number().int().min(0).max(32),
    borderColor: HexColorSchema,
    borderRadiusPx: z.number().int().min(0).max(120),
    opacity: z.number().min(0).max(1),
  }),
  logo: z.object({
    enabled: z.boolean(),
    assetPath: z.string().nullable().optional(),
    position: NormalizedPointSchema,
    widthNorm: z.number().gt(0).max(0.8),
    opacity: z.number().min(0).max(1),
  }),
  creditPanel: z.object({
    enabled: z.boolean(),
    text: z.string().max(80),
    subtext: z.string().max(80).nullable().optional(),
    box: NormalizedRectSchema,
    backgroundColor: HexColorSchema,
    textColor: HexColorSchema,
    accentColor: HexColorSchema,
    borderRadiusPx: z.number().int().min(0).max(64),
    opacity: z.number().min(0).max(1),
  }),
  captions: z.object({
    enabled: z.boolean(),
    fontName: z.string().min(1),
    fontSizePx: z.number().int().min(16).max(160),
    primaryColor: HexColorSchema,
    highlightColor: HexColorSchema,
    outlineColor: HexColorSchema,
    outlineWidthPx: z.number().int().min(0).max(16),
    shadowDepthPx: z.number().int().min(0).max(16),
    verticalPosNorm: z.number().min(0.05).max(0.95),
    marginHorizontalNorm: z.number().min(0).max(0.35),
    uppercase: z.boolean(),
    maxWordsPerLine: z.number().int().min(1).max(12),
    maxCharsPerCue: z.number().int().min(8).max(80).default(28),
    maxPauseSeconds: z.number().min(0.1).max(3.0).default(0.6),
    breakOnSentenceEnd: z.boolean().default(true),
    cueHoldMs: z.number().int().min(0).max(1500).default(150),
    fontWeight: z.enum(["normal", "bold"]).default("bold"),
    activePopPercent: z.number().int().min(0).max(35).default(0),
    highlightMode: z.enum(["none", "active_color", "keyword", "karaoke"]).nullable().optional(),
    box: z
      .object({
        enabled: z.boolean().default(false),
        color: HexColorSchema.default("#0F172AE0"),
        opacity: z.number().min(0).max(1).default(0.88),
        paddingPx: z.number().int().min(0).max(40).default(16),
        borderRadiusPx: z.number().int().min(0).max(48).default(12),
        borderWidthPx: z.number().int().min(0).max(8).default(0),
        borderColor: HexColorSchema.default("#FFFFFF"),
      })
      .default({
        enabled: false,
        color: "#0F172AE0" as HexColor,
        opacity: 0.88,
        paddingPx: 16,
        borderRadiusPx: 12,
        borderWidthPx: 0,
        borderColor: "#FFFFFF" as HexColor,
      }),
    presetId: z.string().nullable().optional(),
    letterSpacingPx: z.number().min(-4).max(24).default(0),
    lineHeight: z.number().min(0.85).max(2.0).default(1.15),
    alignment: z.enum(["left", "center", "right"]).default("center"),
    positionXNorm: z.number().min(0.05).max(0.95).default(0.5),
    regionAnchor: z.enum(["canvas", "gameplay", "lower-matte", "safe-area"]).nullable().optional(),
    regionOffsetY: z.number().min(-0.5).max(0.5).default(0),
    layerDepth: z.enum(["above-facecam", "below-facecam"]).default("above-facecam"),
    rotationDeg: z.number().min(-45).max(45).default(0),
    scale: z.number().min(0.5).max(2.0).default(1.0),
    easing: z.enum(["linear", "ease-out", "ease-in-out", "spring"]).default("ease-out"),
    innerOutlineWidthPx: z.number().int().min(0).max(8).default(0),
    innerOutlineColor: HexColorSchema.default("#FFFFFF"),
    gradient: z
      .object({
        enabled: z.boolean().default(false),
        startColor: HexColorSchema.default("#FFFFFF"),
        endColor: HexColorSchema.default("#A855F7"),
        angleDeg: z.number().min(0).max(360).default(90),
      })
      .optional(),
    shadow: z
      .object({
        enabled: z.boolean().default(true),
        color: HexColorSchema.default("#000000"),
        offsetX: z.number().int().min(-24).max(24).default(0),
        offsetY: z.number().int().min(-24).max(24).default(2),
        blurRadius: z.number().int().min(0).max(32).default(4),
        spreadPx: z.number().int().min(0).max(16).default(0),
        opacity: z.number().min(0).max(1).default(0.75),
      })
      .optional(),
    glow: z
      .object({
        enabled: z.boolean().default(false),
        color: HexColorSchema.default("#A855F7"),
        radiusPx: z.number().int().min(0).max(40).default(10),
        intensity: z.number().min(0).max(2).default(0.8),
        falloff: z.enum(["smooth", "tight", "bloom"]).default("smooth"),
        bloomLayers: z.number().int().min(1).max(3).default(2),
        innerGlow: z.boolean().default(false),
      })
      .optional(),
    underline: z
      .object({
        enabled: z.boolean().default(false),
        animated: z.boolean().default(false),
        color: HexColorSchema.default("#38BDF8"),
        thicknessPx: z.number().int().min(1).max(12).default(5),
      })
      .optional(),
    animationStyle: z.enum([
      "none",
      "pop",
      "highlight",
      "clean",
      "keyword-emphasis",
      "active-word",
      "bold-editorial",
      "soft-background",
      "minimal-subtitle",
      "karaoke",
      "fade",
      "slide",
      "bounce",
      "underline",
    ]),
    profanityFilter: z.boolean().default(false),
    opacity: z.number().min(0).max(1),
  }),
});

export const CreatorBrandingSchema = z.object({
  creditText: z.string().max(80),
  creditSubtext: z.string().max(80).nullable().optional(),
  accentColor: HexColorSchema,
  facecamBorderColor: HexColorSchema,
  facecamBorderWidthPx: z.number().int().min(0).max(32),
  defaultFacecamSourceBox: NormalizedRectSchema.nullable().optional(),
  captionPrimaryColor: HexColorSchema,
  captionHighlightColor: HexColorSchema,
});

export const CreateCreatorSchema = z.object({
  name: z.string().trim().min(1).max(80),
  handle: z.string().trim().min(1).max(60),
  platform: z.enum(["twitch", "youtube", "kick", "multi"]).default("twitch"),
  bio: z.string().max(400).default(""),
  defaultPresetId: z.string().min(1).nullable().optional(),
  branding: CreatorBrandingSchema.optional(),
});

export const UpdateCreatorSchema = CreateCreatorSchema.partial();

export const CreatePresetSchema = z.object({
  name: z.string().trim().min(1).max(80),
  creatorWorkspaceId: z.string().min(1).nullable().optional(),
  spec: CreatorPresetSpecSchema.omit({ id: true }).extend({ id: z.string().min(1).optional() }),
});

export const UpdatePresetSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  creatorWorkspaceId: z.string().min(1).nullable().optional(),
  spec: CreatorPresetSpecSchema,
});

export const CaptionKeyframeSchema = z.object({
  timeNorm: z.number().min(0).max(1),
  opacity: z.number().min(0).max(1).nullable().optional(),
  scale: z.number().min(0.5).max(2.5).nullable().optional(),
  offsetY: z.number().min(-120).max(120).nullable().optional(),
});

export const CaptionWordSchema = z
  .object({
    startSeconds: z.number().min(0),
    endSeconds: z.number().min(0),
    word: z.string().min(1),
    color: HexColorSchema.nullable().optional(),
    fontSizeScale: z.number().min(0.5).max(2.5).nullable().optional(),
    opacity: z.number().min(0).max(1).nullable().optional(),
    emphasis: z.boolean().nullable().optional(),
    underline: z.boolean().nullable().optional(),
    motionEffect: z.enum(["none", "pop", "fade", "slide", "bounce"]).nullable().optional(),
    keyframes: z.array(CaptionKeyframeSchema).optional(),
  })
  .refine((w) => w.endSeconds >= w.startSeconds, {
    message: "CaptionWord endSeconds must be >= startSeconds",
  });

export const CaptionCueSchema = z
  .object({
    startSeconds: z.number().min(0),
    endSeconds: z.number().min(0),
    text: z.string(),
    emphasisWords: z.array(z.number().int().min(0)).optional(),
    presetId: z.string().nullable().optional(),
    colorOverride: HexColorSchema.nullable().optional(),
    confidence: z.number().min(0).max(1).nullable().optional(),
    needsReview: z.boolean().optional(),
    reviewReason: z.string().nullable().optional(),
    words: z.array(CaptionWordSchema).optional(),
  })
  .refine((c) => c.endSeconds >= c.startSeconds, {
    message: "CaptionCue endSeconds must be >= startSeconds",
  });

export const CreateClipRequestSchema = z
  .object({
    sourcePlatform: z
      .enum(["local", "youtube", "twitch", "kick", "studio", "desktop", "mcp", "manual"])
      .default("local"),
    sourceMediaId: z.string().min(1).nullable().optional(),
    sourceLabel: z.string().trim().min(1).max(200).optional(),
    title: z.string().trim().min(1).max(160),
    startSeconds: z.number().min(0),
    endSeconds: z.number().gt(0),
    requesterName: z.string().trim().max(80).nullable().optional(),
    creatorWorkspaceId: z.string().min(1),
    presetId: z.string().min(1),
    presetOverride: CreatorPresetSpecSchema.nullable().optional(),
    captionCues: z.array(CaptionCueSchema).default([]),
  })
  .refine((req) => req.endSeconds > req.startSeconds, {
    message: "endSeconds must be greater than startSeconds",
  });

export const UpdateClipRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(160).optional(),
    sourceMediaId: z.string().min(1).nullable().optional(),
    sourceLabel: z.string().trim().min(1).max(200).optional(),
    startSeconds: z.number().min(0).optional(),
    endSeconds: z.number().gt(0).optional(),
    presetId: z.string().min(1).optional(),
    presetOverride: CreatorPresetSpecSchema.nullable().optional(),
    captionCues: z.array(CaptionCueSchema).optional(),
  })
  .refine(
    (req) =>
      req.startSeconds === undefined ||
      req.endSeconds === undefined ||
      req.endSeconds > req.startSeconds,
    { message: "endSeconds must be greater than startSeconds" },
  );

export const RenderRequestBodySchema = z
  .object({
    presetOverride: CreatorPresetSpecSchema.nullable().optional(),
    captionCues: z.array(CaptionCueSchema).optional(),
    startSeconds: z.number().min(0).optional(),
    endSeconds: z.number().gt(0).optional(),
    encoder: z.enum(["auto", "h264_nvenc", "libx264"]).optional(),
  })
  .optional();

export const ReviewDecisionBodySchema = z.object({
  note: z.string().trim().max(500).optional(),
});

export const UpdateSettingsSchema = z.object({
  outputDir: z.string().trim().min(1).optional(),
  allowedSourceDirs: z.array(z.string().trim().min(1)).optional(),
  preferredEncoder: z.enum(["auto", "h264_nvenc", "libx264"]).optional(),
  defaultTargetFps: z.number().int().min(15).max(120).optional(),
});

export const ProbeMediaBodySchema = z.object({
  sourceId: z.string().min(1),
});

export const RegisterLocalMediaBodySchema = z.object({
  filePath: z.string().trim().min(1),
});

export const ImportUrlMediaBodySchema = z.object({
  url: z.string().trim().url().max(1024),
  rightsConfirmed: z.boolean(),
  title: z.string().trim().min(1).max(120).optional(),
});

export const EditPlanSchema = z.object({
  policyVersion: z.string().default("1.0.0"),
  policyEvidence: z.array(z.string().max(500)).default([]),
  sourceAttribution: z.enum(["source-baked", "cliporyx-generated", "mixed", "unverified"]).default("unverified"),
  userOverrides: z.array(z.string().max(500)).default([]),
  reactionBackground: z.enum(["context", "blurred-camera"]).optional(),
  schemaVersion: z.literal("1.0.0").default("1.0.0"),
  intensity: z.enum(["restrained", "balanced", "energetic"]),
  removeDeadSpace: z.boolean(),
  keepSegments: z.array(
    z.object({
      startSeconds: z.number().min(0),
      endSeconds: z.number().gt(0),
      reason: z.string().max(160),
      transitionOut: z.enum(["none", "fade", "crossfade"]),
      transitionDurationSeconds: z.number().min(0).max(0.6),
      confidence: z.number().min(0).max(1).optional(),
    }),
  ),
  zoomEvents: z.array(
    z.object({
      startSeconds: z.number().min(0),
      endSeconds: z.number().gt(0),
      target: z.enum(["gameplay", "facecam"]),
      scale: z.number().min(1.0).max(1.5),
      anchorX: z.number().min(0).max(1),
      anchorY: z.number().min(0).max(1),
      easing: z.enum(["linear", "ease-in-out", "spring"]),
      reason: z.string().max(160),
      confidence: z.number().min(0).max(1).optional(),
      evidence: z.string().max(400).optional(),
    }),
  ),
  speedSegments: z.array(
    z.object({
      startSeconds: z.number().min(0),
      endSeconds: z.number().gt(0),
      rate: z.number().min(0.65).max(1.5),
      reason: z.string().max(160),
    }),
  ),
  protectedHudRegions: z.array(NormalizedRectSchema).optional(),
  sfxEvents: z
    .array(
      z.object({
        timeSeconds: z.number().min(0),
        kind: z.enum(["whoosh", "pop", "riser", "impact"]),
        label: z.string().max(120),
        volumeDb: z.number().min(-36).max(0),
        reason: z.string().max(160),
      }),
    )
    .optional(),
  colorGrade: z.object({
    enabled: z.boolean(),
    brightness: z.number().min(-0.3).max(0.3),
    contrast: z.number().min(0.7).max(1.5),
    saturation: z.number().min(0.5).max(1.6),
    gamma: z.number().min(0.7).max(1.5),
  }),
  audio: z.object({
    normalizeLoudness: z.boolean(),
    targetLufs: z.number().min(-24).max(-9),
    musicTrackPath: z.string().min(1).nullable(),
    musicVolumeDb: z.number().min(-36).max(0),
    duckMusicUnderSpeech: z.boolean(),
  }),
  recommendation: z.object({
    providerUsed: z.enum(["local-deterministic", "gemini-api", "openai-compatible"]),
    modelUsed: z.string().min(1).max(120),
    externalTransferAllowed: z.boolean(),
    intensity: z.enum(["restrained", "balanced", "energetic"]),
    recommendedTemplateId: z.string().min(1).max(80),
    recommendedCaptionPresetId: z.string().min(1).max(80),
    recommendedCaptionVerticalPosNorm: z.number().min(0.1).max(0.92),
    emphasisWordIndicesByCue: z.record(z.string(), z.array(z.number().int().min(0))),
    rationale: z.string().max(800),
    fallbackReason: z.string().max(240).nullable(),
    capabilityMode: z.enum(["local-deterministic-av", "text-and-metadata-only", "sampled-frame-multimodal"]).optional(),
    hudProtectionApplied: z.boolean().optional(),
    hudProtectionNotes: z.string().max(300).optional(),
    requestedModel: z.string().max(120).nullable().optional(),
    reportedModel: z.string().max(120).nullable().optional(),
    reportedProvider: z.string().max(120).nullable().optional(),
    routingStrategy: z.string().max(120).nullable().optional(),
    circuitState: z.string().max(40).nullable().optional(),
    cacheHit: z.boolean().optional(),
    attemptsMade: z.number().int().min(0).optional(),
  }),
});
