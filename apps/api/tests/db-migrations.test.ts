import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_CLASSIC_STREAMER_PRESET } from "@open-stream-clipper/contracts";
import { createRuntimePaths } from "../src/config/paths.js";
import { seedDatabase } from "../src/db/seed.js";
import { SqliteDatabaseAdapter } from "../src/db/sqlite-adapter.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("SQLite Persistence Adapter & Migrations", () => {
  it("applies 001_initial.sql idempotently with foreign keys enabled", () => {
    const tmp = makeTempDir("osc-db-");
    try {
      const dbPath = path.join(tmp, "app.db");
      const adapter = new SqliteDatabaseAdapter(dbPath);
      adapter.migrate();
      adapter.migrate(); // idempotent

      expect(adapter.getAppliedMigrations()).toEqual([
        "001_initial.sql",
        "002_analysis_cache.sql",
        "003_edit_plans.sql",
      ]);
      expect(adapter.checkForeignKeys()).toBe(true);

      const paths = createRuntimePaths({
        appDataDir: path.join(tmp, "appData"),
        localDataDir: path.join(tmp, "localData"),
        dbPath,
        defaultOutputDir: path.join(tmp, "exports"),
        defaultAllowedSourceDirs: [path.join(tmp, "sources")],
      });
      seedDatabase(adapter, paths, { seedDefaultCreator: true });

      const presets = adapter.presets.list();
      expect(presets.map((p) => p.id)).toEqual(
        expect.arrayContaining([
          "classic-streamer-9x16",
          "classic-streamer-pro",
          "split-vertical-9x16",
          "gameplay-focus-9x16",
          "reference-cinema-9x16",
          "blurred-backdrop-9x16",
        ]),
      );
      expect(adapter.creators.list().length).toBe(1);
      adapter.close();
      const reopened = new SqliteDatabaseAdapter(dbPath);
      try {
        reopened.migrate();
        const custom = { ...presets[0], id: "saved-layout", name: "My saved layout", isSystem: false };
        reopened.presets.create(custom);
        reopened.presets.delete("blurred-backdrop-9x16");
        seedDatabase(reopened, paths);
        expect(reopened.presets.getById(custom.id)).toEqual(custom);
        expect(reopened.presets.getById("blurred-backdrop-9x16")).toMatchObject({ isSystem: true });
        expect(reopened.creators.list().map(c => c.id)).toEqual(["creator-starter"]);
      } finally {
        reopened.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("enforces foreign key constraints on clip_requests and presets", () => {
    const tmp = makeTempDir("osc-fk-");
    try {
      const adapter = new SqliteDatabaseAdapter(path.join(tmp, "fk.db"));
      adapter.migrate();
      const now = new Date().toISOString();

      adapter.presets.create({
        id: "p-sys",
        name: "System",
        creatorWorkspaceId: null,
        isSystem: true,
        templateId: "classic-streamer-9x16",
        spec: DEFAULT_CLASSIC_STREAMER_PRESET,
        createdAt: now,
        updatedAt: now,
      });
      adapter.creators.create({
        id: "c-1",
        name: "Creator One",
        handle: "@CreatorOne",
        platform: "twitch",
        bio: "",
        logoAssetId: null,
        logoUrl: null,
        branding: {
          creditText: "via @CreatorOne",
          accentColor: "#8B5CF6",
          facecamBorderColor: "#FFFFFF",
          facecamBorderWidthPx: 5,
          captionPrimaryColor: "#FFFFFF",
          captionHighlightColor: "#FACC15",
        },
        defaultPresetId: "p-sys",
        createdAt: now,
        updatedAt: now,
      });

      adapter.clipRequests.create({
        id: "req-fk",
        sourcePlatform: "local",
        sourceMediaId: null,
        sourceLabel: "test.mp4",
        title: "FK test",
        startSeconds: 0,
        endSeconds: 5,
        durationSeconds: 5,
        creatorWorkspaceId: "c-1",
        presetId: "p-sys",
        presetOverride: null,
        captionCues: [],
        status: "NEW_REQUEST",
        approvalStatus: "PENDING",
        createdAt: now,
        updatedAt: now,
      });

      expect(() => adapter.presets.delete("p-sys")).toThrow(/FOREIGN KEY/i);
      adapter.close();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
