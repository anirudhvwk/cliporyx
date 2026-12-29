import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { CreatorPreset } from "@open-stream-clipper/contracts";
import type {
  AppSettingsRecord,
  ClipRequestRecord,
  CreatorWorkspace,
  MediaJobStatus,
  ReviewEventRecord,
} from "@open-stream-clipper/contracts/domain";
import type {
  AnalysisCacheEntry,
  ClipRequestFilter,
  InternalMediaJobRecord,
  InternalMediaSourceRecord,
  PersistenceAdapter,
  PresetRecord,
} from "./adapter.js";

function mapCreatorRow(row: Record<string, unknown>): CreatorWorkspace {
  const logoAssetId = (row.logo_asset_id as string | null) ?? null;
  return {
    id: String(row.id),
    name: String(row.name),
    handle: String(row.handle),
    platform: String(row.platform) as CreatorWorkspace["platform"],
    bio: String(row.bio ?? ""),
    logoAssetId,
    logoUrl: logoAssetId ? `/api/v1/assets/logos/${logoAssetId}` : null,
    branding: JSON.parse(String(row.branding_json)),
    defaultPresetId: (row.default_preset_id as string | null) ?? null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapPresetRow(row: Record<string, unknown>): PresetRecord {
  const spec = JSON.parse(String(row.spec_json)) as CreatorPreset;
  return {
    id: String(row.id),
    name: String(row.name),
    creatorWorkspaceId: (row.creator_workspace_id as string | null) ?? null,
    isSystem: Number(row.is_system) === 1,
    templateId: String(row.template_id),
    spec,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapMediaSourceRow(row: Record<string, unknown>): InternalMediaSourceRecord {
  return {
    id: String(row.id),
    kind: String(row.kind) as InternalMediaSourceRecord["kind"],
    displayName: String(row.display_name),
    storedPath: String(row.stored_path),
    sizeBytes: Number(row.size_bytes),
    mimeType: (row.mime_type as string | null) ?? null,
    probe: row.probe_json ? JSON.parse(String(row.probe_json)) : null,
    createdAt: String(row.created_at),
  };
}

function mapClipRequestRow(row: Record<string, unknown>): ClipRequestRecord {
  return {
    id: String(row.id),
    sourcePlatform: String(row.source_platform) as ClipRequestRecord["sourcePlatform"],
    sourceMediaId: (row.source_media_id as string | null) ?? null,
    sourceLabel: String(row.source_label),
    title: String(row.title),
    startSeconds: Number(row.start_seconds),
    endSeconds: Number(row.end_seconds),
    durationSeconds: Number(row.duration_seconds),
    requesterName: (row.requester_name as string | null) ?? null,
    creatorWorkspaceId: String(row.creator_workspace_id),
    presetId: String(row.preset_id),
    presetOverride: row.preset_override_json ? JSON.parse(String(row.preset_override_json)) : null,
    captionCues: JSON.parse(String(row.caption_cues_json || "[]")),
    editPlan: row.edit_plan_json ? JSON.parse(String(row.edit_plan_json)) : null,
    status: String(row.status) as ClipRequestRecord["status"],
    approvalStatus: String(row.approval_status) as ClipRequestRecord["approvalStatus"],
    reviewNote: (row.review_note as string | null) ?? null,
    latestJobId: (row.latest_job_id as string | null) ?? null,
    outputArtifactName: (row.output_artifact_name as string | null) ?? null,
    deliveredAt: (row.delivered_at as string | null) ?? null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapMediaJobRow(row: Record<string, unknown>): InternalMediaJobRecord {
  return {
    id: String(row.id),
    clipRequestId: String(row.clip_request_id),
    status: String(row.status) as MediaJobStatus,
    stage: String(row.stage) as InternalMediaJobRecord["stage"],
    progressPercent: Number(row.progress_percent),
    message: String(row.message ?? ""),
    encoderUsed: (row.encoder_used as string | null) ?? null,
    outputPath: (row.output_path as string | null) ?? null,
    verification: row.verification_json ? JSON.parse(String(row.verification_json)) : null,
    errorCode: (row.error_code as string | null) ?? null,
    errorMessage: (row.error_message as string | null) ?? null,
    jobSpec: JSON.parse(String(row.job_spec_json)),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    completedAt: (row.completed_at as string | null) ?? null,
  };
}

function mapReviewEventRow(row: Record<string, unknown>): ReviewEventRecord {
  return {
    id: String(row.id),
    clipRequestId: String(row.clip_request_id),
    action: String(row.action) as ReviewEventRecord["action"],
    note: (row.note as string | null) ?? null,
    createdAt: String(row.created_at),
  };
}

export function resolveMigrationsDirectory(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const localMigrations = path.join(here, "migrations");
  if (fs.existsSync(localMigrations)) {
    return localMigrations;
  }
  // When running compiled dist/db/sqlite-adapter.js, fall back to src/db/migrations
  return path.resolve(here, "../../src/db/migrations");
}

function mergeDefined<T extends object>(current: T, patch: Partial<T>): T {
  const next = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) {
      (next as Record<string, unknown>)[key] = value;
    }
  }
  return next;
}

export class SqliteDatabaseAdapter implements PersistenceAdapter {
  private readonly db: DatabaseSync;
  private readonly migrationsDir: string;

  constructor(dbPath: string, migrationsDir?: string) {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA foreign_keys = ON;");
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
    }
    this.migrationsDir = migrationsDir || resolveMigrationsDirectory();
  }

  public migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
    `);

    const appliedRows = this.db.prepare("SELECT id FROM schema_migrations").all() as Array<{ id: string }>;
    const appliedSet = new Set(appliedRows.map((r) => r.id));

    const files = fs
      .readdirSync(this.migrationsDir)
      .filter((name) => name.endsWith(".sql"))
      .sort();

    for (const file of files) {
      if (appliedSet.has(file)) {
        continue;
      }
      const sql = fs.readFileSync(path.join(this.migrationsDir, file), "utf8");
      this.db.exec("BEGIN;");
      try {
        this.db.exec(sql);
        this.db
          .prepare("INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)")
          .run(file, new Date().toISOString());
        this.db.exec("COMMIT;");
      } catch (err) {
        this.db.exec("ROLLBACK;");
        throw err;
      }
    }
  }

  public close(): void {
    this.db.close();
  }

  public getAppliedMigrations(): string[] {
    const rows = this.db.prepare("SELECT id FROM schema_migrations ORDER BY id ASC").all() as Array<{
      id: string;
    }>;
    return rows.map((r) => r.id);
  }

  public checkForeignKeys(): boolean {
    const fkSetting = this.db.prepare("PRAGMA foreign_keys;").get() as { foreign_keys?: number };
    const violations = this.db.prepare("PRAGMA foreign_key_check;").all();
    return Number(fkSetting.foreign_keys) === 1 && violations.length === 0;
  }

  public readonly creators: PersistenceAdapter["creators"] = {
    list: () => {
      const rows = this.db.prepare("SELECT * FROM creators ORDER BY created_at DESC").all() as Array<
        Record<string, unknown>
      >;
      return rows.map(mapCreatorRow);
    },
    getById: (id) => {
      const row = this.db.prepare("SELECT * FROM creators WHERE id = ?").get(id) as
        | Record<string, unknown>
        | undefined;
      return row ? mapCreatorRow(row) : null;
    },
    create: (creator) => {
      this.db
        .prepare(
          `INSERT INTO creators
           (id, name, handle, platform, bio, logo_asset_id, branding_json, default_preset_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          creator.id,
          creator.name,
          creator.handle,
          creator.platform,
          creator.bio,
          creator.logoAssetId ?? null,
          JSON.stringify(creator.branding),
          creator.defaultPresetId ?? null,
          creator.createdAt,
          creator.updatedAt,
        );
      return this.creators.getById(creator.id)!;
    },
    update: (id, patch) => {
      const current = this.creators.getById(id);
      if (!current) return null;
      const next = mergeDefined(current, {
        ...patch,
        branding: patch.branding ?? current.branding,
      });
      this.db
        .prepare(
          `UPDATE creators
           SET name = ?, handle = ?, platform = ?, bio = ?, logo_asset_id = ?, branding_json = ?, default_preset_id = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          next.name,
          next.handle,
          next.platform,
          next.bio,
          next.logoAssetId ?? null,
          JSON.stringify(next.branding),
          next.defaultPresetId ?? null,
          next.updatedAt,
          id,
        );
      return this.creators.getById(id);
    },
  };

  public readonly presets: PersistenceAdapter["presets"] = {
    list: (creatorWorkspaceId) => {
      const rows = creatorWorkspaceId
        ? (this.db
            .prepare(
              `SELECT * FROM presets
               WHERE creator_workspace_id IS NULL OR creator_workspace_id = ?
               ORDER BY is_system DESC, created_at DESC`,
            )
            .all(creatorWorkspaceId) as Array<Record<string, unknown>>)
        : (this.db
            .prepare("SELECT * FROM presets ORDER BY is_system DESC, created_at DESC")
            .all() as Array<Record<string, unknown>>);
      return rows.map(mapPresetRow);
    },
    getById: (id) => {
      const row = this.db.prepare("SELECT * FROM presets WHERE id = ?").get(id) as
        | Record<string, unknown>
        | undefined;
      return row ? mapPresetRow(row) : null;
    },
    create: (preset) => {
      this.db
        .prepare(
          `INSERT INTO presets (id, name, creator_workspace_id, is_system, template_id, spec_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          preset.id,
          preset.name,
          preset.creatorWorkspaceId ?? null,
          preset.isSystem ? 1 : 0,
          preset.templateId,
          JSON.stringify(preset.spec),
          preset.createdAt,
          preset.updatedAt,
        );
      return this.presets.getById(preset.id)!;
    },
    update: (id, patch) => {
      const existing = this.presets.getById(id);
      if (!existing) return null;
      this.db
        .prepare(
          `UPDATE presets
           SET name = ?, creator_workspace_id = ?, template_id = ?, spec_json = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          patch.name,
          patch.creatorWorkspaceId ?? null,
          patch.templateId,
          JSON.stringify(patch.spec),
          patch.updatedAt,
          id,
        );
      return this.presets.getById(id);
    },
    delete: (id) => {
      const res = this.db.prepare("DELETE FROM presets WHERE id = ?").run(id);
      return res.changes > 0;
    },
  };

  public readonly mediaSources: PersistenceAdapter["mediaSources"] = {
    list: () => {
      const rows = this.db
        .prepare("SELECT * FROM media_sources ORDER BY created_at DESC")
        .all() as Array<Record<string, unknown>>;
      return rows.map(mapMediaSourceRow);
    },
    getById: (id) => {
      const row = this.db.prepare("SELECT * FROM media_sources WHERE id = ?").get(id) as
        | Record<string, unknown>
        | undefined;
      return row ? mapMediaSourceRow(row) : null;
    },
    create: (source) => {
      this.db
        .prepare(
          `INSERT INTO media_sources (id, kind, display_name, stored_path, mime_type, size_bytes, probe_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          source.id,
          source.kind,
          source.displayName,
          source.storedPath,
          source.mimeType ?? null,
          source.sizeBytes,
          source.probe ? JSON.stringify(source.probe) : null,
          source.createdAt,
        );
      return this.mediaSources.getById(source.id)!;
    },
    updateProbe: (id, probe) => {
      this.db
        .prepare("UPDATE media_sources SET probe_json = ? WHERE id = ?")
        .run(JSON.stringify(probe), id);
      return this.mediaSources.getById(id);
    },
  };

  public readonly clipRequests: PersistenceAdapter["clipRequests"] = {
    list: (filter?: ClipRequestFilter) => {
      const clauses: string[] = [];
      const params: Array<string> = [];
      if (filter?.status) {
        clauses.push("status = ?");
        params.push(filter.status);
      }
      if (filter?.creatorWorkspaceId) {
        clauses.push("creator_workspace_id = ?");
        params.push(filter.creatorWorkspaceId);
      }
      if (filter?.query && filter.query.trim()) {
        clauses.push("(LOWER(title) LIKE ? OR LOWER(source_label) LIKE ? OR LOWER(COALESCE(requester_name, '')) LIKE ?)");
        const like = `%${filter.query.trim().toLowerCase()}%`;
        params.push(like, like, like);
      }
      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
      const rows = this.db
        .prepare(`SELECT * FROM clip_requests ${whereSql} ORDER BY updated_at DESC`)
        .all(...params) as Array<Record<string, unknown>>;
      return rows.map(mapClipRequestRow);
    },
    getById: (id) => {
      const row = this.db.prepare("SELECT * FROM clip_requests WHERE id = ?").get(id) as
        | Record<string, unknown>
        | undefined;
      return row ? mapClipRequestRow(row) : null;
    },
    create: (request) => {
      this.db
        .prepare(
          `INSERT INTO clip_requests (
            id, source_platform, source_media_id, source_label, title,
            start_seconds, end_seconds, duration_seconds, requester_name,
            creator_workspace_id, preset_id, preset_override_json, caption_cues_json, edit_plan_json,
            status, approval_status, review_note, latest_job_id, output_artifact_name,
            delivered_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          request.id,
          request.sourcePlatform,
          request.sourceMediaId ?? null,
          request.sourceLabel,
          request.title,
          request.startSeconds,
          request.endSeconds,
          request.durationSeconds,
          request.requesterName ?? null,
          request.creatorWorkspaceId,
          request.presetId,
          request.presetOverride ? JSON.stringify(request.presetOverride) : null,
          JSON.stringify(request.captionCues ?? []),
          request.editPlan ? JSON.stringify(request.editPlan) : null,
          request.status,
          request.approvalStatus,
          request.reviewNote ?? null,
          request.latestJobId ?? null,
          request.outputArtifactName ?? null,
          request.deliveredAt ?? null,
          request.createdAt,
          request.updatedAt,
        );
      return this.clipRequests.getById(request.id)!;
    },
    update: (id, patch) => {
      const current = this.clipRequests.getById(id);
      if (!current) return null;
      const next = mergeDefined(current, patch);
      this.db
        .prepare(
          `UPDATE clip_requests SET
            title = ?,
            source_media_id = ?,
            source_label = ?,
            start_seconds = ?,
            end_seconds = ?,
            duration_seconds = ?,
            preset_id = ?,
            preset_override_json = ?,
            caption_cues_json = ?,
            edit_plan_json = ?,
            status = ?,
            approval_status = ?,
            review_note = ?,
            latest_job_id = ?,
            output_artifact_name = ?,
            delivered_at = ?,
            updated_at = ?
           WHERE id = ?`,
        )
        .run(
          next.title,
          next.sourceMediaId ?? null,
          next.sourceLabel,
          next.startSeconds,
          next.endSeconds,
          next.durationSeconds,
          next.presetId,
          next.presetOverride ? JSON.stringify(next.presetOverride) : null,
          JSON.stringify(next.captionCues ?? []),
          next.editPlan ? JSON.stringify(next.editPlan) : null,
          next.status,
          next.approvalStatus,
          next.reviewNote ?? null,
          next.latestJobId ?? null,
          next.outputArtifactName ?? null,
          next.deliveredAt ?? null,
          next.updatedAt,
          id,
        );
      return this.clipRequests.getById(id);
    },
  };

  public readonly mediaJobs: PersistenceAdapter["mediaJobs"] = {
    getById: (id) => {
      const row = this.db.prepare("SELECT * FROM media_jobs WHERE id = ?").get(id) as
        | Record<string, unknown>
        | undefined;
      return row ? mapMediaJobRow(row) : null;
    },
    listByClipRequest: (clipRequestId) => {
      const rows = this.db
        .prepare("SELECT * FROM media_jobs WHERE clip_request_id = ? ORDER BY created_at DESC")
        .all(clipRequestId) as Array<Record<string, unknown>>;
      return rows.map(mapMediaJobRow);
    },
    listCompleted: () => {
      const rows = this.db
        .prepare("SELECT * FROM media_jobs WHERE status = 'COMPLETED' ORDER BY completed_at DESC")
        .all() as Array<Record<string, unknown>>;
      return rows.map(mapMediaJobRow);
    },
    create: (job) => {
      this.db
        .prepare(
          `INSERT INTO media_jobs (
            id, clip_request_id, status, stage, progress_percent, message,
            encoder_used, output_path, verification_json, error_code, error_message,
            job_spec_json, created_at, updated_at, completed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          job.id,
          job.clipRequestId,
          job.status,
          job.stage,
          job.progressPercent,
          job.message,
          job.encoderUsed ?? null,
          job.outputPath ?? null,
          job.verification ? JSON.stringify(job.verification) : null,
          job.errorCode ?? null,
          job.errorMessage ?? null,
          JSON.stringify(job.jobSpec),
          job.createdAt,
          job.updatedAt,
          job.completedAt ?? null,
        );
      return this.mediaJobs.getById(job.id)!;
    },
    update: (id, patch) => {
      const current = this.mediaJobs.getById(id);
      if (!current) return null;
      const next = mergeDefined(current, patch);
      this.db
        .prepare(
          `UPDATE media_jobs SET
            status = ?,
            stage = ?,
            progress_percent = ?,
            message = ?,
            encoder_used = ?,
            output_path = ?,
            verification_json = ?,
            error_code = ?,
            error_message = ?,
            updated_at = ?,
            completed_at = ?
           WHERE id = ?`,
        )
        .run(
          next.status,
          next.stage,
          next.progressPercent,
          next.message,
          next.encoderUsed ?? null,
          next.outputPath ?? null,
          next.verification ? JSON.stringify(next.verification) : null,
          next.errorCode ?? null,
          next.errorMessage ?? null,
          next.updatedAt,
          next.completedAt ?? null,
          id,
        );
      return this.mediaJobs.getById(id);
    },
  };

  public readonly reviewEvents: PersistenceAdapter["reviewEvents"] = {
    listByClipRequest: (clipRequestId) => {
      const rows = this.db
        .prepare("SELECT * FROM review_events WHERE clip_request_id = ? ORDER BY created_at DESC")
        .all(clipRequestId) as Array<Record<string, unknown>>;
      return rows.map(mapReviewEventRow);
    },
    create: (event) => {
      this.db
        .prepare(
          `INSERT INTO review_events (id, clip_request_id, action, note, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(event.id, event.clipRequestId, event.action, event.note ?? null, event.createdAt);
      return event;
    },
  };

  public readonly settings: PersistenceAdapter["settings"] = {
    get: () => {
      const row = this.db.prepare("SELECT value_json FROM app_settings WHERE key = 'app'").get() as
        | { value_json: string }
        | undefined;
      return row ? (JSON.parse(row.value_json) as AppSettingsRecord) : null;
    },
    upsert: (settings, updatedAt) => {
      this.db
        .prepare(
          `INSERT INTO app_settings (key, value_json, updated_at)
           VALUES ('app', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        )
        .run(JSON.stringify(settings), updatedAt);
      return settings;
    },
  };

  public readonly analysisCache: PersistenceAdapter["analysisCache"] = {
    get: (cacheKey) => {
      const row = this.db
        .prepare("SELECT * FROM media_analysis_cache WHERE cache_key = ?")
        .get(cacheKey) as Record<string, unknown> | undefined;
      if (!row) return null;
      return {
        cacheKey: String(row.cache_key),
        mediaSourceId: String(row.media_source_id),
        kind: String(row.kind) as AnalysisCacheEntry["kind"],
        resultJson: String(row.result_json),
        createdAt: String(row.created_at),
      };
    },
    upsert: (entry) => {
      this.db
        .prepare(
          `INSERT INTO media_analysis_cache (cache_key, media_source_id, kind, result_json, created_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(cache_key) DO UPDATE SET
             result_json = excluded.result_json,
             created_at = excluded.created_at`,
        )
        .run(
          entry.cacheKey,
          entry.mediaSourceId,
          entry.kind,
          entry.resultJson,
          entry.createdAt,
        );
      return entry;
    },
  };
}
