import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { FastifyInstance } from "fastify";
import type { CreatorWorkspace } from "@open-stream-clipper/contracts/domain";
import type { RuntimePaths } from "../../config/paths.js";
import {
  ALLOWED_LOGO_EXTENSIONS,
  assertSafeLogoAssetId,
  createManagedFilename,
  isPathInsideDirectory,
} from "../../config/security.js";
import type { PersistenceAdapter } from "../../db/adapter.js";
import { CreateCreatorSchema, UpdateCreatorSchema } from "../../validation/schemas.js";

const LOGO_MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

export function registerCreatorRoutes(
  app: FastifyInstance,
  db: PersistenceAdapter,
  paths: RuntimePaths,
): void {
  app.get("/api/v1/creators", async () => {
    return { creators: db.creators.list() };
  });

  app.get<{ Params: { id: string } }>("/api/v1/creators/:id", async (request, reply) => {
    const creator = db.creators.getById(request.params.id);
    if (!creator) {
      return reply.code(404).send({ error: "Creator workspace not found." });
    }
    const clipRequests = db.clipRequests.list({ creatorWorkspaceId: creator.id });
    const presets = db.presets.list(creator.id);
    return { creator, clipRequests, presets };
  });

  app.post("/api/v1/creators", async (request, reply) => {
    const parsed = CreateCreatorSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid creator payload", details: parsed.error.issues });
    }

    const data = parsed.data;
    if (data.defaultPresetId && !db.presets.getById(data.defaultPresetId)) {
      return reply.code(400).send({ error: `Default preset '${data.defaultPresetId}' does not exist.` });
    }

    const now = new Date().toISOString();
    const handle = data.handle.startsWith("@") ? data.handle : `@${data.handle}`;
    const creator: CreatorWorkspace = {
      id: `creator-${crypto.randomUUID()}`,
      name: data.name,
      handle,
      platform: data.platform,
      bio: data.bio,
      logoAssetId: null,
      logoUrl: null,
      branding: data.branding ?? {
        creditText: `via ${handle}`,
        creditSubtext: "Stream Highlights",
        accentColor: "#8B5CF6",
        facecamBorderColor: "#FFFFFF",
        facecamBorderWidthPx: 5,
        defaultFacecamSourceBox: { x: 0.72, y: 0.04, width: 0.24, height: 0.24 },
        captionPrimaryColor: "#FFFFFF",
        captionHighlightColor: "#FACC15",
      },
      defaultPresetId: data.defaultPresetId ?? "classic-streamer-9x16",
      createdAt: now,
      updatedAt: now,
    };

    const created = db.creators.create(creator);
    return reply.code(201).send({ creator: created });
  });

  app.patch<{ Params: { id: string } }>("/api/v1/creators/:id", async (request, reply) => {
    const existing = db.creators.getById(request.params.id);
    if (!existing) {
      return reply.code(404).send({ error: "Creator workspace not found." });
    }

    const parsed = UpdateCreatorSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid creator update payload", details: parsed.error.issues });
    }

    const data = parsed.data;
    if (data.defaultPresetId && !db.presets.getById(data.defaultPresetId)) {
      return reply.code(400).send({ error: `Default preset '${data.defaultPresetId}' does not exist.` });
    }

    const handle = data.handle
      ? data.handle.startsWith("@")
        ? data.handle
        : `@${data.handle}`
      : undefined;

    const updated = db.creators.update(existing.id, {
      name: data.name,
      handle,
      platform: data.platform,
      bio: data.bio,
      defaultPresetId: data.defaultPresetId,
      branding: data.branding ?? existing.branding,
      updatedAt: new Date().toISOString(),
    });
    return { creator: updated };
  });

  app.post<{ Params: { id: string } }>("/api/v1/creators/:id/logo", async (request, reply) => {
    const creator = db.creators.getById(request.params.id);
    if (!creator) {
      return reply.code(404).send({ error: "Creator workspace not found." });
    }

    const file = await request.file({ limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
    if (!file) {
      return reply.code(400).send({ error: "Multipart file field is required." });
    }

    const safeFilename = createManagedFilename(file.filename, ALLOWED_LOGO_EXTENSIONS);
    const destPath = path.join(paths.logosDir, safeFilename);
    if (!isPathInsideDirectory(destPath, paths.logosDir)) {
      return reply.code(403).send({ error: "Invalid logo storage path." });
    }

    try {
      await pipeline(file.file, fs.createWriteStream(destPath));
      if (file.file.truncated) {
        fs.rmSync(destPath, { force: true });
        return reply.code(413).send({ error: "Logo file exceeds 10 MB limit." });
      }
    } catch (err) {
      fs.rmSync(destPath, { force: true });
      throw err;
    }

    if (creator.logoAssetId) {
      const oldPath = path.join(paths.logosDir, creator.logoAssetId);
      if (isPathInsideDirectory(oldPath, paths.logosDir) && fs.existsSync(oldPath)) {
        fs.rmSync(oldPath, { force: true });
      }
    }

    const updated = db.creators.update(creator.id, {
      logoAssetId: safeFilename,
      updatedAt: new Date().toISOString(),
    });
    return { creator: updated };
  });

  app.get<{ Params: { assetId: string } }>("/api/v1/assets/logos/:assetId", async (request, reply) => {
    const safeId = assertSafeLogoAssetId(request.params.assetId);
    const filePath = path.join(paths.logosDir, safeId);
    if (!isPathInsideDirectory(filePath, paths.logosDir) || !fs.existsSync(filePath)) {
      return reply.code(404).send({ error: "Logo asset not found." });
    }
    const ext = path.extname(safeId).toLowerCase();
    reply.header("Content-Type", LOGO_MIME_TYPES[ext] || "application/octet-stream");
    reply.header("Cache-Control", "public, max-age=3600");
    return reply.send(fs.createReadStream(filePath));
  });
}
