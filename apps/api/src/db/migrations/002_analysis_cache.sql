-- Open Stream Clipper Phase 2.2 Analysis Cache (Facecam, Transcript, Highlights)
-- Requires PRAGMA foreign_keys = ON

CREATE TABLE IF NOT EXISTS media_analysis_cache (
  cache_key TEXT PRIMARY KEY,
  media_source_id TEXT NOT NULL REFERENCES media_sources(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('facecam', 'transcript', 'highlights')),
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_analysis_cache_media ON media_analysis_cache(media_source_id, kind);
