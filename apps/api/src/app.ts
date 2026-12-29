import fs from "node:fs";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import { createRuntimePaths, type RuntimePaths } from "./config/paths.js";
import { assertSafeUserDirectory, SecurityPathError } from "./config/security.js";
import type { PersistenceAdapter } from "./db/adapter.js";
import { seedDatabase } from "./db/seed.js";
import { SqliteDatabaseAdapter } from "./db/sqlite-adapter.js";
import { registerClipRequestRoutes } from "./modules/clip-requests/routes.js";
import { registerAutomationRoutes } from "./modules/automation/routes.js";
import { registerCreatorRoutes } from "./modules/creators/routes.js";
import {
  PythonEngineClient,
  type EngineCapabilities,
  type EngineClient,
} from "./modules/media-jobs/engine-client.js";
import { LocalProcessJobRunner } from "./modules/media-jobs/job-runner.js";
import { registerMediaAndJobRoutes } from "./modules/media-jobs/routes.js";
import { registerPresetRoutes } from "./modules/presets/routes.js";
import { registerReviewAndDeliveryRoutes } from "./modules/review-delivery/routes.js";
import { UpdateSettingsSchema } from "./validation/schemas.js";

export interface AppBuildOptions {
  paths?: Partial<RuntimePaths>;
  db?: PersistenceAdapter;
  engine?: EngineClient;
  seedDefaultCreator?: boolean;
  serveStaticStudio?: boolean;
  logger?: boolean;
}

export interface BuiltApp {
  app: FastifyInstance;
  db: PersistenceAdapter;
  paths: RuntimePaths;
  engine: EngineClient;
  jobRunner: LocalProcessJobRunner;
}

export async function buildApp(options: AppBuildOptions = {}): Promise<BuiltApp> {
  const paths = createRuntimePaths(options.paths);
  const db = options.db ?? new SqliteDatabaseAdapter(paths.dbPath);
  db.migrate();
  seedDatabase(db, paths, { seedDefaultCreator: options.seedDefaultCreator });

  const engine =
    options.engine ??
    new PythonEngineClient({
      pythonExecutable: paths.pythonExecutable,
      enginePythonDir: paths.enginePythonDir,
      scratchDir: paths.scratchDir,
    });

  const jobRunner = new LocalProcessJobRunner(db, engine, paths);

  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 10 * 1024 * 1024,
  });

  await app.register(cors, {
    origin: [/^http:\/\/localhost:\d+$/, /^http:\/\/127\.0\.0\.1:\d+$/],
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  });

  await app.register(multipart, {
    limits: {
      fileSize: 2 * 1024 * 1024 * 1024,
      files: 1,
    },
  });

  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof SecurityPathError) {
      return reply.code(403).send({ error: err.message });
    }
    const errObj = err as { statusCode?: number; message?: string };
    const statusCode = errObj.statusCode;
    const message = err instanceof Error ? err.message : errObj.message || "Internal server error";
    if (statusCode && statusCode >= 400 && statusCode < 500) {
      return reply.code(statusCode).send({ error: message });
    }
    app.log.error(err);
    return reply.code(500).send({ error: message });
  });

  let cachedCapabilities: EngineCapabilities | null = null;

  app.get("/api/v1/health", async () => {
    if (!cachedCapabilities) {
      try {
        cachedCapabilities = await engine.getCapabilities();
      } catch {
        cachedCapabilities = null;
      }
    }
    return {
      status: "ok",
      service: "open-stream-clipper-api",
      version: "0.1.0-alpha",
      nodeVersion: process.version,
      database: {
        adapter: "sqlite",
        migrations: db.getAppliedMigrations(),
        foreignKeysEnabled: db.checkForeignKeys(),
      },
      engineCapabilities: cachedCapabilities,
    };
  });

  app.get("/api/v1/settings", async () => {
    const settings = db.settings.get()!;
    if (!cachedCapabilities) {
      try {
        cachedCapabilities = await engine.getCapabilities();
      } catch {
        cachedCapabilities = null;
      }
    }
    return {
      settings,
      capabilities: cachedCapabilities,
    };
  });

  app.put("/api/v1/settings", async (request, reply) => {
    const parsed = UpdateSettingsSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid settings payload", details: parsed.error.issues });
    }
    const current = db.settings.get()!;
    const data = parsed.data;

    let nextOutputDir = current.outputDir;
    if (data.outputDir) {
      nextOutputDir = assertSafeUserDirectory(data.outputDir, paths.repoRoot, "outputDir");
      fs.mkdirSync(nextOutputDir, { recursive: true });
    }

    let nextAllowedDirs = current.allowedSourceDirs;
    if (data.allowedSourceDirs) {
      nextAllowedDirs = data.allowedSourceDirs.map((dir) =>
        assertSafeUserDirectory(dir, paths.repoRoot, "allowedSourceDirs entry"),
      );
    }

    const updated = db.settings.upsert(
      {
        outputDir: nextOutputDir,
        allowedSourceDirs: nextAllowedDirs,
        preferredEncoder: data.preferredEncoder ?? current.preferredEncoder,
        defaultTargetFps: data.defaultTargetFps ?? current.defaultTargetFps,
      },
      new Date().toISOString(),
    );
    return { settings: updated };
  });

  registerCreatorRoutes(app, db, paths);
  registerPresetRoutes(app, db, paths, engine);
  registerClipRequestRoutes(app, db, jobRunner);
  registerMediaAndJobRoutes(app, db, paths, engine, jobRunner);
  registerAutomationRoutes(app, db, paths, engine, jobRunner);
  registerReviewAndDeliveryRoutes(app, db);

  if (options.serveStaticStudio) {
    const studioDist = path.join(paths.repoRoot, "apps", "studio", "dist");
    if (fs.existsSync(studioDist)) {
      await app.register(fastifyStatic, {
        root: studioDist,
        wildcard: true,
      });
      app.setNotFoundHandler((request, reply) => {
        if (request.url.startsWith("/api/")) {
          return reply.code(404).send({ error: "API route not found." });
        }
        if (request.url.startsWith("/assets/")) return reply.code(404).send();
        return reply.sendFile("index.html");
      });
    }
  }

  app.addHook("onClose", async () => {
    jobRunner.dispose();
    db.close();
  });

  return { app, db, paths, engine, jobRunner };
}

