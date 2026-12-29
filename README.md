# Cliporyx (`v0.1.0-alpha`)

Open-source, MIT-licensed, local-first **Stream Clipping Studio & Automation Engine** combining local highlight ranking, facecam detection, CPU/GPU video composition, speech captions, and optional consent-gated AI direction.

No accounts, no cloud uploads by default, no mandatory watermarks, and no feature locks.

---

## Verified Capabilities (`v0.1.0-alpha`)

- **Three Studio Workflows:**
  - **Surprise Me (`Auto Clip`):** One-click local highlight ranking, facecam detection, captioning, framing, and MP4 rendering stopping at **`READY_FOR_REVIEW`** (`PENDING` manual approval).
  - **AI Assisted:** Deterministic local AI Editing Director (`local-deterministic`) with optional opt-in FreeLLMAPI (`model="auto"`) or Gemini gateway when explicit transfer consent is enabled (`allowExternalTransfer: true`).
  - **Manual Studio:** Multi-track timeline (`Split Clip`, `Trim In/Out`, `Undo/Redo`, word-level caption editing & SRT export), WYSIWYG `9:16` / `1:1` drag-and-resize canvas, and **Exact Python Engine Frame** preview.
- **Layouts, Captions & Outputs:**
  - **9 built-in layout presets** and **20 caption presets** (`CAPTION_PRESET_LIBRARY` / `CAPTION_PRESET_CATALOG`), including `purple-active-word`.
  - Native **`9:16` (`1080×1920`)** and **`1:1` (`1080×1080`)** MP4 export using local NVIDIA NVENC (`h264_nvenc`) or `libx264`.
  - **Speech Captions:** Faster-Whisper local CPU/GPU inference supporting **English**, **Hindi**, and opt-in romanized **Hinglish**, with silence/repetition gating and `needsReview` flags.
- **Editing DNA Policies:**
  - **Editing DNA V1** is the stable default (`Start-Cliporyx.cmd`).
  - **Editing DNA V2 + Reference R2** is available opt-in via `Start-Cliporyx-Reference.cmd` (`OSC_EDITING_DNA_V2=1`, `OSC_REFERENCE_LAYOUT=1`) for experimental tall-panel `9:16` composition (~35–54% height), preserved `1:1` square composition, and bounded speech gap recovery.

---

## Prerequisites

- **Node.js `>= 22.12`** (includes built-in `node:sqlite`) and `npm`
- **Python `3.12.x`** with [`uv`](https://docs.astral.sh/uv/)
- **FFmpeg & FFprobe** on `PATH` with `libass` (`ass` filter) and `libx264` (plus `h264_nvenc` if using NVIDIA NVENC). *Cliporyx invokes your local FFmpeg binary via `shell=False` and does not bundle GPL binaries, model weights, or fonts.*

---

## Quick Start (Source Installation & Launch)

```powershell
# 1. Install Python engine dependencies inside engine/python/.venv
cd engine/python
uv sync --locked

# 2. Install Node workspace dependencies and build
cd ..\..
npm ci
npm run build
```

Then start Cliporyx from the repository root:

- **First-Run Model Note:** Installing package dependencies (`uv sync --locked`, `npm ci`) and **first-run optional AI model downloads** (YuNet ONNX `~227 KB` for facecam detection and Faster-Whisper weights `tiny`/`base`/`small` for local speech transcription) may require internet access. Once dependencies and local models are installed/cached in your user directory, local editing, analysis, transcription, and MP4 rendering can operate **completely offline**.
- **Stable Default (Editing DNA V1):** Double-click **`Start-Cliporyx.cmd`** (or run `node scripts/launch.mjs`).
- **Experimental Reference Mode (V2 + Reference R2):** Double-click **`Start-Cliporyx-Reference.cmd`**. It verifies port `4010` is not already in use, sets `OSC_EDITING_DNA_V2=1` and `OSC_REFERENCE_LAYOUT=1`, rebuilds if needed, and starts Web Studio.

See [docs/INSTALLATION.md](docs/INSTALLATION.md) for development servers, cache locations, and local CLI commands.

---

## Known Limitations (`v0.1.0-alpha`)

1. **Automatic Camera Separation:** Automatic extraction of a corner webcam into a separate floating/top-center panel succeeds only when the detector finds a consistent corner camera that does not overlap protected HUD regions or shift to full-frame facecam across scene cuts. When separation cannot be verified cleanly, automatic workflows retain the embedded camera inside the gameplay frame or flag `NEEDS_REVIEW` rather than duplicating cameras.
2. **Dynamic Zoom:** Dynamic reaction zoom events may be suppressed or conservatively filtered whenever static cropping, Reference layout geometry, or protected HUD checks cannot confirm safe crop bounds. Always verify fast action clips in Studio before approving.
3. **Real-Footage Caption Accuracy:** Local Faster-Whisper and bounded gap recovery reliably suppress hallucinations on silent tracks and perform well on clean English speech, but noisy gaming audio, background SFX, rapid banter, Hindi, and mixed Hinglish speech can produce imperfect phrasing or `needsReview` flags that require manual editing before final approval. Source recordings with burned-in subtitles are kept below the gameplay frame rather than removed.
4. **Unsupported Watch-Page Imports (`YouTube` / `Instagram` / etc.):** Platform web-page scraping and authenticated/DRM downloads are **intentionally not supported**. Importing a YouTube/Instagram/etc. watch page returns guidance to download your own original MP4 from YouTube Studio or Google Takeout and upload locally. URL import accepts direct public-IPv4 video file URLs only (`<= 500 MiB`, no redirects, SSRF-blocked for private/loopback hosts) with explicit rights confirmation.
5. **Alpha Human Review Gate:** Generated clips always stop at `READY_FOR_REVIEW` (`approvalStatus: "PENDING"`) and require explicit user approval before delivery.

---

## Privacy, Security & Architecture

- **Zero Telemetry / Offline Local Operation:** Once dependencies and desired local models (`face_detection_yunet_2023mar.onnx`, Faster-Whisper weights) are installed and cached, highlight ranking, facecam detection, speech captions, `local-deterministic` direction, Studio editing, and MP4 rendering operate **offline** with zero network egress. First-run dependency installation and initial model downloads may require internet access.
- **Explicit Consent for External AI:** Using `openai-compatible` (such as a local FreeLLMAPI gateway with `model="auto"`) or `gemini-api` requires setting backend keys (`OSC_OPENAI_API_KEY` / `GEMINI_API_KEY`) prior to launch **and** enabling `allowExternalTransfer: true` per request. Only clip metadata/motion summaries/transcript text are sent (no raw video frames), and external failure falls back safely to `local-deterministic`.
- **Storage Separation:** Databases (`OSC_DATA_DIR`), logs/model weights (`OSC_LOCAL_DIR` / `OSC_MODELS_DIR`), and exports (`OSC_OUTPUT_DIR`) live outside the repository under your OS user directories.
- See [SECURITY.md](SECURITY.md) for security boundaries & vulnerability reporting, [CONTRIBUTING.md](CONTRIBUTING.md) to contribute, [docs/RELEASE-NOTES-v0.1.0-alpha.md](docs/RELEASE-NOTES-v0.1.0-alpha.md) for release details, and [docs/ROADMAP.md](docs/ROADMAP.md) for community milestones.

---

## License & Attributions

Released under the [MIT License](LICENSE) (`Copyright (c) 2026 Cliporyx`). Official repository: [github.com/anirudhvwk/cliporyx](https://github.com/anirudhvwk/cliporyx). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for upstream MIT attributions, pinned YuNet/Whisper checksums/commits, and non-bundled system prerequisites.
