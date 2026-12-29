# Contributing to Cliporyx

Thank you for helping improve Cliporyx ([github.com/anirudhvwk/cliporyx](https://github.com/anirudhvwk/cliporyx))! By contributing to this repository, you agree that your contributions will be licensed under the [MIT License](LICENSE).

## Core Principles

1. **Local-First & Consent-First:** Features must work locally without paid cloud services or API keys by default. External AI or remote transfers must require explicit opt-in consent.
2. **Respect Rights & Safety Boundaries:**
   - Do **not** add YouTube, Instagram, Twitch, or TikTok watch-page scrapers, anti-bot/CAPTCHA bypasses, or DRM circumvention.
   - Do **not** introduce telemetry, mandatory watermarks, feature locks, or paywalls.
   - Do **not** commit real user recordings, creator data, private chats, downloaded model weights (`.onnx`, `.pt`), proprietary fonts, FFmpeg binaries, API keys, or `.env` files. Use synthetic generated fixtures for all automated tests.
3. **Preserve Contract Parity:** Changes touching crop/overlay coordinates, presets, `EditPlan`, or `VisualQCReport` must update [packages/contracts](packages/contracts) across JSON Schema, Pydantic (`osc_contracts`), and TypeScript/Zod (`@open-stream-clipper/contracts`) and pass contract parity tests.

## Development Workflow

```powershell
# Python checks
cd engine/python
uv sync --locked
uv run pytest -ra

# Node checks
cd ..\..
npm ci
npm run typecheck
npm run build
npm run test:api
npm run test:studio
```

Verify both default **V1** mode (env flags unset) and opt-in **V2 / Reference** mode (`OSC_EDITING_DNA_V2=1`, `OSC_REFERENCE_LAYOUT=1`) before opening a Pull Request, and disclose any framing or ASR caveats accurately in the PR description.
