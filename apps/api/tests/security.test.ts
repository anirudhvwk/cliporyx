import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALLOWED_VIDEO_EXTENSIONS,
  assertPathInsideAnyDirectory,
  assertSafeLogoAssetId,
  assertSafeUserDirectory,
  sanitizeExtension,
  SecurityPathError,
} from "../src/config/security.js";
import { buildApp } from "../src/app.js";

describe("Security & Filesystem Path Guardrails", () => {
  it("blocks path traversal and paths outside allowed directories", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osc-sec-"));
    try {
      const allowed = path.join(tmp, "allowed");
      fs.mkdirSync(allowed, { recursive: true });
      const validFile = path.join(allowed, "clip.mp4");
      fs.writeFileSync(validFile, "dummy");

      expect(assertPathInsideAnyDirectory(validFile, [allowed])).toBe(fs.realpathSync(validFile));

      const escaped = path.join(allowed, "..", "outside.mp4");
      expect(() => assertPathInsideAnyDirectory(escaped, [allowed])).toThrow(SecurityPathError);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("prevents configuring repoRoot or system directories as media/output dirs", () => {
    const fakeRepo = path.resolve("C:/fake-repo");
    expect(() => assertSafeUserDirectory(path.join(fakeRepo, "user-media"), fakeRepo)).toThrow(
      SecurityPathError,
    );
    const sysDir = process.platform === "win32" ? "C:\\Windows\\Temp" : "/etc";
    expect(() => assertSafeUserDirectory(sysDir, fakeRepo)).toThrow(SecurityPathError);
    expect(() => assertSafeUserDirectory("relative/path", fakeRepo)).toThrow(SecurityPathError);
  });

  it("validates extensions and logo asset IDs strictly", () => {
    expect(sanitizeExtension("stream.MKV", ALLOWED_VIDEO_EXTENSIONS)).toBe(".mkv");
    expect(() => sanitizeExtension("payload.exe", ALLOWED_VIDEO_EXTENSIONS)).toThrow(
      SecurityPathError,
    );
    expect(() => assertSafeLogoAssetId("../evil.png")).toThrow(SecurityPathError);
    expect(assertSafeLogoAssetId("a1b2c3d4-1234-5678-abcd-ef0123456789.png")).toContain(".png");
  });

  it("rejects registering arbitrary local files outside allowedSourceDirs via API", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osc-sec-api-"));
    const allowedDir = path.join(tmp, "allowed-videos");
    const secretDir = path.join(tmp, "forbidden");
    fs.mkdirSync(allowedDir, { recursive: true });
    fs.mkdirSync(secretDir, { recursive: true });
    const secretVideo = path.join(secretDir, "private.mp4");
    fs.writeFileSync(secretVideo, "secret");

    const built = await buildApp({
      paths: {
        appDataDir: path.join(tmp, "appData"),
        localDataDir: path.join(tmp, "localData"),
        dbPath: path.join(tmp, "test.db"),
        defaultOutputDir: path.join(tmp, "exports"),
        defaultAllowedSourceDirs: [allowedDir],
      },
      seedDefaultCreator: false,
    });

    try {
      const res = await built.app.inject({
        method: "POST",
        url: "/api/v1/media/register-local",
        payload: { filePath: secretVideo },
      });
      expect(res.statusCode).toBe(403);
    } finally {
      await built.app.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("validates PATCH edit-plan strictly and blocks arbitrary musicTrackPath traversal", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osc-sec-ep-"));
    const allowedDir = path.join(tmp, "allowed");
    fs.mkdirSync(allowedDir, { recursive: true });

    const built = await buildApp({
      paths: {
        appDataDir: path.join(tmp, "appData"),
        localDataDir: path.join(tmp, "localData"),
        dbPath: path.join(tmp, "test.db"),
        defaultOutputDir: path.join(tmp, "exports"),
        defaultAllowedSourceDirs: [allowedDir],
      },
      seedDefaultCreator: true,
    });

    try {
      const creators = built.db.creators.list();
      const presets = built.db.presets.list();
      const reqRes = await built.app.inject({
        method: "POST",
        url: "/api/v1/clip-requests",
        payload: {
          title: "Security EditPlan Check",
          creatorWorkspaceId: creators[0].id,
          presetId: presets[0].id,
          startSeconds: 0,
          endSeconds: 5,
        },
      });
      expect(reqRes.statusCode).toBe(201);
      const reqId = reqRes.json().clipRequest.id;

      // Rejects invalid out-of-range scale (e.g. 9.0)
      const badScaleRes = await built.app.inject({
        method: "PATCH",
        url: `/api/v1/clip-requests/${reqId}/edit-plan`,
        payload: {
          editPlan: {
            schemaVersion: "1.0.0",
            intensity: "balanced",
            removeDeadSpace: false,
            keepSegments: [],
            zoomEvents: [{ startSeconds: 0, endSeconds: 1, target: "gameplay", scale: 9.0, anchorX: 0.5, anchorY: 0.5, easing: "linear", reason: "bad" }],
            speedSegments: [],
            colorGrade: { enabled: false, brightness: 0, contrast: 1, saturation: 1, gamma: 1 },
            audio: { normalizeLoudness: true, targetLufs: -14, musicTrackPath: null, musicVolumeDb: -22, duckMusicUnderSpeech: true },
            recommendation: {
              providerUsed: "local-deterministic", modelUsed: "test", externalTransferAllowed: false,
              intensity: "balanced", recommendedTemplateId: "classic-streamer-pro", recommendedCaptionPresetId: "clean-pro",
              recommendedCaptionVerticalPosNorm: 0.79, emphasisWordIndicesByCue: {}, rationale: "ok", fallbackReason: null,
            },
          },
        },
      });
      expect(badScaleRes.statusCode).toBe(400);

      // Rejects arbitrary musicTrackPath outside allowedSourceDirs
      const badMusicRes = await built.app.inject({
        method: "PATCH",
        url: `/api/v1/clip-requests/${reqId}/edit-plan`,
        payload: {
          editPlan: {
            schemaVersion: "1.0.0",
            intensity: "balanced",
            removeDeadSpace: false,
            keepSegments: [],
            zoomEvents: [],
            speedSegments: [],
            colorGrade: { enabled: false, brightness: 0, contrast: 1, saturation: 1, gamma: 1 },
            audio: { normalizeLoudness: true, targetLufs: -14, musicTrackPath: "C:\\Windows\\System32\\evil.mp3", musicVolumeDb: -22, duckMusicUnderSpeech: true },
            recommendation: {
              providerUsed: "local-deterministic", modelUsed: "test", externalTransferAllowed: false,
              intensity: "balanced", recommendedTemplateId: "classic-streamer-pro", recommendedCaptionPresetId: "clean-pro",
              recommendedCaptionVerticalPosNorm: 0.79, emphasisWordIndicesByCue: {}, rationale: "ok", fallbackReason: null,
            },
          },
        },
      });
      expect(badMusicRes.statusCode).toBe(403);

      // URL import blocks unconfirmed rights, non-HTTP schemes, and private/loopback SSRF targets
      const noRights = await built.app.inject({
        method: "POST",
        url: "/api/v1/media/import-url",
        payload: { url: "https://example.com/clip.mp4", rightsConfirmed: false },
      });
      expect(noRights.statusCode).toBe(400);

      const fileScheme = await built.app.inject({
        method: "POST",
        url: "/api/v1/media/import-url",
        payload: { url: "file:///C:/Windows/System32/cmd.exe", rightsConfirmed: true },
      });
      expect(fileScheme.statusCode).toBe(403);

      const loopbackUrl = await built.app.inject({
        method: "POST",
        url: "/api/v1/media/import-url",
        payload: { url: "http://127.0.0.1:4010/secret.mp4", rightsConfirmed: true },
      });
      expect(loopbackUrl.statusCode).toBe(403);

      const privateIpUrl = await built.app.inject({
        method: "POST",
        url: "/api/v1/media/import-url",
        payload: { url: "http://192.168.1.50/clip.mp4", rightsConfirmed: true },
      });
      expect(privateIpUrl.statusCode).toBe(403);
    } finally {
      await built.app.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
