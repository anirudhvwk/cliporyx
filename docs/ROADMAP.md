# Cliporyx Community Roadmap (`v0.1.0-alpha` -> Beyond)

This public roadmap tracks planned open-source engineering improvements for Cliporyx under the MIT License. All core local clipping, layout/caption presets, Studio editing, and CPU/GPU rendering remain free of mandatory watermarks and feature locks.

## Current Milestone: `v0.1.0-alpha` (Verified Community Baseline)
- Local deterministic highlight scoring, facecam detection (YuNet + Canny), and CPU/GPU FFmpeg composition (`9:16` and `1:1`).
- Web Studio (`Surprise Me`, `AI Assisted`, `Manual Studio`) with `9` layout presets, `20` caption presets, word-level caption/timeline editor, and Exact Engine Frame preview.
- English, Hindi, and opt-in romanized Hinglish local Faster-Whisper ASR with hallucination gating and `needsReview` flags.
- Editing DNA V1 stable default (`Start-Cliporyx.cmd`) plus opt-in experimental Reference R2 layout (`Start-Cliporyx-Reference.cmd`).

## Near-Term Open-Source Milestones (`v0.2.x`)
1. **Multi-Scene Camera & Dynamic Zoom Hardening:** Improve scene-cut segmentation so multi-angle recordings avoid partial corner-camera clipping and qualify dynamic zoom safety bounds reliably.
2. **Hindi & Hinglish Acoustic Tuning:** Improve code-switched speech boundary detection and confidence calibration for multi-speaker streams while keeping zero-hallucination safety.
3. **Dual-Track OBS Input Support:** First-class dual-track video support (separate gameplay track + clean webcam track) alongside baked-in single-track sources.
4. **Expanded Automated UI & Accessibility Polish:** Keyboard shortcuts, timeline zoom ergonomics, and cross-platform Linux/macOS launcher parity checks.

## Community Architecture Explorations (Planned)
- Optional local MCP adapter exposing the validated REST endpoints for coding/creator assistants with explicit confirmation tokens before write/delivery actions.
- Local OBS WebSocket replay-buffer listener dropping bounded replay MP4 files directly into user-configured `allowedSourceDirs`.
