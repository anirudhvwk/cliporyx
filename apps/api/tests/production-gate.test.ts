import { describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import Fastify from "fastify";
import { registerReviewAndDeliveryRoutes } from "../src/modules/review-delivery/routes.js";
import type { PersistenceAdapter } from "../src/db/adapter.js";

describe("Production review gate", () => {
  it("requires a fresh export even after a flagged draft is corrected", async () => {
    const app: FastifyInstance = Fastify();
    const update = vi.fn();
    const db = {
      clipRequests: { getById: () => ({ status: "READY_FOR_REVIEW", latestJobId: "j", captionCues: [] }), update },
      mediaJobs: { getById: () => ({ status: "COMPLETED", jobSpec: { captionCues: [{ needsReview: true }] } }) },
    } as unknown as PersistenceAdapter;
    registerReviewAndDeliveryRoutes(app,db);
    try {
      const response = await app.inject({method:"POST",url:"/api/v1/clip-requests/c/approve", payload:{}});
      expect(response.statusCode).toBe(409);
      expect(response.json().error).toMatch(/render again/);
      expect(update).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
