import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { ClipJobSpec, CreatorPreset, JobProgressEvent } from "@open-stream-clipper/contracts";
import type {
  ClipRequestRecord,
  CreatorWorkspace,
  MediaJobRecord,
} from "@open-stream-clipper/contracts/domain";
import type { RuntimePaths } from "../../config/paths.js";
import { assertPathInsideAnyDirectory, assertSafeLogoAssetId, isPathInsideDirectory } from "../../config/security.js";
import type { InternalMediaJobRecord, PersistenceAdapter } from "../../db/adapter.js";
import type { EngineClient } from "./engine-client.js";

export interface JobEventPayload {
  job: MediaJobRecord;
}

export function sanitizeJobForPublic(job: InternalMediaJobRecord): MediaJobRecord {
  return {
    id: job.id,
    clipRequestId: job.clipRequestId,
    status: job.status,
    stage: job.stage,
    progressPercent: job.progressPercent,
    message: job.message,
    encoderUsed: job.encoderUsed ?? null,
    verification: job.verification ?? null,
    errorCode: job.errorCode ?? null,
    errorMessage: job.errorMessage ?? null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    completedAt: job.completedAt ?? null,
  };
}

export function resolveEffectivePreset(
  basePreset: CreatorPreset,
  creator: CreatorWorkspace,
  paths: RuntimePaths,
): CreatorPreset {
  const resolved: CreatorPreset = structuredClone(basePreset);

  if (resolved.logo.enabled) {
    if (!resolved.logo.assetPath && creator.logoAssetId) {
      const safeId = assertSafeLogoAssetId(creator.logoAssetId);
      const logoFile = path.join(paths.logosDir, safeId);
      if (fs.existsSync(logoFile)) {
        resolved.logo.assetPath = logoFile;
      } else {
        resolved.logo.enabled = false;
      }
    } else if (resolved.logo.assetPath) {
      // Only allow creator logos inside managed logosDir
      const fileName = path.basename(resolved.logo.assetPath);
      const safeId = assertSafeLogoAssetId(fileName);
      const candidate = path.join(paths.logosDir, safeId);
      if (!isPathInsideDirectory(candidate, paths.logosDir) || !fs.existsSync(candidate)) {
        throw new Error("Referenced logo asset is missing or outside managed logo storage.");
      }
      resolved.logo.assetPath = candidate;
    } else {
      resolved.logo.enabled = false;
    }
  }

  if (resolved.creditPanel.enabled) {
    const trimmed = resolved.creditPanel.text.trim();
    if (!trimmed || trimmed === "@CreatorHandle" || trimmed === "via @CreatorHandle") {
      resolved.creditPanel.text = creator.branding.creditText || creator.handle;
    }
    if (resolved.creditPanel.subtext == null && creator.branding.creditSubtext) {
      resolved.creditPanel.subtext = creator.branding.creditSubtext;
    }
  }

  return resolved;
}

export class LocalProcessJobRunner {
  private readonly db: PersistenceAdapter;
  private readonly engine: EngineClient;
  private readonly paths: RuntimePaths;
  private readonly emitter = new EventEmitter();
  private readonly queue: string[] = [];
  private readonly cancelledJobIds = new Set<string>();
  private processing = false;
  private disposed = false;

  constructor(db: PersistenceAdapter, engine: EngineClient, paths: RuntimePaths) {
    this.db = db;
    this.engine = engine;
    this.paths = paths;
    this.emitter.setMaxListeners(100);
  }

  public subscribe(jobId: string, listener: (payload: JobEventPayload) => void): () => void {
    const channel = `job:${jobId}`;
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }

  public enqueueRender(
    clipRequest: ClipRequestRecord,
    creator: CreatorWorkspace,
    basePreset: CreatorPreset,
    encoderOverride?: "auto" | "h264_nvenc" | "libx264",
  ): { job: MediaJobRecord; clipRequest: ClipRequestRecord } {
    if (!clipRequest.sourceMediaId) {
      throw new Error("Clip request has no attached local video source.");
    }
    const source = this.db.mediaSources.getById(clipRequest.sourceMediaId);
    if (!source || !fs.existsSync(source.storedPath)) {
      throw new Error("Attached source media file was not found on disk.");
    }

    const settings = this.db.settings.get();
    const outputDir = settings?.outputDir || this.paths.defaultOutputDir;
    fs.mkdirSync(outputDir, { recursive: true });

    const jobId = `job-${crypto.randomUUID()}`;
    const safeSlug = clipRequest.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 36) || "clip";
    const outputFilename = `${safeSlug}-${jobId.slice(0, 12)}.mp4`;
    const outputPath = path.join(outputDir, outputFilename);

    const effectivePreset = resolveEffectivePreset(basePreset, creator, this.paths);

    if (clipRequest.editPlan?.audio?.musicTrackPath) {
      const allowedRoots = [
        this.paths.uploadsDir,
        ...(settings?.allowedSourceDirs || this.paths.defaultAllowedSourceDirs),
      ];
      assertPathInsideAnyDirectory(clipRequest.editPlan.audio.musicTrackPath, allowedRoots, "music track");
    }

    const jobSpec: ClipJobSpec = {
      schemaVersion: "1.0.0",
      jobId,
      inputPath: source.storedPath,
      outputPath,
      startSeconds: clipRequest.startSeconds,
      endSeconds: clipRequest.endSeconds,
      preset: effectivePreset,
      cueTimeBase: "clip",
      captionCues: clipRequest.captionCues ?? [],
      editPlan: clipRequest.editPlan ?? null,
      encoding: {
        encoder: encoderOverride ?? settings?.preferredEncoder ?? "auto",
        preset: "fast",
        crf: 21,
        audioBitrateKbps: 192,
        audioSampleRateHz: 48000,
      },
      metadata: {
        requestId: clipRequest.id,
        creatorWorkspaceId: creator.id,
        title: clipRequest.title,
      },
    };

    const now = new Date().toISOString();
    const createdJob = this.db.mediaJobs.create({
      id: jobId,
      clipRequestId: clipRequest.id,
      status: "QUEUED",
      stage: "probing",
      progressPercent: 0,
      message: "Queued for local Python rendering",
      encoderUsed: null,
      outputPath,
      verification: null,
      errorCode: null,
      errorMessage: null,
      jobSpec,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    });

    const updatedRequest = this.db.clipRequests.update(clipRequest.id, {
      status: "QUEUED",
      approvalStatus: "PENDING",
      latestJobId: jobId,
      updatedAt: now,
    })!;

    this.emitUpdate(createdJob);
    this.queue.push(jobId);
    void this.drainQueue();

    return {
      job: sanitizeJobForPublic(createdJob),
      clipRequest: updatedRequest,
    };
  }

  public cancelJob(jobId: string): MediaJobRecord | null {
    const existing = this.db.mediaJobs.getById(jobId);
    if (!existing) return null;
    if (existing.status === "COMPLETED" || existing.status === "FAILED") {
      return sanitizeJobForPublic(existing);
    }
    const qIdx = this.queue.indexOf(jobId);
    if (qIdx >= 0) {
      this.queue.splice(qIdx, 1);
    }
    this.cancelledJobIds.add(jobId);
    const now = new Date().toISOString();
    const cancelled = this.db.mediaJobs.update(jobId, {
      status: "FAILED",
      stage: "failed",
      progressPercent: 0,
      message: "Cancelled by user",
      errorCode: "CANCELLED",
      errorMessage: "Render cancelled by user.",
      updatedAt: now,
      completedAt: now,
    })!;
    this.db.clipRequests.update(existing.clipRequestId, {
      status: "NEW_REQUEST",
      reviewNote: "Render cancelled by user.",
      updatedAt: now,
    });
    this.emitUpdate(cancelled);
    return sanitizeJobForPublic(cancelled);
  }

  public dispose(): void {
    this.disposed = true;
    this.queue.length = 0;
    this.emitter.removeAllListeners();
  }

  private emitUpdate(job: InternalMediaJobRecord): void {
    this.emitter.emit(`job:${job.id}`, {
      job: sanitizeJobForPublic(job),
    } satisfies JobEventPayload);
  }

  private async drainQueue(): Promise<void> {
    if (this.processing || this.disposed) return;
    this.processing = true;

    try {
      while (this.queue.length > 0 && !this.disposed) {
        const nextJobId = this.queue.shift()!;
        await this.executeJob(nextJobId);
      }
    } finally {
      this.processing = false;
    }
  }

  private async executeJob(jobId: string): Promise<void> {
    const job = this.db.mediaJobs.getById(jobId);
    if (!job || this.disposed || this.cancelledJobIds.has(jobId)) return;

    const startTime = new Date().toISOString();
    let currentJob = this.db.mediaJobs.update(jobId, {
      status: "PROCESSING",
      stage: "probing",
      progressPercent: 5,
      message: "Starting Python clipping engine",
      updatedAt: startTime,
    })!;
    this.db.clipRequests.update(job.clipRequestId, {
      status: "PROCESSING",
      updatedAt: startTime,
    });
    this.emitUpdate(currentJob);

    let detectedEncoder = job.jobSpec.encoding.encoder;

    try {
      await this.engine.renderClip(job.jobSpec, (evt: JobProgressEvent) => {
        if (this.disposed || this.cancelledJobIds.has(jobId)) return;
        const match = evt.message.match(/Rendering with (\S+)/);
        if (match?.[1]) {
          detectedEncoder = match[1] as typeof detectedEncoder;
        }
        const now = new Date().toISOString();
        // Do not mark COMPLETED before post-render ffprobe verification summary is stored.
        if (evt.stage === "completed") {
          return;
        }
        const updated = this.db.mediaJobs.update(jobId, {
          status: evt.stage === "failed" ? "FAILED" : "PROCESSING",
          stage: evt.stage,
          progressPercent: evt.percent,
          message: evt.message,
          encoderUsed: detectedEncoder,
          errorCode: evt.errorCode ?? null,
          errorMessage: evt.stage === "failed" ? evt.message : null,
          updatedAt: now,
        });
        if (updated) {
          currentJob = updated;
          this.emitUpdate(updated);
        }
      });

      if (this.cancelledJobIds.has(jobId)) return;
      const outPath = job.jobSpec.outputPath;
      const outProbe = await this.engine.probeMedia(outPath);
      const primaryVideo = outProbe.videoStreams[0];
      const verification = primaryVideo
        ? {
            width: primaryVideo.width,
            height: primaryVideo.height,
            durationSeconds: outProbe.durationSeconds,
            sizeBytes: outProbe.sizeBytes,
            hasAudio: outProbe.hasAudio,
            codecName: primaryVideo.codecName,
          }
        : null;

      if (!primaryVideo || !verification || !verification.durationSeconds) {
        throw new Error("No playable video stream in rendered output.");
      }
      const spec = job.jobSpec;
      const qc = await this.engine.visualQc?.(spec.inputPath, spec.preset, {
        cues: spec.captionCues, editPlan: spec.editPlan, renderedMp4Path: outPath,
      });
      if (this.cancelledJobIds.has(jobId)) return;
      if (qc && !qc.report.passed) {
        const reasons = qc.report.findings.filter(f => f.severity === "fail").map(f => f.checkId);
        throw new Error("Production QC rejected export. " + reasons.join(", "));
      }
      const warnings = qc?.report.findings.filter(f => f.severity === "warn").map(f => f.checkId) ?? [];
      const sourceNote = this.db.clipRequests.getById(job.clipRequestId)?.reviewNote;
      if (!spec.captionCues.length && sourceNote?.startsWith("NEEDS_REVIEW: no reliable transcript")) {
        warnings.push("no reliable transcript, check source audio");
      }
      const review = warnings.length ? "NEEDS_REVIEW · " + warnings.join(", ") : "Ready for owner review";
      const doneAt = new Date().toISOString();
      const finishedJob = this.db.mediaJobs.update(jobId, {
        status: "COMPLETED",
        stage: "completed",
        progressPercent: 100,
        message: review,
        encoderUsed: detectedEncoder,
        outputPath: outPath,
        verification,
        updatedAt: doneAt,
        completedAt: doneAt,
      })!;

      // IMPORTANT: Never auto-approve or auto-deliver rendered clips.
      this.db.clipRequests.update(job.clipRequestId, {
        status: "READY_FOR_REVIEW",
        reviewNote: review,
        approvalStatus: "PENDING",
        latestJobId: jobId,
        outputArtifactName: path.basename(outPath),
        updatedAt: doneAt,
      });
      this.db.reviewEvents.create({
        id: `rev-${crypto.randomUUID()}`,
        clipRequestId: job.clipRequestId,
        action: "RENDER_COMPLETED",
        note: `Rendered ${verification ? `${verification.width}x${verification.height}` : "MP4"} (${detectedEncoder})`,
        createdAt: doneAt,
      });

      this.emitUpdate(finishedJob);
    } catch (err) {
      if (this.cancelledJobIds.has(jobId)) return;
      const failAt = new Date().toISOString();
      const msg = (err as Error).message || "Render failed";
      const failedJob = this.db.mediaJobs.update(jobId, {
        status: "FAILED",
        stage: "failed",
        progressPercent: 0,
        message: msg,
        errorCode: "RENDER_FAILED",
        errorMessage: msg,
        updatedAt: failAt,
        completedAt: failAt,
      });
      this.db.clipRequests.update(job.clipRequestId, {
        status: "NEW_REQUEST",
        reviewNote: `Last render failed: ${msg}`,
        updatedAt: failAt,
      });
      if (failedJob) {
        this.emitUpdate(failedJob);
      }
    }
  }
}
