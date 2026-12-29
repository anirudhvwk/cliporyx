import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { CreatorPreset } from "@open-stream-clipper/contracts";
import type { RuntimePaths } from "../../config/paths.js";
import type { PersistenceAdapter } from "../../db/adapter.js";
import { CreatePresetSchema, UpdatePresetSchema } from "../../validation/schemas.js";
import type { EngineClient } from "../media-jobs/engine-client.js";

export function registerPresetRoutes(
  app: FastifyInstance,
  db: PersistenceAdapter,
  paths?: RuntimePaths,
  engine?: EngineClient,
): void {
  app.get<{ Querystring: { creatorId?: string } }>("/api/v1/presets", async (request) => {
    const presets = db.presets.list(request.query.creatorId);
    return { presets };
  });

  app.post("/api/v1/presets", async (request, reply) => {
    const parsed = CreatePresetSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid preset payload", details: parsed.error.issues });
    }

    const data = parsed.data;
    if (data.creatorWorkspaceId && !db.creators.getById(data.creatorWorkspaceId)) {
      return reply.code(400).send({ error: `Creator workspace '${data.creatorWorkspaceId}' not found.` });
    }

    const id = `preset-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const spec: CreatorPreset = {
      ...data.spec,
      id,
      name: data.name,
      creatorWorkspaceId: data.creatorWorkspaceId ?? null,
    };

    const created = db.presets.create({
      id,
      name: data.name,
      creatorWorkspaceId: data.creatorWorkspaceId ?? null,
      isSystem: false,
      templateId: spec.templateId,
      spec,
      createdAt: now,
      updatedAt: now,
    });
    return reply.code(201).send({ preset: created });
  });

  app.put<{ Params: { id: string } }>("/api/v1/presets/:id", async (request, reply) => {
    const existing = db.presets.getById(request.params.id);
    if (!existing) {
      return reply.code(404).send({ error: "Preset not found." });
    }

    const parsed = UpdatePresetSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid preset update payload", details: parsed.error.issues });
    }

    const data = parsed.data;
    const creatorId =
      data.creatorWorkspaceId !== undefined ? data.creatorWorkspaceId : existing.creatorWorkspaceId;
    if (creatorId && !db.creators.getById(creatorId)) {
      return reply.code(400).send({ error: `Creator workspace '${creatorId}' not found.` });
    }

    const nextName = data.name ?? data.spec.name ?? existing.name;
    const nextSpec: CreatorPreset = {
      ...data.spec,
      id: existing.id,
      name: nextName,
      creatorWorkspaceId: creatorId ?? null,
    };

    const updated = db.presets.update(existing.id, {
      name: nextName,
      creatorWorkspaceId: creatorId ?? null,
      templateId: nextSpec.templateId,
      spec: nextSpec,
      updatedAt: new Date().toISOString(),
    });
    return { preset: updated };
  });

  app.delete<{ Params: { id: string } }>("/api/v1/presets/:id", async (request, reply) => {
    const existing = db.presets.getById(request.params.id);
    if (!existing) {
      return reply.code(404).send({ error: "Preset not found." });
    }
    if (existing.isSystem) {
      return reply.code(409).send({ error: "Built-in system presets cannot be deleted." });
    }

    try {
      const deleted = db.presets.delete(existing.id);
      if (!deleted) {
        return reply.code(404).send({ error: "Preset not found." });
      }
      return { deleted: true, id: existing.id };
    } catch (err) {
      const message = (err as Error).message || "";
      if (message.includes("FOREIGN KEY")) {
        return reply
          .code(409)
          .send({ error: "Preset is currently referenced by existing clip requests." });
      }
      throw err;
    }
  });

  app.get<{ Params: { presetId: string } }>("/api/v1/presets/caption-previews/:presetId", async (request, reply) => {
    const rawId = request.params.presetId.replace(/\.png$/i, "");
    if (!/^[a-z0-9-]+$/i.test(rawId)) {
      return reply.code(400).send({ error: "Invalid caption preset ID." });
    }
    if (!paths || !engine?.generateCaptionPreviews) {
      return reply.code(501).send({ error: "Caption previews unavailable in current runtime." });
    }
    const cacheDir = path.join(paths.scratchDir, "caption-previews-v4");
    const pngPath = path.join(cacheDir, `${rawId}.png`);
    if (!fs.existsSync(pngPath)) {
      await engine.generateCaptionPreviews(cacheDir);
    }
    if (!fs.existsSync(pngPath)) {
      return reply.code(404).send({ error: "Caption preset preview not found." });
    }
    reply.header("Content-Type", "image/png");
    reply.header("Cache-Control", "public, max-age=3600");
    return reply.send(fs.readFileSync(pngPath));
  });
}
