# Security Policy

## Supported Scope (`v0.1.0-alpha`)

Cliporyx runs locally on the user's workstation (`127.0.0.1`). Security boundaries in `v0.1.0-alpha` focus on local filesystem confinement, subprocess safety, SSRF prevention on direct URL imports, and explicit external AI data-transfer consent.

## Built-In Safeguards

- **Path Sandboxing (`apps/api/src/config/security.ts`):** Local file registration is restricted strictly to user-configured `allowedSourceDirs` and blocks traversal outside authorized folders and logo assets.
- **Process Execution (`engine/python`):** `ffmpeg` / `ffprobe` / `osc-engine` commands are executed without shell interpolation (`shell=False`, explicit argument lists).
- **Direct URL Import Guardrails (`POST /api/v1/media/import-url`):**
  - Requires explicit `rightsConfirmed: true`.
  - Resolves and pins DNS strictly to public IPv4 addresses (blocking loopback, link-local, RFC1918 private, multicast, and IPv6 addresses).
  - Disallows HTTP redirects, validates video MIME/octet-stream types, enforces a `500 MiB` ceiling, and rejects web watch pages (e.g., YouTube/Instagram).
- **AI Transfer Privacy Gate:** External providers (`openai-compatible`, `gemini-api`) require both environment credentials configured outside the repo before launch and per-request `allowExternalTransfer: true`. Keys are never logged or persisted in SQLite.

## Reporting a Vulnerability

- **Do not** disclose sensitive exploits, leaked credentials, or private media details in public GitHub issues.
- Report security issues privately to the repository maintainers via [GitHub Security Advisories](https://github.com/anirudhvwk/cliporyx/security/advisories) or private maintainer contact with steps to reproduce using synthetic test inputs only.
- Include Cliporyx version/mode (`V1` vs `V2/Reference`), OS, Node.js/Python versions, and affected component (`apps/api`, `apps/studio`, `engine/python`).
