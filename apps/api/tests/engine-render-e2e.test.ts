import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_CLASSIC_STREAMER_PRESET } from "@open-stream-clipper/contracts";
import { buildApp } from "../src/app.js";

describe("Real Python Engine + SSE + MP4 Render E2E Integration", () => {
  it("uploads synthetic stream, streams SSE progress, renders real 1080x1920 MP4, and enforces review states", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osc-real-e2e-"));
    const built = await buildApp({
      paths: {
        appDataDir: path.join(tmp, "appData"),
        localDataDir: path.join(tmp, "localData"),
        dbPath: path.join(tmp, "e2e.db"),
        defaultOutputDir: path.join(tmp, "exports"),
        defaultAllowedSourceDirs: [tmp],
      },
      seedDefaultCreator: false,
    });

    // Generate synthetic 1920x1080 stream recording + transparent PNG logo via Phase 1 synthetic helper
    const srcVideoPath = path.join(tmp, "synthetic_stream.mp4");
    const logoPngPath = path.join(tmp, "synthetic_logo.png");
    const pyScript = `
from pathlib import Path
from osc_engine.synthetic import generate_synthetic_logo_png, generate_synthetic_stream_recording
generate_synthetic_stream_recording(Path(r"${srcVideoPath}"), duration_seconds=3.0)
generate_synthetic_logo_png(Path(r"${logoPngPath}"))
`;
    const genRes = spawnSync(built.paths.pythonExecutable, ["-c", pyScript], {
      cwd: built.paths.enginePythonDir,
      shell: false,
      encoding: "utf8",
    });
    expect(genRes.status).toBe(0);

    await built.app.listen({ host: "127.0.0.1", port: 0 });
    const addr = built.app.server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Create Creator + upload logo
      const cRes = await fetch(`${baseUrl}/api/v1/creators`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Real Render Creator",
          handle: "@RealRender",
          platform: "twitch",
        }),
      });
      expect(cRes.status).toBe(201);
      const { creator } = (await cRes.json()) as { creator: { id: string } };

      const logoForm = new FormData();
      logoForm.append("file", new Blob([fs.readFileSync(logoPngPath)], { type: "image/png" }), "logo.png");
      const upLogoRes = await fetch(`${baseUrl}/api/v1/creators/${creator.id}/logo`, {
        method: "POST",
        body: logoForm,
      });
      expect(upLogoRes.status).toBe(200);

      // 2. Create reusable preset with logo, upper-right facecam, credit panel & captions
      const presetRes = await fetch(`${baseUrl}/api/v1/presets`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Creator Vertical Branded",
          creatorWorkspaceId: creator.id,
          spec: {
            ...DEFAULT_CLASSIC_STREAMER_PRESET,
            gameplay: { ...DEFAULT_CLASSIC_STREAMER_PRESET.gameplay, fitMode: "blurred-gameplay" },
            facecam: {
              ...DEFAULT_CLASSIC_STREAMER_PRESET.facecam,
              enabled: true,
              borderColor: "#FFFFFF",
              borderWidthPx: 5,
            },
            logo: {
              ...DEFAULT_CLASSIC_STREAMER_PRESET.logo,
              enabled: true,
            },
            creditPanel: {
              ...DEFAULT_CLASSIC_STREAMER_PRESET.creditPanel,
              enabled: true,
              text: "via @RealRender",
            },
          },
        }),
      });
      expect(presetRes.status).toBe(201);
      const { preset } = (await presetRes.json()) as { preset: { id: string } };

      // 3. Upload local recording securely via multipart
      const videoForm = new FormData();
      videoForm.append(
        "file",
        new Blob([fs.readFileSync(srcVideoPath)], { type: "video/mp4" }),
        "synthetic_stream.mp4",
      );
      const uploadRes = await fetch(`${baseUrl}/api/v1/media/upload`, {
        method: "POST",
        body: videoForm,
      });
      expect(uploadRes.status).toBe(201);
      const { mediaSource } = (await uploadRes.json()) as {
        mediaSource: { id: string; probe: { videoStreams: Array<{ width: number; height: number }> } };
      };
      expect(mediaSource.probe.videoStreams[0].width).toBe(1920);

      // 4. Create Clip Request
      const reqRes = await fetch(`${baseUrl}/api/v1/clip-requests`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: "Real Engine Test Clip",
          sourcePlatform: "studio",
          sourceMediaId: mediaSource.id,
          startSeconds: 0.2,
          endSeconds: 2.0,
          creatorWorkspaceId: creator.id,
          presetId: preset.id,
          captionCues: [
            {
              startSeconds: 0.1,
              endSeconds: 1.6,
              text: "REAL ENGINE RENDER",
              words: [
                { startSeconds: 0.1, endSeconds: 0.6, word: "REAL" },
                { startSeconds: 0.6, endSeconds: 1.1, word: "ENGINE" },
                { startSeconds: 1.1, endSeconds: 1.6, word: "RENDER" },
              ],
            },
          ],
        }),
      });
      expect(reqRes.status).toBe(201);
      const { clipRequest } = (await reqRes.json()) as { clipRequest: { id: string } };

      // 5. Trigger real Python render and consume live SSE stream
      const renderRes = await fetch(`${baseUrl}/api/v1/clip-requests/${clipRequest.id}/render`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(renderRes.status).toBe(202);
      const { job } = (await renderRes.json()) as { job: { id: string } };

      const sseRes = await fetch(`${baseUrl}/api/v1/jobs/${job.id}/events`);
      expect(sseRes.status).toBe(200);
      expect(sseRes.headers.get("content-type")).toContain("text/event-stream");

      const sseBody = await sseRes.text();
      const events = sseBody
        .split("\n\n")
        .map((block) => block.split("\n").find((l) => l.startsWith("data: ")))
        .filter(Boolean)
        .map((line) => JSON.parse(line!.slice(6)));

      expect(events.length).toBeGreaterThanOrEqual(2);
      const finalJob = events[events.length - 1];
      expect(finalJob.status).toBe("COMPLETED");
      expect(finalJob.progressPercent).toBe(100);
      expect(finalJob.verification.width).toBe(1080);
      expect(finalJob.verification.height).toBe(1920);
      expect(finalJob.verification.hasAudio).toBe(true);

      // 6. Verify Range video preview streaming (206 Partial Content) & READY_FOR_REVIEW state
      const videoRangeRes = await fetch(`${baseUrl}/api/v1/exports/${job.id}/video`, {
        headers: { Range: "bytes=0-1023" },
      });
      expect(videoRangeRes.status).toBe(206);
      expect(videoRangeRes.headers.get("content-type")).toBe("video/mp4");

      const checkReq = await fetch(`${baseUrl}/api/v1/clip-requests/${clipRequest.id}`);
      const checkData = (await checkReq.json()) as { clipRequest: { status: string; approvalStatus: string } };
      expect(checkData.clipRequest.status).toBe("READY_FOR_REVIEW");
      expect(checkData.clipRequest.approvalStatus).toBe("PENDING");

      // 7. Approve and deliver
      const appRes = await fetch(`${baseUrl}/api/v1/clip-requests/${clipRequest.id}/approve`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ note: "Approved in E2E" }),
      });
      expect(appRes.status).toBe(200);

      const delivRes = await fetch(`${baseUrl}/api/v1/clip-requests/${clipRequest.id}/deliver`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ note: "Delivered in E2E" }),
      });
      expect(delivRes.status).toBe(200);
      const delivJson = (await delivRes.json()) as { clipRequest: { status: string } };
      expect(delivJson.clipRequest.status).toBe("DELIVERED");
    } finally {
      await built.app.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
