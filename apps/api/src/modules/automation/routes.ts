import { applyAutoCompositionV2, cropPreservesHud } from "./auto-composition-v2.js";
import { applyOwnerFrame } from "./owner-framing.js";
import { applyReferenceLayout } from "./reference-layout.js";
import { CAPTION_PRESET_LIBRARY } from "@open-stream-clipper/contracts";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  CaptionAnimationStyle,
  CreatorPreset,
  DirectorProvider,
  EditingIntensity,
  EditPlan,
  EncoderChoice,
  FacecamDetectionResult,
  HighlightCandidate,
  HighlightSuggestionResult,
  PlatformSafeProfile,
  TranscriptResult,
} from "@open-stream-clipper/contracts";
import type {
  ClipRequestRecord,
  MediaJobRecord,
} from "@open-stream-clipper/contracts/domain";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RuntimePaths } from "../../config/paths.js";
import {
  ALLOWED_VIDEO_EXTENSIONS,
  assertPathInsideAnyDirectory,
  sanitizeExtension,
} from "../../config/security.js";
import type { InternalMediaSourceRecord, PersistenceAdapter } from "../../db/adapter.js";
import { EditPlanSchema } from "../../validation/schemas.js";
import type { EngineClient } from "../media-jobs/engine-client.js";
import type { LocalProcessJobRunner } from "../media-jobs/job-runner.js";

const GenerateCaptionsBodySchema = z
  .object({
    model: z.enum(["tiny", "base", "small", "medium"]).optional(),
    language: z.string().trim().min(1).max(16).optional(),
    hinglish: z.boolean().optional(),
    profanityFilter: z.boolean().optional(),
    maxWordsPerLine: z.number().int().min(1).max(8).optional(),
    captionStyle: z
      .enum([
        "none",
        ...CAPTION_PRESET_LIBRARY.map(item => item.id),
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
      ])
      .optional(),
    refresh: z.boolean().optional(),
  })
  .optional();

const LocalAutomationWorkflowSchema = z
  .object({
    sourceId: z.string().min(1).optional(),
    filePath: z.string().trim().min(1).optional(),
    creatorWorkspaceId: z.string().min(1).optional(),
    presetId: z.string().min(1).default("auto"),
    outputAspectRatio: z.enum(["9:16", "1:1"]).optional(),
    intensity: z.enum(["restrained", "balanced", "energetic"]).default("balanced"),
    titlePrefix: z.string().trim().min(1).max(80).default("Auto Highlight"),
    targetDurationSeconds: z.number().min(5).max(120).default(28),
    minDurationSeconds: z.number().min(3).max(90).default(15),
    maxDurationSeconds: z.number().min(8).max(180).default(45),
    candidateCount: z.number().int().min(1).max(10).default(5),
    density: z.enum(["low", "normal", "high"]).default("normal"),
    dedupeIou: z.number().min(0.05).max(0.9).default(0.4),
    renderCount: z.number().int().min(1).max(3).default(1),
    includeSpeech: z.boolean().default(true),
    detectFacecam: z.boolean().default(true),
    generateCaptions: z.boolean().default(true),
    captionModel: z.enum(["tiny", "base", "small", "medium"]).default("base"),
    captionLanguage: z.string().trim().min(1).max(16).default("auto"),
    hinglish: z.boolean().default(false),
    profanityFilter: z.boolean().default(false),
    captionStyle: z
      .enum([
        "none",
        ...CAPTION_PRESET_LIBRARY.map(item => item.id),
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
      ])
      .default("clean"),
    excludeEmbeddedFacecamFromGameplay: z.boolean().default(false),
    startSeconds: z.number().min(0).optional(),
    endSeconds: z.number().gt(0).optional(),
    encoder: z.enum(["auto", "h264_nvenc", "libx264"]).default("auto"),
    requesterName: z.string().trim().max(80).default("local-automation-cli"),
    aiProvider: z.enum(["local-deterministic", "openai-compatible"]).default("local-deterministic"),
    allowExternalTransfer: z.boolean().default(false),
    aiModel: z.string().trim().min(1).max(80).default("auto"),
  })
  .refine((v) => Boolean(v.sourceId || v.filePath), {
    message: "Provide either sourceId or an authorized filePath.",
  });

const VIDEO_MIME_TYPES: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mkv": "video/x-matroska",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".avi": "video/x-msvideo",
  ".ts": "video/mp2t",
  ".m4v": "video/mp4",
};

export function registerAutomationRoutes(
  app: FastifyInstance,
  db: PersistenceAdapter,
  paths: RuntimePaths,
  engine: EngineClient,
  jobRunner: LocalProcessJobRunner,
): void {
  // Transcribe and attach genuine spoken captions to an existing ClipRequest without auto-rendering or approving.
  app.post<{ Params: { id: string } }>(
    "/api/v1/clip-requests/:id/generate-captions",
    async (request, reply) => {
      const clipRequest = db.clipRequests.getById(request.params.id);
      if (!clipRequest) {
        return reply.code(404).send({ error: "Clip request not found." });
      }
      if (!clipRequest.sourceMediaId) {
        return reply.code(400).send({ error: "Clip request has no attached source media." });
      }
      const source = db.mediaSources.getById(clipRequest.sourceMediaId);
      if (!source || !fs.existsSync(source.storedPath)) {
        return reply.code(404).send({ error: "Attached source recording was not found." });
      }

      const parsed = GenerateCaptionsBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: "Invalid caption generation payload", details: parsed.error.issues });
      }
      const opts = parsed.data ?? {};
      const allowedRoots = [
        paths.uploadsDir,
        ...(db.settings.get()?.allowedSourceDirs || paths.defaultAllowedSourceDirs),
      ];
      const safePath = assertPathInsideAnyDirectory(source.storedPath, allowedRoots, "media source");

      const basePreset = db.presets.getById(clipRequest.presetId)?.spec;
      const effectivePreset: CreatorPreset | null = clipRequest.presetOverride
        ? structuredClone(clipRequest.presetOverride)
        : basePreset
          ? structuredClone(basePreset)
          : null;

      const model = opts.model ?? "base";
      const language = opts.language ?? "auto";
      const hinglish = Boolean(opts.hinglish);
      const profanityFilter = opts.profanityFilter ?? Boolean(effectivePreset?.captions.profanityFilter);
      const maxWordsPerLine = opts.maxWordsPerLine ?? effectivePreset?.captions.maxWordsPerLine ?? 4;

      const transcript = await engine.transcribeClip(safePath, {
        startSeconds: clipRequest.startSeconds,
        endSeconds: clipRequest.endSeconds,
        model,
        language,
        hinglish,
        profanityFilter,
        maxWordsPerLine,
      });

      let nextOverride = clipRequest.presetOverride ? structuredClone(clipRequest.presetOverride) : null;
      if (opts.captionStyle) {
        if (!nextOverride && effectivePreset) {
          nextOverride = effectivePreset;
        }
        if (nextOverride) {
          const style = CAPTION_PRESET_LIBRARY.find(item => item.id === opts.captionStyle);
          if (style) Object.assign(nextOverride.captions, structuredClone(style.patch));
          else nextOverride.captions.animationStyle = opts.captionStyle as CaptionAnimationStyle;
          nextOverride.captions.profanityFilter = profanityFilter;
        }
      }

      const updated = db.clipRequests.update(clipRequest.id, {
        captionCues: transcript.cues,
        presetOverride: nextOverride,
        updatedAt: new Date().toISOString(),
      })!;

      return {
        clipRequest: updated,
        transcript,
      };
    },
  );

  // Provider-independent optional AI Editing Director -> generates editable EditPlan (zero-key local-deterministic default).
  app.post<{ Params: { id: string } }>(
    "/api/v1/clip-requests/:id/ai-direct",
    async (request, reply) => {
      const clipRequest = db.clipRequests.getById(request.params.id);
      if (!clipRequest) {
        return reply.code(404).send({ error: "Clip request not found." });
      }
      if (!clipRequest.sourceMediaId) {
        return reply.code(400).send({ error: "Clip request has no attached source media." });
      }
      const source = db.mediaSources.getById(clipRequest.sourceMediaId);
      if (!source || !fs.existsSync(source.storedPath)) {
        return reply.code(404).send({ error: "Attached source recording was not found." });
      }
      if (!engine.directEdit) {
        return reply.code(501).send({ error: "Configured engine does not support AI Director." });
      }

      const AiDirectBodySchema = z
        .object({
          intensity: z.enum(["restrained", "balanced", "energetic"]).default("balanced"),
          provider: z.enum(["local-deterministic", "gemini-api", "openai-compatible"]).default("local-deterministic"),
          model: z.string().trim().min(1).max(80).optional(),
          allowExternalTransfer: z.boolean().default(false),
          removeDeadSpace: z.boolean().default(false),
          colorEnhance: z.boolean().default(false),
          normalizeLoudness: z.boolean().default(true),
        })
        .optional();
      const parsed = AiDirectBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: "Invalid AI Director payload", details: parsed.error.issues });
      }
      const cfg = parsed.data ?? {
        intensity: "balanced",
        provider: "local-deterministic",
        allowExternalTransfer: false,
        removeDeadSpace: false,
        colorEnhance: false,
        normalizeLoudness: true,
      };
      const allowedRoots = [
        paths.uploadsDir,
        ...(db.settings.get()?.allowedSourceDirs || paths.defaultAllowedSourceDirs),
      ];
      const safePath = assertPathInsideAnyDirectory(source.storedPath, allowedRoots, "media source");

      const basePreset = db.presets.getById(clipRequest.presetId)?.spec;
      const effectivePreset = clipRequest.presetOverride ?? basePreset ?? null;
      const plan = await engine.directEdit(safePath, {
        startSeconds: clipRequest.startSeconds,
        endSeconds: clipRequest.endSeconds,
        preset: effectivePreset,
        cues: clipRequest.captionCues,
        intensity: cfg.intensity as EditingIntensity,
        provider: cfg.provider as DirectorProvider,
        model: cfg.model,
        allowExternalTransfer: Boolean(cfg.allowExternalTransfer),
        removeDeadSpace: Boolean(cfg.removeDeadSpace),
        colorEnhance: Boolean(cfg.colorEnhance),
        normalizeLoudness: Boolean(cfg.normalizeLoudness),
      });

      const enrichedCues = (clipRequest.captionCues ?? []).map((cue, idx) => {
        const emph = plan.recommendation.emphasisWordIndicesByCue[String(idx)];
        return emph && emph.length > 0 && !(cue.emphasisWords?.length)
          ? { ...cue, emphasisWords: emph }
          : cue;
      });

      const updated = db.clipRequests.update(clipRequest.id, {
        editPlan: plan,
        captionCues: enrichedCues,
        updatedAt: new Date().toISOString(),
      })!;

      return { clipRequest: updated, editPlan: plan };
    },
  );

  // Persist manual user adjustments to edit_plan.json with strict schema & musicTrackPath sandboxing.
  app.patch<{ Params: { id: string } }>(
    "/api/v1/clip-requests/:id/edit-plan",
    async (request, reply) => {
      const clipRequest = db.clipRequests.getById(request.params.id);
      if (!clipRequest) {
        return reply.code(404).send({ error: "Clip request not found." });
      }
      const BodySchema = z.object({ editPlan: EditPlanSchema.nullable() });
      const parsed = BodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "Invalid editPlan update", details: parsed.error.issues });
      }
      const nextPlan = parsed.data.editPlan;
      if (nextPlan?.audio.musicTrackPath) {
        const allowedRoots = [
          paths.uploadsDir,
          ...(db.settings.get()?.allowedSourceDirs || paths.defaultAllowedSourceDirs),
        ];
        assertPathInsideAnyDirectory(nextPlan.audio.musicTrackPath, allowedRoots, "music track");
      }
      const updated = db.clipRequests.update(clipRequest.id, {
        editPlan: nextPlan as EditPlan | null,
        updatedAt: new Date().toISOString(),
      })!;
      return { clipRequest: updated, editPlan: updated.editPlan ?? null };
    },
  );

  // Automatic Visual Quality Controller with bounded auto-correction & optional social recompression stress test.
  app.post<{ Params: { id: string } }>(
    "/api/v1/clip-requests/:id/visual-qc",
    async (request, reply) => {
      const clipRequest = db.clipRequests.getById(request.params.id);
      if (!clipRequest) {
        return reply.code(404).send({ error: "Clip request not found." });
      }
      if (!clipRequest.sourceMediaId) {
        return reply.code(400).send({ error: "Clip request has no attached source media." });
      }
      const source = db.mediaSources.getById(clipRequest.sourceMediaId);
      if (!source || !fs.existsSync(source.storedPath)) {
        return reply.code(404).send({ error: "Attached source recording was not found." });
      }
      if (!engine.visualQc) {
        return reply.code(501).send({ error: "Configured engine does not support Visual QC." });
      }

      const QcBodySchema = z
        .object({
          profile: z
            .enum([
              "generic-9x16", "generic-1x1",
              "youtube-shorts",
              "tiktok",
              "instagram-reels",
              "facebook-reels",
              "universal-9x16",
            ])
            .default("generic-9x16"),
          autoFix: z.boolean().default(false),
          stressTest: z.boolean().default(false),
          preset: z.record(z.string(), z.any()).optional(),
        })
        .optional();
      const parsed = QcBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: "Invalid Visual QC payload", details: parsed.error.issues });
      }
      const cfg = parsed.data ?? { profile: "generic-9x16", autoFix: false, stressTest: false };
      const allowedRoots = [
        paths.uploadsDir,
        ...(db.settings.get()?.allowedSourceDirs || paths.defaultAllowedSourceDirs),
      ];
      const safePath = assertPathInsideAnyDirectory(source.storedPath, allowedRoots, "media source");

      const basePreset = db.presets.getById(clipRequest.presetId)?.spec;
      const targetPreset = (cfg.preset as CreatorPreset | undefined) ?? clipRequest.presetOverride ?? basePreset;
      if (!targetPreset) {
        return reply.code(400).send({ error: "No preset available for Visual QC." });
      }

      const latestJob = clipRequest.latestJobId ? db.mediaJobs.getById(clipRequest.latestJobId) : null;
      const renderedPath =
        latestJob?.status === "COMPLETED" && latestJob.outputPath && fs.existsSync(latestJob.outputPath)
          ? latestJob.outputPath
          : null;

      const res = await engine.visualQc(safePath, targetPreset, {
        cues: clipRequest.captionCues,
        editPlan: clipRequest.editPlan ?? null,
        renderedMp4Path: renderedPath,
        profile: cfg.profile as PlatformSafeProfile,
        autoFix: Boolean(cfg.autoFix),
        stressTest: Boolean(cfg.stressTest),
      });

      let updatedReq = clipRequest;
      if (cfg.autoFix && res.report.autoCorrectionsApplied.length > 0) {
        updatedReq = db.clipRequests.update(clipRequest.id, {
          presetOverride: res.preset,
          updatedAt: new Date().toISOString(),
        })!;
      }
      return { report: res.report, preset: res.preset, clipRequest: updatedReq };
    },
  );

  // End-to-end deterministic/heuristic local clipping workflow callable without an LLM.
  // Queues renders that strictly stop at READY_FOR_REVIEW and NEVER auto-approve or auto-deliver.
  app.post("/api/v1/automation/local-clip-workflow", async (request, reply) => {
    const parsed = LocalAutomationWorkflowSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid automation workflow payload", details: parsed.error.issues });
    }
    const cfg = parsed.data;
    const settings = db.settings.get();
    const allowedDirs = settings?.allowedSourceDirs || paths.defaultAllowedSourceDirs;
    const allowedRoots = [paths.uploadsDir, ...allowedDirs];

    let source: InternalMediaSourceRecord | null = null;
    if (cfg.sourceId) {
      source = db.mediaSources.getById(cfg.sourceId);
      if (!source) {
        return reply.code(404).send({ error: `Media source '${cfg.sourceId}' not found.` });
      }
      assertPathInsideAnyDirectory(source.storedPath, allowedRoots, "media source");
    } else if (cfg.filePath) {
      const safePath = assertPathInsideAnyDirectory(cfg.filePath, allowedDirs, "source recording");
      sanitizeExtension(safePath, ALLOWED_VIDEO_EXTENSIONS);
      if (!fs.existsSync(safePath) || !fs.statSync(safePath).isFile()) {
        return reply.code(404).send({ error: "Source recording file was not found." });
      }
      const existing = db.mediaSources.list().find((s) => path.resolve(s.storedPath) === path.resolve(safePath));
      if (existing) {
        source = existing;
      } else {
        const probeResult = await engine.probeMedia(safePath);
        const stat = fs.statSync(safePath);
        const ext = path.extname(safePath).toLowerCase();
        source = db.mediaSources.create({
          id: `src-${crypto.randomUUID()}`,
          kind: "library",
          displayName: path.basename(safePath),
          storedPath: safePath,
          mimeType: VIDEO_MIME_TYPES[ext] || "video/mp4",
          sizeBytes: stat.size,
          probe: probeResult,
          createdAt: new Date().toISOString(),
        });
      }
    }

    if (!source) {
      return reply.code(400).send({ error: "Unable to resolve local source media." });
    }
    if (!source.probe) {
      const refreshedProbe = await engine.probeMedia(source.storedPath);
      source = db.mediaSources.updateProbe(source.id, refreshedProbe)!;
    }
    const sourceDuration = source.probe?.durationSeconds ?? 0;

    // Resolve creator workspace
    const creators = db.creators.list();
    const creator =
      (cfg.creatorWorkspaceId ? db.creators.getById(cfg.creatorWorkspaceId) : creators[0]) ?? null;
    if (!creator) {
      return reply.code(404).send({ error: "Creator workspace not found." });
    }

    // Determine target windows: either explicit range or automated highlight discovery
    let highlightAnalysis: HighlightSuggestionResult | null = null;
    let windows: Array<{
      startSeconds: number;
      endSeconds: number;
      title: string;
      candidate: HighlightCandidate | null;
    }> = [];

    if (cfg.startSeconds !== undefined && cfg.endSeconds !== undefined) {
      if (cfg.endSeconds <= cfg.startSeconds) {
        return reply.code(400).send({ error: "endSeconds must be greater than startSeconds." });
      }
      if (sourceDuration > 0 && cfg.endSeconds > sourceDuration + 0.05) {
        return reply.code(400).send({
          error: `Requested end time (${cfg.endSeconds}s) exceeds source duration (${sourceDuration.toFixed(2)}s).`,
        });
      }
      windows.push({
        startSeconds: cfg.startSeconds,
        endSeconds: sourceDuration > 0 ? Math.min(cfg.endSeconds, sourceDuration) : cfg.endSeconds,
        title: cfg.titlePrefix,
        candidate: null,
      });
    } else {
      const hlV2 = process.env.OSC_EDITING_DNA_V2 === "1" ? "v2" : "v1";
      const hlKey = `highlights:v3:${hlV2}:${source.id}:${cfg.targetDurationSeconds.toFixed(1)}:${cfg.minDurationSeconds.toFixed(1)}:${cfg.maxDurationSeconds.toFixed(1)}:${cfg.candidateCount}:${cfg.density}:${cfg.dedupeIou.toFixed(2)}:${cfg.includeSpeech}`;
      const hlHit = db.analysisCache.get(hlKey);
      if (hlHit) {
        highlightAnalysis = JSON.parse(hlHit.resultJson) as HighlightSuggestionResult;
      } else {
        highlightAnalysis = await engine.suggestHighlights(source.storedPath, {
          targetDurationSeconds: cfg.targetDurationSeconds,
          minDurationSeconds: Math.min(cfg.minDurationSeconds, cfg.targetDurationSeconds),
          maxDurationSeconds: Math.max(cfg.maxDurationSeconds, cfg.targetDurationSeconds),
          candidateCount: cfg.candidateCount,
          includeSpeech: cfg.includeSpeech,
          density: cfg.density,
          dedupeIou: cfg.dedupeIou,
        });
        db.analysisCache.upsert({
          cacheKey: hlKey,
          mediaSourceId: source.id,
          kind: "highlights",
          resultJson: JSON.stringify(highlightAnalysis),
          createdAt: new Date().toISOString(),
        });
      }

      if (highlightAnalysis.candidates.length) {
        for (const cand of highlightAnalysis.candidates.slice(0, cfg.renderCount)) {
          windows.push({
            startSeconds: cand.startSeconds,
            endSeconds: cand.endSeconds,
            title: `${cfg.titlePrefix} #${cand.rank}`,
            candidate: cand,
          });
        }
      }
    }

    // Facecam detection (cached when previously scanned on the whole recording or primary interval)
    let facecamDetection: FacecamDetectionResult | null = null;
    if (cfg.detectFacecam && windows[0]) {
      const w0 = windows[0];
      const fcKey = `facecam:${source.id}:${w0.startSeconds.toFixed(2)}:${w0.endSeconds.toFixed(2)}:11`;
      const fcHit = db.analysisCache.get(fcKey);
      if (fcHit) {
        facecamDetection = JSON.parse(fcHit.resultJson) as FacecamDetectionResult;
      } else {
        facecamDetection = await engine.detectFacecam(source.storedPath, {
          startSeconds: w0.startSeconds,
          endSeconds: w0.endSeconds,
          sampleCount: 11,
          allowModelDownload: false,
        });
        db.analysisCache.upsert({
          cacheKey: fcKey,
          mediaSourceId: source.id,
          kind: "facecam",
          resultJson: JSON.stringify(facecamDetection),
          createdAt: new Date().toISOString(),
        });
      }
    }

    // Resolve composition preset + compose intelligent override from detector result
    let resolvedPresetId =
      cfg.presetId === "auto"
        ? facecamDetection?.suggestedComposition.recommendedPresetId || creator.defaultPresetId || "classic-streamer-9x16"
        : cfg.presetId;
    let basePresetRecord = db.presets.getById(resolvedPresetId);
    if (!basePresetRecord) {
      basePresetRecord = db.presets.getById("classic-streamer-9x16");
      resolvedPresetId = "classic-streamer-9x16";
    }
    if (!basePresetRecord) {
      return reply.code(404).send({ error: `Preset '${resolvedPresetId}' not found.` });
    }

    const composedPreset: CreatorPreset = structuredClone(basePresetRecord.spec);
    const captionPatch = CAPTION_PRESET_LIBRARY.find(item => item.id === cfg.captionStyle)?.patch;
    if (captionPatch) Object.assign(composedPreset.captions, structuredClone(captionPatch));
    else composedPreset.captions.animationStyle = cfg.captionStyle as CaptionAnimationStyle;
    composedPreset.captions.profanityFilter = cfg.profanityFilter;

    if (facecamDetection) {
      if (facecamDetection.status === "detected" && facecamDetection.sourceBox) {
        composedPreset.facecam.enabled = true;
        composedPreset.facecam.sourceBox = facecamDetection.sourceBox;
        if (facecamDetection.suggestedComposition.recommendedFacecamAspect) {
          composedPreset.facecam.aspectRatio = facecamDetection.suggestedComposition.recommendedFacecamAspect;
        }
        if (
          cfg.excludeEmbeddedFacecamFromGameplay &&
          facecamDetection.suggestedComposition.recommendedGameplaySourceBox
        ) {
          composedPreset.gameplay.sourceBox =
            facecamDetection.suggestedComposition.recommendedGameplaySourceBox;
        }
      } else if (facecamDetection.status === "not_detected" || (cfg.presetId === "auto" && facecamDetection.status === "uncertain")) {
        composedPreset.facecam.enabled = false;
        composedPreset.gameplay.sourceBox = null;
      }
    }

    if (cfg.presetId === "auto" && !composedPreset.facecam.enabled) {
      composedPreset.gameplay.fitMode = "solid-color";
      composedPreset.gameplay.contentFit = "contain";
      composedPreset.gameplay.zoom = 1;
    }
    if (cfg.presetId === "auto") {
      const fps = source.probe?.videoStreams[0]?.avgFps;
      if (fps && fps >= 15 && fps <= 120) composedPreset.targetFps = Math.round(fps);
      if (composedPreset.facecam.enabled) {
        composedPreset.facecam.aspectRatio = "source";
        composedPreset.facecam.contentFit = "contain";
      }
    }
    if (cfg.outputAspectRatio === "1:1") {
      composedPreset.outputAspectRatio = "1:1";
      composedPreset.outputResolution = { width: 1080, height: 1080 };
    }
    const v2 = process.env.OSC_EDITING_DNA_V2 === "1" && cfg.presetId === "auto";
    const compositionEvidence = v2 ? applyAutoCompositionV2(composedPreset,
      facecamDetection?.status === "detected" && facecamDetection.confidence >= 0.80,
      facecamDetection?.suggestedComposition.recommendedGameplaySourceBox) : null;
    if (v2 && !composedPreset.facecam.enabled && !composedPreset.gameplay.sourceBox && facecamDetection?.status === "detected") {
      // Preserve full source width (retained source camera + corner HUDs) instead of fill-crop slicing them off.
      composedPreset.gameplay.fitMode = "blurred-gameplay";
      composedPreset.gameplay.targetBox = null;
      composedPreset.gameplay.contentFit = "contain";
      composedPreset.gameplay.zoom = 1;
    }
    // Preserve a baked-in camera once when full-width gameplay cannot exclude it.
    const retainedEmbeddedCamera = composedPreset.facecam.enabled && Boolean(composedPreset.facecam.sourceBox)
      && composedPreset.gameplay.fitMode === "blurred-gameplay" && !composedPreset.gameplay.sourceBox
      && !composedPreset.gameplay.eraseSourceWebcam;
    if (retainedEmbeddedCamera) composedPreset.facecam.enabled = false;

    // Generate captions per window (only authentic speech cues!) + enqueue render jobs
    const createdClips: Array<{
      clipRequest: ClipRequestRecord;
      job: MediaJobRecord;
      candidate: HighlightCandidate | null;
      transcript: TranscriptResult | null;
    }> = [];

    const referenceMode = v2 && process.env.OSC_REFERENCE_LAYOUT === "1";
    for (const win of windows) {
      let transcript: TranscriptResult | null = null;
      if (cfg.generateCaptions) {
        const txKey = `transcript:v3:${process.env.OSC_EDITING_DNA_V2 === "1" ? (referenceMode ? "v2-reference-r2" : "v2-r1") : "v1"}:${source.id}:${win.startSeconds.toFixed(2)}:${win.endSeconds.toFixed(2)}:${cfg.captionModel}:${cfg.captionLanguage}:${cfg.hinglish}:${cfg.profanityFilter}:${composedPreset.captions.maxWordsPerLine}`;
        const txHit = db.analysisCache.get(txKey);
        if (txHit) {
          transcript = JSON.parse(txHit.resultJson) as TranscriptResult;
        } else {
          transcript = await engine.transcribeClip(source.storedPath, {
            startSeconds: win.startSeconds,
            endSeconds: win.endSeconds,
            model: cfg.captionModel,
            language: cfg.captionLanguage,
            hinglish: cfg.hinglish,
            profanityFilter: cfg.profanityFilter,
            maxWordsPerLine: composedPreset.captions.maxWordsPerLine,
          });
          db.analysisCache.upsert({
            cacheKey: txKey,
            mediaSourceId: source.id,
            kind: "transcript",
            resultJson: JSON.stringify(transcript),
            createdAt: new Date().toISOString(),
          });
        }
      }

      // Resolve the actual plan before capturing the immutable render job.
      const directorInput: NonNullable<Parameters<NonNullable<typeof engine.directEdit>>[1]> = {
        startSeconds: win.startSeconds, endSeconds: win.endSeconds,
        cues: transcript?.cues ?? [], preset: composedPreset, intensity: cfg.intensity,
        provider: cfg.aiProvider, model: cfg.aiProvider === "openai-compatible" ? cfg.aiModel : undefined, allowExternalTransfer: cfg.allowExternalTransfer, normalizeLoudness: false,
      };
      let editPlan: EditPlan | undefined;
      try {
        editPlan = await engine.directEdit?.(source.storedPath, directorInput);
      } catch (error) {
        if (cfg.aiProvider !== "openai-compatible") throw error;
        editPlan = await engine.directEdit?.(source.storedPath, {...directorInput, provider: "local-deterministic", model: undefined, allowExternalTransfer: false});
        if (editPlan) {
          editPlan.recommendation.fallbackReason = "external_director_process_failed; local retry completed";
          editPlan.recommendation.requestedModel = cfg.aiModel;
          editPlan.policyEvidence = [...(editPlan.policyEvidence || []), "External director failed or timed out; local retry used. Original request may have attempted authorized transfer."];
        }
      }
      if (editPlan && retainedEmbeddedCamera) editPlan.policyEvidence = [...(editPlan.policyEvidence || []), "Duplicate-camera prevention: retained source camera; separate extraction needs reviewed crop."];
      if (editPlan && compositionEvidence) editPlan.policyEvidence = [...(editPlan.policyEvidence || []), compositionEvidence];
      const windowPreset = structuredClone(composedPreset);
      let hudReverted = false;
      if (v2 && windowPreset.gameplay.sourceBox && (!editPlan?.protectedHudRegions?.length || !cropPreservesHud(windowPreset.gameplay.sourceBox, editPlan.protectedHudRegions))) {
        windowPreset.facecam.enabled = false;
        windowPreset.gameplay.sourceBox = null;
        windowPreset.gameplay.targetBox = null;
        windowPreset.gameplay.fitMode = "blurred-gameplay";
        windowPreset.gameplay.contentFit = "contain";
        windowPreset.gameplay.zoom = 1;
        windowPreset.gameplay.eraseSourceWebcam = false;
        hudReverted = true;
        if (editPlan) {
          editPlan.policyEvidence = [...(editPlan.policyEvidence || []), "HUD preservation: camera-free crop clipped protected HUD region; reverted candidate to retained source camera for review."];
        }
      }
      if (v2) {
        const stream = source.probe?.videoStreams[0];
        const evidence = applyOwnerFrame(windowPreset, stream?.width ?? 0, stream?.height ?? 0,
          editPlan?.protectedHudRegions ?? [], facecamDetection?.sourceBox,
          facecamDetection?.status !== "not_detected" && facecamDetection?.status !== "detected");
        if (editPlan) {
          editPlan.policyEvidence = [...(editPlan.policyEvidence || []), evidence];
          // These events were directed for the earlier geometry. Do not compound a new static crop
          // or animate an extracted camera that has since been disabled.
          editPlan.zoomEvents = editPlan.zoomEvents.filter(z => z.target === "facecam" ? windowPreset.facecam.enabled : !windowPreset.gameplay.sourceBox && Boolean(editPlan.protectedHudRegions?.length));
        }
        if (evidence.startsWith("NEEDS_REVIEW")) hudReverted = true;
      }
      if (editPlan && cfg.presetId === "auto") {
        windowPreset.captions.verticalPosNorm = editPlan.recommendation.recommendedCaptionVerticalPosNorm;
      }
      if (referenceMode) {
        // Recheck the selected interval rather than blindly reusing the first candidate's camera.
        let windowCamera = facecamDetection;
        if (cfg.detectFacecam && win !== windows[0]) {
          try { windowCamera = await engine.detectFacecam(source.storedPath, {
            startSeconds: win.startSeconds, endSeconds: win.endSeconds, sampleCount: 11, allowModelDownload: false,
          }); } catch { windowCamera = null; }
        }
        const stream = source.probe?.videoStreams[0];
        const evidence = applyReferenceLayout(windowPreset, stream?.width ?? 0, stream?.height ?? 0,
          editPlan?.protectedHudRegions ?? [], windowCamera, cfg.excludeEmbeddedFacecamFromGameplay);
        if (windowPreset.outputAspectRatio === "9:16") {
          // Static crop was changed after directing; don't compound it with unqualified gameplay zooms.
          if (editPlan) {
            editPlan.zoomEvents = editPlan.zoomEvents.filter(z => z.target === "facecam" && windowPreset.facecam.enabled);
            editPlan.recommendation.recommendedCaptionVerticalPosNorm = windowPreset.captions.verticalPosNorm;
          }
        }
        if (editPlan) editPlan.policyEvidence = [...(editPlan.policyEvidence || []), evidence];
        if (evidence.startsWith("NEEDS_REVIEW")) hudReverted = true;
      }
      if (!v2 && cfg.presetId === "auto" && win.candidate?.reasons.some(reason => /victory_banner|zone_warning/.test(reason))) {
        windowPreset.gameplay.fitMode = "blurred-gameplay";
        windowPreset.gameplay.sourceBox = null;
        windowPreset.gameplay.targetBox = null;
        windowPreset.gameplay.contentFit = "contain";
        windowPreset.gameplay.zoom = 1;
        // Keep the embedded source camera in this full-width payoff shot.
        windowPreset.facecam.enabled = false;
      }
      const now = new Date().toISOString();
      const requestId = `req-${crypto.randomUUID()}`;
      const clipRecord = db.clipRequests.create({
        id: requestId,
        sourcePlatform: "local",
        sourceMediaId: source.id,
        sourceLabel: source.displayName,
        title: referenceMode && transcript?.displayLanguage === "Hinglish"
          ? (transcript.cues.find(c => !c.needsReview && c.text.trim())?.text.trim().slice(0, 85) || win.title)
          : win.title,
        startSeconds: win.startSeconds,
        endSeconds: win.endSeconds,
        durationSeconds: Number((win.endSeconds - win.startSeconds).toFixed(3)),
        requesterName: cfg.requesterName,
        creatorWorkspaceId: creator.id,
        presetId: basePresetRecord.id,
        presetOverride: windowPreset,
        captionCues: transcript?.cues ?? [],
        editPlan: editPlan ?? null,
        status: "NEW_REQUEST",
        approvalStatus: "PENDING",
        reviewNote: hudReverted
          ? "NEEDS_REVIEW: automatic framing/HUD safety fallback; inspect composition evidence"
          : transcript?.noSpeechReason?.startsWith("NEEDS_REVIEW")
          ? transcript.noSpeechReason
          : win.candidate
          ? `Automated local workflow suggestion (#${win.candidate.rank}, score ${win.candidate.heuristicScore})`
          : "Automated local workflow clip",
        latestJobId: null,
        outputArtifactName: null,
        createdAt: now,
        updatedAt: now,
      });

      const enqueued = jobRunner.enqueueRender(
        clipRecord,
        creator,
        windowPreset,
        cfg.encoder as EncoderChoice,
      );
      createdClips.push({
        clipRequest: enqueued.clipRequest,
        job: enqueued.job,
        candidate: win.candidate,
        transcript,
      });
    }

    return reply.code(202).send({
      workflow: "local-automation",
      reviewPolicy: "manual-approval-required",
      mediaSource: {
        id: source.id,
        displayName: source.displayName,
        probe: source.probe,
      },
      highlights: highlightAnalysis,
      facecamDetection,
      appliedPresetId: basePresetRecord.id,
      clips: createdClips,
    });
  });

  app.post<{
    Body: {
      provider: DirectorProvider;
      allowExternalTransfer?: boolean;
      model?: string;
      baseUrl?: string;
    };
  }>("/api/v1/ai/qualify-provider", async (request, reply) => {
    if (!engine.qualifyAiProvider) {
      return reply.code(501).send({ error: "Provider qualification unavailable." });
    }
    const body = request.body ?? { provider: "local-deterministic" as DirectorProvider };
    if (body.baseUrl && body.baseUrl !== (process.env.OSC_OPENAI_BASE_URL || "http://127.0.0.1:31415/v1")) {
      return reply.code(400).send({ error: "Use the configured provider endpoint." });
    }
    const res = await engine.qualifyAiProvider(body.provider ?? "local-deterministic", {
      allowExternalTransfer: Boolean(body.allowExternalTransfer),
      model: body.model,
      baseUrl: body.baseUrl,
    });
    return { qualification: res };
  });
}
