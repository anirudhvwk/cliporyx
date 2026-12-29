# Cliporyx Installation, Runtime & Privacy Guide

**Repository:** `https://github.com/anirudhvwk/cliporyx`  
**Target Release:** `v0.1.0-alpha`  
**License:** MIT (source-only distribution, `Copyright (c) 2026 Cliporyx`)

---

## 1. Prerequisites

Install these system tools before cloning or building Cliporyx:

- **Node.js `>= 22.12`** (includes built-in `node:sqlite`) and `npm`
- **Python `3.12.x`** and [`uv`](https://docs.astral.sh/uv/)
- **FFmpeg & FFprobe** on `PATH` compiled with `libass` (`ass` filter) and `libx264` (plus `h264_nvenc` if an NVIDIA GPU is present). *Cliporyx invokes your locally installed FFmpeg binary via `shell=False` and does not redistribute FFmpeg binaries.*

---

## 2. Fresh Source Installation

```powershell
# 1. Install Python engine dependencies inside engine/python/.venv
cd engine/python
uv sync --locked

# 2. Install Node workspace packages and build contracts + API + Studio
cd ..\..
npm ci
npm run build
```

Optional local AI weights remain outside the repository tree in your OS user cache:
- **YuNet Facecam ONNX (~227 KB, MIT):** Fetched once on demand when triggering facecam detection with `--allow-download` or inside Studio, verified against pinned SHA-256 `8f2383e4dd3cfbb4553ea8718107fc04557558f74383015f441965be30a5a68f`.
- **Faster-Whisper (`tiny` / `base` / `small`, MIT):** Downloaded on first speech transcription into HuggingFace user cache; inference runs on CPU `int8` by default or CUDA when available.

---

## 3. Starting Cliporyx

### Stable Default Launch (Editing DNA V1)
Double-click `Start-Cliporyx.cmd` or run:
```powershell
node scripts/launch.mjs
```
This launches the single-origin server on `http://127.0.0.1:4010` with Editing DNA V1 enabled and opens Web Studio in your browser.

### Experimental Reference Launch (V2 + Reference R2)
Double-click `Start-Cliporyx-Reference.cmd` to test opt-in Editing DNA V2 (`OSC_EDITING_DNA_V2=1`) and Reference R2 layout mode (`OSC_REFERENCE_LAYOUT=1`).
- The launcher checks whether port `4010` already has an active listener and exits safely instead of silently hitting an older running instance.
- Stop any running Cliporyx server on port `4010` before switching between `Start-Cliporyx.cmd` and `Start-Cliporyx-Reference.cmd`.

### Development Servers
```powershell
# Terminal 1
npm run dev:api

# Terminal 2
npm run dev:studio
```

---

## 4. Runtime Storage & Privacy Separation

Cliporyx keeps generated media, SQLite databases, logs, and cached weights outside the source repository (default `OpenStreamClipper` / `Videos\Open Stream Clipper` folder names are preserved for backward compatibility with existing user databases and exports):

- **Database & Settings:** `%APPDATA%\OpenStreamClipper\` (override with `OSC_DATA_DIR`)
- **Logs, Scratch & Local Models:** `%LOCALAPPDATA%\OpenStreamClipper\` (override with `OSC_LOCAL_DIR` / `OSC_MODELS_DIR`)
- **Rendered Exports:** `%USERPROFILE%\Videos\Open Stream Clipper\` (override with `OSC_OUTPUT_DIR`)

### External AI & URL Import Rules
- **Local-First Default:** Highlight scoring, YuNet facecam detection, Faster-Whisper transcription, and `local-deterministic` direction run locally with zero network egress.
- **Explicit Consent Gate:** Enabling `openai-compatible` (such as a local FreeLLMAPI gateway on `127.0.0.1:31415/v1` with `model="auto"`) or `gemini-api` requires setting backend credentials before launch (`OSC_OPENAI_API_KEY` / `GEMINI_API_KEY`) **and** enabling `allowExternalTransfer: true` per request. Only clip metadata/motion summaries/transcripts are transmitted — no raw video frames — and errors fall back cleanly to `local-deterministic`.
- **Direct URL Import (`POST /api/v1/media/import-url`):** Accepts direct HTTP/HTTPS video file URLs over public IPv4 with explicit rights confirmation, pinned DNS resolution, zero redirects, and a `500 MiB` cap. Platform watch-page URLs (such as YouTube or Instagram links) are rejected with guidance to use YouTube Studio / Takeout MP4 downloads and local upload.

---

## 5. Verification Commands

```powershell
# Python unit + contract parity + caption + E2E tests
cd engine/python
uv run pytest -ra

# Node typecheck, production build, API & Studio suites
cd ..\..
npm run typecheck
npm run build
npm run test:api
npm run test:studio
```
