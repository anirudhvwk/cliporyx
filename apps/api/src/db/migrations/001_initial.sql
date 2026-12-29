-- Open Stream Clipper Phase 2 Initial Schema
-- Requires PRAGMA foreign_keys = ON

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS creators (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  handle TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('twitch', 'youtube', 'kick', 'multi')),
  bio TEXT NOT NULL DEFAULT '',
  logo_asset_id TEXT NULL,
  branding_json TEXT NOT NULL,
  default_preset_id TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS presets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  creator_workspace_id TEXT NULL REFERENCES creators(id) ON DELETE CASCADE,
  is_system INTEGER NOT NULL DEFAULT 0,
  template_id TEXT NOT NULL,
  spec_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_presets_creator ON presets(creator_workspace_id);

CREATE TABLE IF NOT EXISTS media_sources (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('upload', 'library')),
  display_name TEXT NOT NULL,
  stored_path TEXT NOT NULL,
  mime_type TEXT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  probe_json TEXT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS clip_requests (
  id TEXT PRIMARY KEY,
  source_platform TEXT NOT NULL CHECK (
    source_platform IN ('local', 'youtube', 'twitch', 'kick', 'studio', 'desktop', 'mcp', 'manual')
  ),
  source_media_id TEXT NULL REFERENCES media_sources(id) ON DELETE SET NULL,
  source_label TEXT NOT NULL,
  title TEXT NOT NULL,
  start_seconds REAL NOT NULL CHECK (start_seconds >= 0),
  end_seconds REAL NOT NULL CHECK (end_seconds > start_seconds),
  duration_seconds REAL NOT NULL CHECK (duration_seconds > 0),
  requester_name TEXT NULL,
  creator_workspace_id TEXT NOT NULL REFERENCES creators(id) ON DELETE RESTRICT,
  preset_id TEXT NOT NULL REFERENCES presets(id) ON DELETE RESTRICT,
  preset_override_json TEXT NULL,
  caption_cues_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK (
    status IN ('NEW_REQUEST', 'QUEUED', 'PROCESSING', 'READY_FOR_REVIEW', 'APPROVED', 'DELIVERED')
  ),
  approval_status TEXT NOT NULL CHECK (
    approval_status IN ('PENDING', 'CHANGES_REQUESTED', 'APPROVED', 'REJECTED')
  ),
  review_note TEXT NULL,
  latest_job_id TEXT NULL,
  output_artifact_name TEXT NULL,
  delivered_at TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_clip_requests_creator ON clip_requests(creator_workspace_id);
CREATE INDEX IF NOT EXISTS idx_clip_requests_status ON clip_requests(status);
CREATE INDEX IF NOT EXISTS idx_clip_requests_updated ON clip_requests(updated_at DESC);

CREATE TABLE IF NOT EXISTS media_jobs (
  id TEXT PRIMARY KEY,
  clip_request_id TEXT NOT NULL REFERENCES clip_requests(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED')),
  stage TEXT NOT NULL CHECK (
    stage IN ('probing', 'preparing', 'rendering', 'verifying', 'completed', 'failed')
  ),
  progress_percent REAL NOT NULL DEFAULT 0,
  message TEXT NOT NULL DEFAULT '',
  encoder_used TEXT NULL,
  output_path TEXT NULL,
  verification_json TEXT NULL,
  error_code TEXT NULL,
  error_message TEXT NULL,
  job_spec_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT NULL
);

CREATE INDEX IF NOT EXISTS idx_media_jobs_request ON media_jobs(clip_request_id);

CREATE TABLE IF NOT EXISTS review_events (
  id TEXT PRIMARY KEY,
  clip_request_id TEXT NOT NULL REFERENCES clip_requests(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('RENDER_COMPLETED', 'APPROVED', 'CHANGES_REQUESTED', 'DELIVERED')),
  note TEXT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_review_events_request ON review_events(clip_request_id);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
