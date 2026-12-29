# Local Automation & Future Architecture (Phase 2.2 → Phase 5)

## 1. Local Zero-LLM Clipping Automation (Implemented in Phase 2.2)

Cliporyx provides a reproducible, local-first automated clipping workflow that runs **without paid AI APIs, LLMs, external uploads, or cloud services**:

1. **Authoritative Python Engine (`osc_engine`)**:
   - `osc_engine.highlights.suggest_highlights` ranks non-overlapping candidate windows using:
     - 16 kHz mono PCM RMS dBFS median+MAD energy spikes (`ffmpeg` extraction)
     - Single-pass luma scene transition delta density (`-skip_frame nokey` on long streams `> 120s`)
     - Optional top-candidate Faster-Whisper speech reaction phrase density (`--speech`)
     - Setup/payoff dynamic boundary alignment (`find_dynamic_boundaries`)
   - `osc_engine.facecam_detector.detect_facecam` samples frames with OpenCV YuNet, clusters persistent corner overlays vs. in-game characters, refines seams via Sobel edge snapping, and rejects static HUD portraits (`not_detected`, `detected`, or `uncertain`).
   - `osc_engine.captions_asr.transcribe_clip_interval` produces clip-relative word timings locally with hallucination filters (`no_speech_prob`, `avg_logprob`, `compression_ratio`), plus optional Hindi→Hinglish transliteration and profanity masking.
   - `osc_engine.renderer.render_clip` produces square-pixel (`SAR 1:1`) `1080x1920` `9:16` MP4 outputs via NVIDIA NVENC (`h264_nvenc`) or `libx264`.

2. **REST API Endpoints (`apps/api`)**:
   - `POST /api/v1/media/:sourceId/suggest-highlights` (SQLite cached in `media_analysis_cache`)
   - `POST /api/v1/media/:sourceId/detect-facecam` (SQLite cached)
   - `POST /api/v1/media/:sourceId/transcribe` (SQLite cached)
   - `POST /api/v1/clip-requests/:id/generate-captions`
   - `POST /api/v1/automation/local-clip-workflow`: executes registration (enforcing `Settings.allowedSourceDirs`), probe, highlight ranking, facecam detection, preset/gameplay composition, speech captioning, Clip Request creation (`NEW_REQUEST` → `QUEUED`), and render execution.
   - **Strict Review Gate**: Rendered jobs stop exclusively at `READY_FOR_REVIEW` (`approvalStatus: "PENDING"`). Automation never self-approves or auto-delivers.

3. **Standalone Operator CLI (`scripts/local_auto_clip.mjs`)**:
   - Runnable from terminal or external coding agents via standard HTTP against the running Fastify server:
     ```powershell
     node scripts/local_auto_clip.mjs --file "C:\Streams\my-vod.mp4" --wait
     ```
   - Supports `--json` for machine-readable agent inspection.

---

## 2. Planned Architecture Boundaries for Phases 3–5 (Not Yet Implemented)

Future phases build cleanly on the shared contracts (`@open-stream-clipper/contracts`), SQLite/adapter persistence, and `LocalProcessJobRunner` without adding a second video engine:

### A. Phase 3 — Multi-Creator Collaboration
- Role-scoped workspaces (`creator`, `editor`, `agency_reviewer`) attached to existing `creator_workspaces`, `clip_requests`, and `review_events` tables.
- Request assignment, multi-pass edit notes (`CHANGES_REQUESTED`), and verified delivery targets.

### B. Phase 4 — MCP Server & AI Editing Operator
- A dedicated Model Context Protocol (MCP) adapter package (`packages/mcp-server` or `apps/mcp`) wrapping the **same REST/job endpoints** (`GET /api/v1/creators`, `POST /api/v1/media/:id/suggest-highlights`, `POST /api/v1/automation/local-clip-workflow`, `POST /api/v1/clip-requests/:id/render`).
- Write/approval/delivery tools gated behind explicit user/policy confirmation tokens so MCP assistants cannot publish clips autonomously.

### C. Phase 5 — Authorized Stream URLs, Live Chat Scoring & Rolling Buffer
- **Permission-Compliant Stream Ingestion**: Explicit creator OAuth / official YouTube, Twitch, and Kick APIs + authorized VOD/clip download only when permitted (never bypassing DRM or auth walls).
- **Local Rolling Replay Buffer**: Ring-buffer companion integrating with OBS WebSocket / local replay folders so live `!clip 60` chat triggers materialize bounded local MP4 segments into `allowedSourceDirs`, immediately reusing `POST /api/v1/automation/local-clip-workflow`.
- **Chat Velocity Signal**: Plugs directly into `HighlightSignalBreakdown` alongside `audioEnergyZ`, `speechDensity`, and `sceneChangeDensity` as an additional weighted ranking feature (`chat_velocity_z`).
