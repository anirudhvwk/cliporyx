import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { ClipRequestStatus } from "@open-stream-clipper/contracts";
import type { ClipRequestRecord } from "@open-stream-clipper/contracts/domain";
import type { PersistenceAdapter } from "../../db/adapter.js";
import {
  CreateClipRequestSchema,
  RenderRequestBodySchema,
  UpdateClipRequestSchema,
} from "../../validation/schemas.js";
import { LocalProcessJobRunner, sanitizeJobForPublic } from "../media-jobs/job-runner.js";

const VALID_STATUS_FILTER = new Set<ClipRequestStatus>([
  "NEW_REQUEST",
  "QUEUED",
  "PROCESSING",
  "READY_FOR_REVIEW",
  "APPROVED",
  "DELIVERED",
]);

function validateSourceTimestampBounds(
  durationSeconds: number | undefined | null,
  startSeconds: number,
  endSeconds: number,
): string | null {
  if (!durationSeconds || durationSeconds <= 0) {
    return null;
  }
  if (startSeconds >= durationSeconds) {
    return `startSeconds (${startSeconds}s) must be less than source duration (${durationSeconds.toFixed(2)}s).`;
  }
  if (endSeconds > durationSeconds + 0.05) {
    return `endSeconds (${endSeconds}s) exceeds source duration (${durationSeconds.toFixed(2)}s).`;
  }
  return null;
}

export function registerClipRequestRoutes(
  app: FastifyInstance,
  db: PersistenceAdapter,
  jobRunner: LocalProcessJobRunner,
): void {
  app.get<{
    Querystring: { status?: string; creatorId?: string; q?: string };
  }>("/api/v1/clip-requests", async (request, reply) => {
    const { status, creatorId, q } = request.query;
    if (status && !VALID_STATUS_FILTER.has(status as ClipRequestStatus)) {
      return reply.code(400).send({ error: `Invalid status filter '${status}'.` });
    }
    const items = db.clipRequests.list({
      status: status ? (status as ClipRequestStatus) : undefined,
      creatorWorkspaceId: creatorId || undefined,
      query: q || undefined,
    });
    return { clipRequests: items };
  });

  app.post("/api/v1/clip-requests", async (request, reply) => {
    const parsed = CreateClipRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid clip request payload", details: parsed.error.issues });
    }
    const data = parsed.data;

    const creator = db.creators.getById(data.creatorWorkspaceId);
    if (!creator) {
      return reply.code(400).send({ error: `Creator workspace '${data.creatorWorkspaceId}' not found.` });
    }

    const preset = db.presets.getById(data.presetId);
    if (!preset) {
      return reply.code(400).send({ error: `Preset '${data.presetId}' not found.` });
    }

    let sourceLabel = data.sourceLabel || "Manual Clip Request";
    if (data.sourceMediaId) {
      const source = db.mediaSources.getById(data.sourceMediaId);
      if (!source) {
        return reply.code(400).send({ error: `Media source '${data.sourceMediaId}' not found.` });
      }
      const tsErr = validateSourceTimestampBounds(
        source.probe?.durationSeconds,
        data.startSeconds,
        data.endSeconds,
      );
      if (tsErr) {
        return reply.code(400).send({ error: tsErr });
      }
      sourceLabel = data.sourceLabel || source.displayName;
    }

    const now = new Date().toISOString();
    const record: ClipRequestRecord = {
      id: `req-${crypto.randomUUID()}`,
      sourcePlatform: data.sourcePlatform,
      sourceMediaId: data.sourceMediaId ?? null,
      sourceLabel,
      title: data.title,
      startSeconds: data.startSeconds,
      endSeconds: data.endSeconds,
      durationSeconds: Number((data.endSeconds - data.startSeconds).toFixed(4)),
      requesterName: data.requesterName ?? null,
      creatorWorkspaceId: creator.id,
      presetId: preset.id,
      presetOverride: data.presetOverride ?? null,
      captionCues: data.captionCues,
      status: "NEW_REQUEST",
      approvalStatus: "PENDING",
      reviewNote: null,
      latestJobId: null,
      outputArtifactName: null,
      deliveredAt: null,
      createdAt: now,
      updatedAt: now,
    };

    const created = db.clipRequests.create(record);
    return reply.code(201).send({ clipRequest: created });
  });

  app.get<{ Params: { id: string } }>("/api/v1/clip-requests/:id", async (request, reply) => {
    const clipRequest = db.clipRequests.getById(request.params.id);
    if (!clipRequest) {
      return reply.code(404).send({ error: "Clip request not found." });
    }
    const jobs = db.mediaJobs.listByClipRequest(clipRequest.id).map(sanitizeJobForPublic);
    const reviewEvents = db.reviewEvents.listByClipRequest(clipRequest.id);
    return { clipRequest, jobs, reviewEvents };
  });

  app.patch<{ Params: { id: string } }>("/api/v1/clip-requests/:id", async (request, reply) => {
    const current = db.clipRequests.getById(request.params.id);
    if (!current) {
      return reply.code(404).send({ error: "Clip request not found." });
    }
    if (current.status === "QUEUED" || current.status === "PROCESSING") {
      return reply.code(409).send({ error: "Cannot edit clip request while rendering is active." });
    }

    const parsed = UpdateClipRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid clip request update", details: parsed.error.issues });
    }
    const data = parsed.data;

    if (data.presetId && !db.presets.getById(data.presetId)) {
      return reply.code(400).send({ error: `Preset '${data.presetId}' not found.` });
    }
    let sourceLabel = data.sourceLabel;
    if (data.sourceMediaId) {
      const source = db.mediaSources.getById(data.sourceMediaId);
      if (!source) {
        return reply.code(400).send({ error: `Media source '${data.sourceMediaId}' not found.` });
      }
      sourceLabel = sourceLabel ?? source.displayName;
    }

    const nextStart = data.startSeconds ?? current.startSeconds;
    const nextEnd = data.endSeconds ?? current.endSeconds;
    if (nextEnd <= nextStart) {
      return reply.code(400).send({ error: "endSeconds must be greater than startSeconds." });
    }
    const targetMediaId = data.sourceMediaId !== undefined ? data.sourceMediaId : current.sourceMediaId;
    if (targetMediaId) {
      const source = db.mediaSources.getById(targetMediaId);
      const tsErr = validateSourceTimestampBounds(source?.probe?.durationSeconds, nextStart, nextEnd);
      if (tsErr) {
        return reply.code(400).send({ error: tsErr });
      }
    }

    const updated = db.clipRequests.update(current.id, {
      title: data.title,
      sourceMediaId: data.sourceMediaId,
      sourceLabel,
      startSeconds: nextStart,
      endSeconds: nextEnd,
      durationSeconds: Number((nextEnd - nextStart).toFixed(4)),
      presetId: data.presetId,
      presetOverride: data.presetOverride,
      captionCues: data.captionCues,
      updatedAt: new Date().toISOString(),
    });
    return { clipRequest: updated };
  });

  app.post<{ Params: { id: string } }>("/api/v1/clip-requests/:id/render", async (request, reply) => {
    const current = db.clipRequests.getById(request.params.id);
    if (!current) {
      return reply.code(404).send({ error: "Clip request not found." });
    }
    if (current.status === "QUEUED" || current.status === "PROCESSING") {
      return reply.code(409).send({ error: "A render job is already queued or processing for this clip." });
    }
    if (current.status === "DELIVERED") {
      return reply.code(409).send({ error: "Delivered clips are locked; create a new clip request to re-render." });
    }

    const parsed = RenderRequestBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid render options", details: parsed.error.issues });
    }

    const opts = parsed.data;
    const nextStart = opts?.startSeconds ?? current.startSeconds;
    const nextEnd = opts?.endSeconds ?? current.endSeconds;
    if (nextEnd <= nextStart) {
      return reply.code(400).send({ error: "endSeconds must be greater than startSeconds." });
    }
    if (current.sourceMediaId) {
      const source = db.mediaSources.getById(current.sourceMediaId);
      const tsErr = validateSourceTimestampBounds(source?.probe?.durationSeconds, nextStart, nextEnd);
      if (tsErr) {
        return reply.code(400).send({ error: tsErr });
      }
    }

    const patched =
      opts &&
      (opts.presetOverride !== undefined ||
        opts.captionCues !== undefined ||
        opts.startSeconds !== undefined ||
        opts.endSeconds !== undefined)
        ? db.clipRequests.update(current.id, {
            startSeconds: nextStart,
            endSeconds: nextEnd,
            durationSeconds: Number((nextEnd - nextStart).toFixed(4)),
            presetOverride:
              opts.presetOverride !== undefined ? opts.presetOverride : current.presetOverride,
            captionCues: opts.captionCues !== undefined ? opts.captionCues : current.captionCues,
            updatedAt: new Date().toISOString(),
          })!
        : current;

    const creator = db.creators.getById(patched.creatorWorkspaceId);
    const preset = db.presets.getById(patched.presetId);
    if (!creator || !preset) {
      return reply.code(400).send({ error: "Creator workspace or preset for this clip no longer exists." });
    }

    const basePreset = patched.presetOverride ?? preset.spec;

    try {
      const enqueued = jobRunner.enqueueRender(patched, creator, basePreset, opts?.encoder);
      return reply.code(202).send(enqueued);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });
}
