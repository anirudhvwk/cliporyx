import crypto from "node:crypto";
import fs from "node:fs";
import type { FastifyInstance } from "fastify";
import type { PersistenceAdapter } from "../../db/adapter.js";
import { ReviewDecisionBodySchema } from "../../validation/schemas.js";

export function registerReviewAndDeliveryRoutes(
  app: FastifyInstance,
  db: PersistenceAdapter,
): void {
  app.post<{ Params: { id: string } }>("/api/v1/clip-requests/:id/approve", async (request, reply) => {
    const clipRequest = db.clipRequests.getById(request.params.id);
    if (!clipRequest) {
      return reply.code(404).send({ error: "Clip request not found." });
    }
    if (clipRequest.status !== "READY_FOR_REVIEW") {
      return reply.code(409).send({
        error: `Clip request must be READY_FOR_REVIEW before approval (current: ${clipRequest.status}).`,
      });
    }

    const latest = clipRequest.latestJobId ? db.mediaJobs.getById(clipRequest.latestJobId) : null;
    if (!latest || latest.status !== "COMPLETED" ||
        latest.jobSpec.captionCues?.some(cue => cue.needsReview) ||
        clipRequest.captionCues?.some(cue => cue.needsReview)) {
      return reply.code(409).send({ error: "Verify flagged captions and render again before approval." });
    }
    const parsed = ReviewDecisionBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid approval payload", details: parsed.error.issues });
    }

    const now = new Date().toISOString();
    const updated = db.clipRequests.update(clipRequest.id, {
      status: "APPROVED",
      approvalStatus: "APPROVED",
      reviewNote: parsed.data.note ?? null,
      updatedAt: now,
    })!;

    const reviewEvent = db.reviewEvents.create({
      id: `rev-${crypto.randomUUID()}`,
      clipRequestId: clipRequest.id,
      action: "APPROVED",
      note: parsed.data.note ?? null,
      createdAt: now,
    });

    return { clipRequest: updated, reviewEvent };
  });

  app.post<{ Params: { id: string } }>(
    "/api/v1/clip-requests/:id/request-changes",
    async (request, reply) => {
      const clipRequest = db.clipRequests.getById(request.params.id);
      if (!clipRequest) {
        return reply.code(404).send({ error: "Clip request not found." });
      }
      if (clipRequest.status !== "READY_FOR_REVIEW" && clipRequest.status !== "APPROVED") {
        return reply.code(409).send({
          error: `Corrections can only be requested when READY_FOR_REVIEW or APPROVED (current: ${clipRequest.status}).`,
        });
      }

      const parsed = ReviewDecisionBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: "Invalid review note payload", details: parsed.error.issues });
      }

      const now = new Date().toISOString();
      const updated = db.clipRequests.update(clipRequest.id, {
        status: "READY_FOR_REVIEW",
        approvalStatus: "CHANGES_REQUESTED",
        reviewNote: parsed.data.note ?? "Corrections requested",
        updatedAt: now,
      })!;

      const reviewEvent = db.reviewEvents.create({
        id: `rev-${crypto.randomUUID()}`,
        clipRequestId: clipRequest.id,
        action: "CHANGES_REQUESTED",
        note: parsed.data.note ?? "Corrections requested",
        createdAt: now,
      });

      return { clipRequest: updated, reviewEvent };
    },
  );

  app.post<{ Params: { id: string } }>("/api/v1/clip-requests/:id/deliver", async (request, reply) => {
    const clipRequest = db.clipRequests.getById(request.params.id);
    if (!clipRequest) {
      return reply.code(404).send({ error: "Clip request not found." });
    }
    if (clipRequest.status !== "APPROVED") {
      return reply.code(409).send({
        error: `Clip request must be APPROVED before delivery (current: ${clipRequest.status}).`,
      });
    }
    if (!clipRequest.latestJobId) {
      return reply.code(409).send({ error: "Clip request has no completed render job to deliver." });
    }
    const latestJob = db.mediaJobs.getById(clipRequest.latestJobId);
    if (!latestJob || latestJob.status !== "COMPLETED" || !latestJob.outputPath || !fs.existsSync(latestJob.outputPath)) {
      return reply.code(409).send({ error: "Rendered MP4 export file is missing." });
    }

    if (latestJob.jobSpec.captionCues?.some(c => c.needsReview) || clipRequest.captionCues?.some(c => c.needsReview)) {
      return reply.code(409).send({ error: "Unverified captions require correction and a fresh render." });
    }
    const parsed = ReviewDecisionBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid delivery payload", details: parsed.error.issues });
    }

    const now = new Date().toISOString();
    const updated = db.clipRequests.update(clipRequest.id, {
      status: "DELIVERED",
      approvalStatus: "APPROVED",
      deliveredAt: now,
      updatedAt: now,
    })!;

    const reviewEvent = db.reviewEvents.create({
      id: `rev-${crypto.randomUUID()}`,
      clipRequestId: clipRequest.id,
      action: "DELIVERED",
      note: parsed.data.note ?? `Delivered ${clipRequest.outputArtifactName || "clip.mp4"}`,
      createdAt: now,
    });

    return { clipRequest: updated, reviewEvent };
  });
}
