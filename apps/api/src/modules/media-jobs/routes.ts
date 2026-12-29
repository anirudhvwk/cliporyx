import { downloadPublicVideo } from "../../config/remote-download.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { CaptionCue, ClipJobSpec, CreatorPreset, EditPlan } from "@open-stream-clipper/contracts";
import type { FastifyInstance } from "fastify";
import type { RuntimePaths } from "../../config/paths.js";
import {
  ALLOWED_VIDEO_EXTENSIONS,
  assertPathInsideAnyDirectory,
  assertSafeRemoteMediaUrl,
  createManagedFilename,
  isPathInsideDirectory,
  sanitizeExtension,
} from "../../config/security.js";
import type { PersistenceAdapter } from "../../db/adapter.js";
import {
  ImportUrlMediaBodySchema,
  ProbeMediaBodySchema,
  RegisterLocalMediaBodySchema,
} from "../../validation/schemas.js";
import type { EngineClient } from "./engine-client.js";
import { LocalProcessJobRunner, sanitizeJobForPublic } from "./job-runner.js";
import { streamVideoFile } from "./video-stream.js";

const VIDEO_MIME_TYPES: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mkv": "video/x-matroska",
  ".mov": "video/quicktime",
  ".ts": "video/mp2t",
  ".webm": "video/webm",
};

function sanitizePublicSource<T extends { storedPath: string }>(source: T): Omit<T, "storedPath"> {
  const { storedPath: _omit, ...publicFields } = source;
  return publicFields;
}

export function registerMediaAndJobRoutes(
  app: FastifyInstance,
  db: PersistenceAdapter,
  paths: RuntimePaths,
  engine: EngineClient,
  jobRunner: LocalProcessJobRunner,
): void {
  // Job status polling endpoint
  app.get<{ Params: { id: string } }>("/api/v1/jobs/:id", async (request, reply) => {
    const job = db.mediaJobs.getById(request.params.id);
    if (!job) {
      return reply.code(404).send({ error: "Media job not found." });
    }
    return { job: sanitizeJobForPublic(job) };
  });

  app.post<{ Params: { id: string } }>("/api/v1/jobs/:id/cancel", async (request, reply) => {
    const cancelled = jobRunner.cancelJob(request.params.id);
    if (!cancelled) {
      return reply.code(404).send({ error: "Media job not found." });
    }
    return { job: cancelled };
  });

  // Server-Sent Events progress endpoint
  app.get<{ Params: { id: string } }>("/api/v1/jobs/:id/events", async (request, reply) => {
    const job = db.mediaJobs.getById(request.params.id);
    if (!job) {
      return reply.code(404).send({ error: "Media job not found." });
    }

    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    const sendEvent = (eventName: string, data: unknown) => {
      if (reply.raw.writableEnded) return;
      reply.raw.write(`event: ${eventName}\n`);
      reply.raw.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    const initial = sanitizeJobForPublic(job);
    sendEvent("progress", initial);

    if (initial.status === "COMPLETED" || initial.status === "FAILED") {
      reply.raw.end();
      return;
    }

    let unsubscribe = () => {};
    const keepalive = setInterval(() => {
      if (!reply.raw.writableEnded) {
        reply.raw.write(": keepalive\n\n");
      }
    }, 15_000);

    const cleanup = () => {
      clearInterval(keepalive);
      unsubscribe();
      if (!reply.raw.writableEnded) {
        reply.raw.end();
      }
    };

    unsubscribe = jobRunner.subscribe(job.id, ({ job: updatedJob }) => {
      sendEvent("progress", updatedJob);
      if (updatedJob.status === "COMPLETED" || updatedJob.status === "FAILED") {
        cleanup();
      }
    });

    request.raw.on("close", cleanup);
  });

  // Upload a local video file securely into managed uploads directory
  app.post("/api/v1/media/upload", async (request, reply) => {
    const file = await request.file({ limits: { fileSize: 2 * 1024 * 1024 * 1024, files: 1 } });
    if (!file) {
      return reply.code(400).send({ error: "Video file multipart field is required." });
    }

    const safeFilename = createManagedFilename(file.filename, ALLOWED_VIDEO_EXTENSIONS);
    const destPath = path.join(paths.uploadsDir, safeFilename);
    if (!isPathInsideDirectory(destPath, paths.uploadsDir)) {
      return reply.code(403).send({ error: "Invalid upload destination." });
    }

    try {
      await pipeline(file.file, fs.createWriteStream(destPath));
      if (file.file.truncated) {
        fs.rmSync(destPath, { force: true });
        return reply.code(413).send({ error: "Uploaded video exceeds maximum allowed size." });
      }
    } catch (err) {
      fs.rmSync(destPath, { force: true });
      throw err;
    }

    const stat = fs.statSync(destPath);
    let probeResult = null;
    try {
      probeResult = await engine.probeMedia(destPath);
    } catch (err) {
      fs.rmSync(destPath, { force: true });
      return reply.code(400).send({
        error: `Uploaded file failed media probing: ${(err as Error).message}`,
      });
    }

    const source = db.mediaSources.create({
      id: `src-${crypto.randomUUID()}`,
      kind: "upload",
      displayName: path.basename(file.filename || safeFilename),
      storedPath: destPath,
      mimeType: file.mimetype || VIDEO_MIME_TYPES[path.extname(safeFilename).toLowerCase()] || "video/mp4",
      sizeBytes: stat.size,
      probe: probeResult,
      createdAt: new Date().toISOString(),
    });

    return reply.code(201).send({ mediaSource: sanitizePublicSource(source) });
  });

  // Register an existing local recording only if inside Settings.allowedSourceDirs
  app.post("/api/v1/media/register-local", async (request, reply) => {
    const parsed = RegisterLocalMediaBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid local media registration payload." });
    }

    const settings = db.settings.get();
    const allowedDirs = settings?.allowedSourceDirs || paths.defaultAllowedSourceDirs;
    const safePath = assertPathInsideAnyDirectory(
      parsed.data.filePath,
      allowedDirs,
      "source recording",
    );
    sanitizeExtension(safePath, ALLOWED_VIDEO_EXTENSIONS);

    if (!fs.existsSync(safePath) || !fs.statSync(safePath).isFile()) {
      return reply.code(404).send({ error: "Source recording file was not found." });
    }

    const probeResult = await engine.probeMedia(safePath);
    const stat = fs.statSync(safePath);
    const ext = path.extname(safePath).toLowerCase();

    const existing = db.mediaSources.list().find(item =>
      item.kind === "library" && item.storedPath === safePath && item.sizeBytes === stat.size);
    if (existing) {
      const updated = db.mediaSources.updateProbe(existing.id, probeResult);
      return { mediaSource: sanitizePublicSource(updated!) };
    }
    const source = db.mediaSources.create({
      id: `src-${crypto.randomUUID()}`,
      kind: "library",
      displayName: path.basename(safePath),
      storedPath: safePath,
      mimeType: VIDEO_MIME_TYPES[ext] || "video/mp4",
      sizeBytes: stat.size,
      probe: probeResult,
      createdAt: new Date().toISOString(),
    });

    return reply.code(201).send({ mediaSource: sanitizePublicSource(source) });
  });

  // Safe, rights-aware remote URL ingestion (SSRF-guarded, local yt-dlp or direct video fetch)
  app.post("/api/v1/media/import-url", async (request, reply) => {
    const parsed = ImportUrlMediaBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid URL import payload", details: parsed.error.issues });
    }
    if (!parsed.data.rightsConfirmed) {
      return reply.code(400).send({ error: "Explicit rights confirmation is required before importing from a URL." });
    }

    const safeUrl = assertSafeRemoteMediaUrl(parsed.data.url);
    const id = crypto.randomUUID();
    const outMp4 = path.join(paths.uploadsDir, `${id}.mp4`);
    if (!isPathInsideDirectory(outMp4, paths.uploadsDir)) {
      return reply.code(403).send({ error: "Invalid import destination." });
    }

    const importMethod = "direct-http";
    try {
      if (!ALLOWED_VIDEO_EXTENSIONS.has(path.extname(safeUrl.pathname).toLowerCase())) {
        return reply.code(400).send({ error: "This link is a web page, not a direct video file. For your own YouTube videos use YouTube Studio or Takeout, then upload the MP4. For other sources use an authorized direct media file URL. Platform-page downloads are not supported in this Alpha." });
      }
      await downloadPublicVideo(safeUrl.toString(), outMp4);

      const probeResult = await engine.probeMedia(outMp4);
      const stat = fs.statSync(outMp4);
      const displayName = parsed.data.title
        ? `${parsed.data.title.replace(/[^\w\-. ]+/g, "_")}.mp4`
        : path.basename(safeUrl.pathname) || `url-import-${id.slice(0, 8)}.mp4`;

      const source = db.mediaSources.create({
        id: `src-${crypto.randomUUID()}`,
        kind: "upload",
        displayName,
        storedPath: outMp4,
        mimeType: "video/mp4",
        sizeBytes: stat.size,
        probe: probeResult,
        createdAt: new Date().toISOString(),
      });
      return reply.code(201).send({ mediaSource: sanitizePublicSource(source), importMethod });
    } catch (err) {
      fs.rmSync(outMp4, { force: true });
      return reply.code(400).send({ error: `Imported URL failed media probing: ${(err as Error).message}` });
    }
  });

  // List registered media sources + scan configured allowed local source directories safely
  app.get("/api/v1/media/library", async () => {
    const registered = db.mediaSources.list().map(sanitizePublicSource);
    const settings = db.settings.get();
    const allowedDirs = settings?.allowedSourceDirs || paths.defaultAllowedSourceDirs;

    const availableLibraryFiles: Array<{ displayName: string; filePath: string; sizeBytes: number }> = [];
    for (const dir of allowedDirs) {
      if (!fs.existsSync(dir)) continue;
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!ALLOWED_VIDEO_EXTENSIONS.has(ext)) continue;
        const full = path.join(dir, entry.name);
        if (!isPathInsideDirectory(full, dir)) continue;
        const stat = fs.statSync(full);
        availableLibraryFiles.push({
          displayName: entry.name,
          filePath: full,
          sizeBytes: stat.size,
        });
      }
    }

    return {
      mediaSources: registered,
      libraryFiles: availableLibraryFiles.slice(0, 100),
    };
  });

  app.post("/api/v1/media/probe", async (request, reply) => {
    const parsed = ProbeMediaBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "sourceId is required." });
    }
    const source = db.mediaSources.getById(parsed.data.sourceId);
    if (!source) {
      return reply.code(404).send({ error: "Media source not found." });
    }

    const allowedRoots = [
      paths.uploadsDir,
      ...(db.settings.get()?.allowedSourceDirs || paths.defaultAllowedSourceDirs),
    ];
    assertPathInsideAnyDirectory(source.storedPath, allowedRoots, "media source");

    const probe = await engine.probeMedia(source.storedPath);
    const updated = db.mediaSources.updateProbe(source.id, probe)!;
    return { mediaSource: sanitizePublicSource(updated), probe };
  });

  app.post<{
    Params: { sourceId: string };
    Body: {
      startSeconds?: number;
      endSeconds?: number;
      sampleCount?: number;
      refresh?: boolean;
      invalidateCache?: boolean;
      manualSourceBox?: { x: number; y: number; width: number; height: number } | null;
    };
  }>("/api/v1/media/:sourceId/detect-facecam", async (request, reply) => {
    const source = db.mediaSources.getById(request.params.sourceId);
    if (!source) {
      return reply.code(404).send({ error: "Media source not found." });
    }
    const allowedRoots = [
      paths.uploadsDir,
      ...(db.settings.get()?.allowedSourceDirs || paths.defaultAllowedSourceDirs),
    ];
    const safePath = assertPathInsideAnyDirectory(source.storedPath, allowedRoots, "media source");

    const startSeconds =
      typeof request.body?.startSeconds === "number" && request.body.startSeconds >= 0
        ? Number(request.body.startSeconds)
        : undefined;
    const endSeconds =
      typeof request.body?.endSeconds === "number" && request.body.endSeconds > 0
        ? Number(request.body.endSeconds)
        : undefined;
    const sampleCount =
      typeof request.body?.sampleCount === "number"
        ? Math.max(3, Math.min(25, Math.round(request.body.sampleCount)))
        : 11;
    const refresh = Boolean(request.body?.refresh || request.body?.invalidateCache);
    const manualBox = request.body?.manualSourceBox ?? null;

    const cacheKey = `facecam:${source.id}:${startSeconds?.toFixed(2) ?? "auto"}:${endSeconds?.toFixed(2) ?? "auto"}:${sampleCount}`;
    const streamKey = `facecam:stream:${source.id}`;

    // Explicit manual sourceBox ALWAYS wins & updates stream-level cache cleanly
    if (manualBox) {
      const detection = await engine.detectFacecam(safePath, {
        manualSourceBox: manualBox,
      });
      const now = new Date().toISOString();
      db.analysisCache.upsert({
        cacheKey,
        mediaSourceId: source.id,
        kind: "facecam",
        resultJson: JSON.stringify(detection),
        createdAt: now,
      });
      db.analysisCache.upsert({
        cacheKey: streamKey,
        mediaSourceId: source.id,
        kind: "facecam",
        resultJson: JSON.stringify(detection),
        createdAt: now,
      });
      return {
        mediaSource: sanitizePublicSource(source),
        detection,
        cached: false,
      };
    }

    if (!refresh) {
      const hit = db.analysisCache.get(cacheKey);
      if (hit) {
        return {
          mediaSource: sanitizePublicSource(source),
          detection: JSON.parse(hit.resultJson),
          cached: true,
        };
      }

      // Check stream-level cache when querying a new interval on the same source recording
      const streamHit = db.analysisCache.get(streamKey);
      if (streamHit) {
        const streamDet = JSON.parse(streamHit.resultJson) as {
          status?: string;
          fallbackReason?: string;
          sourceBox?: { x: number; y: number; width: number; height: number } | null;
        };
        if (streamDet.fallbackReason === "manual_override") {
          return {
            mediaSource: sanitizePublicSource(source),
            detection: { ...streamDet, streamCacheUsed: true },
            cached: true,
          };
        }
        if (streamDet.status === "detected" && streamDet.sourceBox) {
          // Scene-dependent validation: fast 3-frame confirmation before reusing stream box
          const quickCheck = await engine.detectFacecam(safePath, {
            startSeconds,
            endSeconds,
            sampleCount: 3,
            allowModelDownload: false,
          });
          const qb = quickCheck.sourceBox;
          const sb = streamDet.sourceBox;
          const boxMatches =
            quickCheck.status === "detected" &&
            qb &&
            Math.abs(qb.x - sb.x) <= 0.08 &&
            Math.abs(qb.y - sb.y) <= 0.08;
          if (boxMatches) {
            const reused = { ...streamDet, streamCacheUsed: true };
            db.analysisCache.upsert({
              cacheKey,
              mediaSourceId: source.id,
              kind: "facecam",
              resultJson: JSON.stringify(reused),
              createdAt: new Date().toISOString(),
            });
            return {
              mediaSource: sanitizePublicSource(source),
              detection: reused,
              cached: true,
            };
          }
        }
      }
    }

    const detection = await engine.detectFacecam(safePath, {
      startSeconds,
      endSeconds,
      sampleCount,
      allowModelDownload: false,
    });
    const now = new Date().toISOString();
    db.analysisCache.upsert({
      cacheKey,
      mediaSourceId: source.id,
      kind: "facecam",
      resultJson: JSON.stringify(detection),
      createdAt: now,
    });
    if (detection.status === "detected" || refresh) {
      db.analysisCache.upsert({
        cacheKey: streamKey,
        mediaSourceId: source.id,
        kind: "facecam",
        resultJson: JSON.stringify(detection),
        createdAt: now,
      });
    }
    return {
      mediaSource: sanitizePublicSource(source),
      detection,
      cached: false,
    };
  });

  app.post<{
    Params: { sourceId: string };
    Body: {
      startSeconds?: number;
      endSeconds?: number;
      model?: "tiny" | "base" | "small" | "medium";
      language?: string;
      hinglish?: boolean;
      profanityFilter?: boolean;
      maxWordsPerLine?: number;
      maxCharsPerCue?: number;
      maxPauseSeconds?: number;
      breakOnSentenceEnd?: boolean;
      cueHoldMs?: number;
      refresh?: boolean;
    };
  }>("/api/v1/media/:sourceId/transcribe", async (request, reply) => {
    const source = db.mediaSources.getById(request.params.sourceId);
    if (!source) {
      return reply.code(404).send({ error: "Media source not found." });
    }
    const allowedRoots = [
      paths.uploadsDir,
      ...(db.settings.get()?.allowedSourceDirs || paths.defaultAllowedSourceDirs),
    ];
    const safePath = assertPathInsideAnyDirectory(source.storedPath, allowedRoots, "media source");

    const startSeconds =
      typeof request.body?.startSeconds === "number" && request.body.startSeconds >= 0
        ? Number(request.body.startSeconds)
        : 0;
    const dur = source.probe?.durationSeconds ?? 30;
    const endSeconds =
      typeof request.body?.endSeconds === "number" && request.body.endSeconds > startSeconds
        ? Number(request.body.endSeconds)
        : Math.min(startSeconds + 60, dur > startSeconds ? dur : startSeconds + 30);

    const model = request.body?.model && ["tiny", "base", "small", "medium"].includes(request.body.model)
      ? request.body.model
      : "base";
    const language = (request.body?.language || "auto").trim() || "auto";
    const hinglish = Boolean(request.body?.hinglish);
    const profanityFilter = Boolean(request.body?.profanityFilter);
    const maxWordsPerLine =
      typeof request.body?.maxWordsPerLine === "number"
        ? Math.max(1, Math.min(8, Math.round(request.body.maxWordsPerLine)))
        : 4;
    const maxCharsPerCue =
      typeof request.body?.maxCharsPerCue === "number"
        ? Math.max(8, Math.min(64, Math.round(request.body.maxCharsPerCue)))
        : 28;
    const maxPauseSeconds =
      typeof request.body?.maxPauseSeconds === "number"
        ? Math.max(0.15, Math.min(2.5, Number(request.body.maxPauseSeconds)))
        : 0.6;
    const breakOnSentenceEnd = request.body?.breakOnSentenceEnd !== false;
    const cueHoldMs =
      typeof request.body?.cueHoldMs === "number"
        ? Math.max(0, Math.min(800, Math.round(request.body.cueHoldMs)))
        : 150;
    const refresh = Boolean(request.body?.refresh);

    const cacheKey = `transcript:v3:${source.id}:${startSeconds.toFixed(2)}:${endSeconds.toFixed(2)}:${model}:${language}:${hinglish}:${profanityFilter}:${maxWordsPerLine}:${maxCharsPerCue}:${maxPauseSeconds.toFixed(2)}:${breakOnSentenceEnd}:${cueHoldMs}`;
    if (!refresh) {
      const hit = db.analysisCache.get(cacheKey);
      if (hit) {
        return {
          mediaSource: sanitizePublicSource(source),
          transcript: JSON.parse(hit.resultJson),
          cached: true,
        };
      }
    }

    const transcript = await engine.transcribeClip(safePath, {
      startSeconds,
      endSeconds,
      model,
      language,
      hinglish,
      profanityFilter,
      maxWordsPerLine,
      maxCharsPerCue,
      maxPauseSeconds,
      breakOnSentenceEnd,
      cueHoldMs,
    });
    db.analysisCache.upsert({
      cacheKey,
      mediaSourceId: source.id,
      kind: "transcript",
      resultJson: JSON.stringify(transcript),
      createdAt: new Date().toISOString(),
    });
    return {
      mediaSource: sanitizePublicSource(source),
      transcript,
      cached: false,
    };
  });

  app.post<{
    Params: { sourceId: string };
    Body: {
      targetDurationSeconds?: number;
      minDurationSeconds?: number;
      maxDurationSeconds?: number;
      candidateCount?: number;
      includeSpeech?: boolean;
      density?: "low" | "normal" | "high";
      dedupeIou?: number;
      refresh?: boolean;
    };
  }>("/api/v1/media/:sourceId/suggest-highlights", async (request, reply) => {
    const source = db.mediaSources.getById(request.params.sourceId);
    if (!source) {
      return reply.code(404).send({ error: "Media source not found." });
    }
    const allowedRoots = [
      paths.uploadsDir,
      ...(db.settings.get()?.allowedSourceDirs || paths.defaultAllowedSourceDirs),
    ];
    const safePath = assertPathInsideAnyDirectory(source.storedPath, allowedRoots, "media source");

    const targetDurationSeconds =
      typeof request.body?.targetDurationSeconds === "number" && request.body.targetDurationSeconds >= 5
        ? Math.min(120, Number(request.body.targetDurationSeconds))
        : 28;
    const minDurationSeconds =
      typeof request.body?.minDurationSeconds === "number" && request.body.minDurationSeconds >= 3
        ? Math.min(targetDurationSeconds, Number(request.body.minDurationSeconds))
        : Math.min(15, targetDurationSeconds);
    const maxDurationSeconds =
      typeof request.body?.maxDurationSeconds === "number" && request.body.maxDurationSeconds >= targetDurationSeconds
        ? Math.min(180, Number(request.body.maxDurationSeconds))
        : Math.max(45, targetDurationSeconds);
    const candidateCount =
      typeof request.body?.candidateCount === "number"
        ? Math.max(1, Math.min(10, Math.round(request.body.candidateCount)))
        : 5;
    const includeSpeech = Boolean(request.body?.includeSpeech);
    const density =
      request.body?.density && ["low", "normal", "high"].includes(request.body.density)
        ? request.body.density
        : "normal";
    const dedupeIou =
      typeof request.body?.dedupeIou === "number"
        ? Math.max(0.05, Math.min(0.9, Number(request.body.dedupeIou)))
        : 0.4;
    const refresh = Boolean(request.body?.refresh);

    const cacheKey = `highlights:v3:${source.id}:${targetDurationSeconds.toFixed(1)}:${minDurationSeconds.toFixed(1)}:${maxDurationSeconds.toFixed(1)}:${candidateCount}:${density}:${dedupeIou.toFixed(2)}:${includeSpeech}`;
    if (!refresh) {
      const hit = db.analysisCache.get(cacheKey);
      if (hit) {
        return {
          mediaSource: sanitizePublicSource(source),
          highlights: JSON.parse(hit.resultJson),
          cached: true,
        };
      }
    }

    const highlights = await engine.suggestHighlights(safePath, {
      targetDurationSeconds,
      minDurationSeconds,
      maxDurationSeconds,
      candidateCount,
      includeSpeech,
      density,
      dedupeIou,
    });
    db.analysisCache.upsert({
      cacheKey,
      mediaSourceId: source.id,
      kind: "highlights",
      resultJson: JSON.stringify(highlights),
      createdAt: new Date().toISOString(),
    });
    return {
      mediaSource: sanitizePublicSource(source),
      highlights,
      cached: false,
    };
  });

  app.post<{
    Params: { sourceId: string };
    Body: { startSeconds?: number; endSeconds?: number };
  }>("/api/v1/media/:sourceId/timeline-assets", async (request, reply) => {
    const source = db.mediaSources.getById(request.params.sourceId);
    if (!source) {
      return reply.code(404).send({ error: "Media source not found." });
    }
    if (!engine.generateTimelineAssets) {
      return reply.code(501).send({ error: "Timeline asset generation unavailable." });
    }
    const allowedRoots = [
      paths.uploadsDir,
      ...(db.settings.get()?.allowedSourceDirs || paths.defaultAllowedSourceDirs),
    ];
    const safePath = assertPathInsideAnyDirectory(source.storedPath, allowedRoots, "media source");
    const dur = source.probe?.durationSeconds ?? 30;
    const startSeconds = Math.max(0, Number(request.body?.startSeconds ?? 0));
    const endSeconds = Math.max(startSeconds + 0.2, Math.min(dur || 60, Number(request.body?.endSeconds ?? dur)));
    const key = `${source.id}-${startSeconds.toFixed(1)}-${endSeconds.toFixed(1)}`.replace(/[^a-zA-Z0-9_-]/g, "_");
    const outDir = path.join(paths.scratchDir, "timeline-cache", key);
    const manifestPath = path.join(outDir, "timeline.json");
    let manifest: { startSeconds: number; endSeconds: number; thumbnails: string[]; waveform: number[] };
    if (fs.existsSync(manifestPath)) {
      manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    } else {
      manifest = await engine.generateTimelineAssets(safePath, startSeconds, endSeconds, outDir);
    }
    return {
      cacheKey: key,
      startSeconds: manifest.startSeconds,
      endSeconds: manifest.endSeconds,
      waveform: manifest.waveform,
      thumbnailUrls: manifest.thumbnails.map(
        (f) => `/api/v1/media/${encodeURIComponent(source.id)}/timeline-thumb/${encodeURIComponent(key)}/${encodeURIComponent(f)}`,
      ),
    };
  });

  app.get<{ Params: { sourceId: string; cacheKey: string; file: string } }>(
    "/api/v1/media/:sourceId/timeline-thumb/:cacheKey/:file",
    async (request, reply) => {
      const { cacheKey, file } = request.params;
      if (!/^[a-zA-Z0-9_-]+$/.test(cacheKey) || !/^thumb_\d+\.jpg$/.test(file)) {
        return reply.code(400).send({ error: "Invalid thumbnail identifier." });
      }
      const cacheRoot = path.join(paths.scratchDir, "timeline-cache");
      const target = path.join(cacheRoot, cacheKey, file);
      if (!isPathInsideDirectory(target, cacheRoot) || !fs.existsSync(target)) {
        return reply.code(404).send({ error: "Timeline thumbnail not found." });
      }
      reply.header("Content-Type", "image/jpeg");
      reply.header("Cache-Control", "public, max-age=3600");
      return reply.send(fs.readFileSync(target));
    },
  );

  app.post<{
    Params: { sourceId: string };
    Body: {
      startSeconds?: number;
      endSeconds?: number;
      clipTimeSeconds?: number;
      preset: CreatorPreset;
      captionCues?: CaptionCue[];
      editPlan?: EditPlan | null;
    };
  }>("/api/v1/media/:sourceId/preview-frame", async (request, reply) => {
    const source = db.mediaSources.getById(request.params.sourceId);
    if (!source) {
      return reply.code(404).send({ error: "Media source not found." });
    }
    if (!engine.renderPreviewFrame) {
      return reply.code(501).send({ error: "Exact preview frame rendering unavailable." });
    }
    const allowedRoots = [
      paths.uploadsDir,
      ...(db.settings.get()?.allowedSourceDirs || paths.defaultAllowedSourceDirs),
    ];
    const safePath = assertPathInsideAnyDirectory(source.storedPath, allowedRoots, "media source");
    const startSeconds = Math.max(0, Number(request.body?.startSeconds ?? 0));
    const endSeconds = Math.max(startSeconds + 0.2, Number(request.body?.endSeconds ?? startSeconds + 5));
    const clipTimeSeconds = Math.max(0, Number(request.body?.clipTimeSeconds ?? 0));
    const preset = request.body?.preset;
    if (!preset) {
      return reply.code(400).send({ error: "preset is required." });
    }
    const frameId = `frame-${crypto.randomUUID()}`;
    const outPng = path.join(paths.scratchDir, `${frameId}.png`);
    const spec: ClipJobSpec = {
      schemaVersion: "1.0.0",
      jobId: frameId,
      inputPath: safePath,
      outputPath: outPng,
      startSeconds,
      endSeconds,
      preset,
      cueTimeBase: "clip",
      captionCues: request.body?.captionCues ?? [],
      editPlan: request.body?.editPlan ?? null,
      encoding: {
        encoder: "libx264",
        preset: "fast",
        crf: 21,
        audioBitrateKbps: 192,
        audioSampleRateHz: 48000,
      },
    };
    try {
      await engine.renderPreviewFrame(spec, clipTimeSeconds, outPng);
      const pngBytes = fs.readFileSync(outPng);
      reply.header("Content-Type", "image/png");
      return reply.send(pngBytes);
    } finally {
      if (fs.existsSync(outPng)) fs.unlinkSync(outPng);
    }
  });

  app.get<{ Params: { sourceId: string } }>("/api/v1/media/stream/:sourceId", async (request, reply) => {
    const source = db.mediaSources.getById(request.params.sourceId);
    if (!source) {
      return reply.code(404).send({ error: "Media source not found." });
    }
    const allowedRoots = [
      paths.uploadsDir,
      ...(db.settings.get()?.allowedSourceDirs || paths.defaultAllowedSourceDirs),
    ];
    const safePath = assertPathInsideAnyDirectory(source.storedPath, allowedRoots, "media source");
    const ext = path.extname(safePath).toLowerCase();
    return streamVideoFile(request, reply, safePath, VIDEO_MIME_TYPES[ext] || "video/mp4");
  });

  // Exports listing & video streaming/downloading
  app.get("/api/v1/exports", async () => {
    const jobs = db.mediaJobs.listCompleted().map((job) => {
      const clipRequest = db.clipRequests.getById(job.clipRequestId);
      return {
        job: sanitizeJobForPublic(job),
        clipRequest,
      };
    });
    return { exports: jobs };
  });

  app.get<{ Params: { jobId: string } }>("/api/v1/exports/:jobId/video", async (request, reply) => {
    const job = db.mediaJobs.getById(request.params.jobId);
    if (!job || !job.outputPath) {
      return reply.code(404).send({ error: "Rendered export not found." });
    }
    const allowedOutputs = [
      paths.defaultOutputDir,
      ...(db.settings.get()?.outputDir ? [db.settings.get()!.outputDir] : []),
    ];
    const safePath = assertPathInsideAnyDirectory(job.outputPath, allowedOutputs, "export video");
    return streamVideoFile(request, reply, safePath, "video/mp4");
  });

  app.get<{ Params: { jobId: string } }>("/api/v1/exports/:jobId/download", async (request, reply) => {
    const job = db.mediaJobs.getById(request.params.jobId);
    if (!job || !job.outputPath) {
      return reply.code(404).send({ error: "Rendered export not found." });
    }
    const allowedOutputs = [
      paths.defaultOutputDir,
      ...(db.settings.get()?.outputDir ? [db.settings.get()!.outputDir] : []),
    ];
    const safePath = assertPathInsideAnyDirectory(job.outputPath, allowedOutputs, "export video");
    return streamVideoFile(request, reply, safePath, "video/mp4", path.basename(safePath));
  });
}
