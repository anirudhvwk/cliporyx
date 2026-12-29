# Cliporyx `v0.1.0-alpha` Release Notes

**Repository:** `https://github.com/anirudhvwk/cliporyx`  
**Status:** Community Alpha Release (`v0.1.0-alpha`, source-only MIT distribution — `Copyright (c) 2026 Cliporyx`)

---

## Highlights & Verified Capabilities

### Core Engine & Shared Contracts
- Canonical Draft 2020-12 JSON Schemas, Pydantic v2 models (`osc_contracts`), and TypeScript/Zod types (`@open-stream-clipper/contracts`).
- Shared Python + FFmpeg rendering engine (`osc_engine`) supporting native **`9:16` (`1080×1920`)** and **`1:1` (`1080×1080`)** MP4 exports via NVIDIA NVENC (`h264_nvenc`) or CPU `libx264`.
- **9 built-in layout presets** and **20 caption presets** (`CAPTION_PRESET_CATALOG` / `CAPTION_PRESET_LIBRARY`), including `purple-active-word`.
- **Editing DNA Policies:**
  - **V1 Stable Default (`Start-Cliporyx.cmd`):** Standard `editing-dna-v1.json` composition and deterministic highlight/caption/QC flow.
  - **Experimental Reference Mode (`Start-Cliporyx-Reference.cmd`):** Opt-in `OSC_EDITING_DNA_V2=1` + `OSC_REFERENCE_LAYOUT=1` enabling Reference R2 expanded vertical gameplay framing, preserved owner-approved `1:1` square composition, per-interval facecam recheck, and bounded ASR gap recovery.

### Web Studio & Local Control Plane
- Three accessible entry flows: **Surprise Me** (collapsed advanced disclosures, Vertical/Square selector, language selector, polling & clean job cancel), **AI Assisted**, and **Manual Studio**.
- Interactive `9:16` and `1:1` WYSIWYG canvas (`VerticalCanvasPreview.tsx`), independent source webcam crop editor (`SourceCropEditor.tsx`), multi-track timeline (`StudioTimeline.tsx` with `Split Clip`, `Trim In/Out`, per-SFX removal, Undo/Redo), and **Exact Python Engine Frame** preview.
- **Consent-Gated AI Director:** Local deterministic director by default, plus optional `openai-compatible` (FreeLLMAPI `model="auto"`) or `gemini-api` direction requiring per-request `allowExternalTransfer: true` and falling back cleanly on error.
- **Review-First Workflow:** Automatic pipelines always stop at `READY_FOR_REVIEW` (`approvalStatus: "PENDING"`), never self-approving or publishing automatically.

---

## Known Alpha Limitations

- **Automatic Camera Separation:** Works automatically when a stable corner webcam can be cleanly isolated from protected HUD regions without scene cuts to full-frame facecam. Multi-scene recordings or HUD-adjacent webcams conservatively retain the embedded source camera or flag `NEEDS_REVIEW` instead of duplicating cameras cleanly across cuts.
- **Dynamic Zoom:** Dynamic reaction zoom events are selectively suppressed or filtered when they would compound a cropped Reference panel or risk clipping protected HUD zones (`NEEDS_REVIEW`).
- **Real-Footage Speech Captions:** Silent tracks return `0` fabricated cues and clean English tracks achieve strong word timing, while low-SNR gameplay, mixed SFX, fast crosstalk, Hindi, and mixed Hinglish speech frequently require human verification/correction in Studio (`needsReview`). Burned-in captions present inside source recordings are kept separate in the lower matte rather than erased.
- **Watch-Page URL Imports Unsupported:** Platform watch pages (YouTube, Instagram, Twitch, Kick) are rejected at HTTP 400 with actionable instructions to download your own MP4 via YouTube Studio / Takeout. Only direct public-IPv4 video URLs (`<= 500 MiB`, no redirects) with rights confirmation are supported.
- **Source-Baked Webcams:** Single-track recordings with baked-in cameras cannot cleanly reconstruct background gameplay behind the webcam; asymmetrical source crop or retained full-width framing is used by default (`eraseSourceWebcam` `delogo` remains opt-in experimental).
