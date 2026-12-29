import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_CLASSIC_STREAMER_PRESET } from "@open-stream-clipper/contracts";
import { buildApp } from "../src/app.js";
import type { EngineClient } from "../src/modules/media-jobs/engine-client.js";

function createFakeEngine(): EngineClient {
  return {
    async getCapabilities() {
      return { hasLibx264: true, hasH264Nvenc: false, preferredEncoder: "libx264" };
    },
    async probeMedia(inputPath: string) {
      return {
        path: inputPath,
        formatName: "mp4",
        durationSeconds: 30,
        sizeBytes: 2048,
        bitRateBps: 500000,
        hasVideo: true,
        hasAudio: true,
        isVariableFrameRate: false,
        videoStreams: [
          {
            index: 0,
            codecName: "h264",
            width: 1080,
            height: 1920,
            pixFmt: "yuv420p",
            avgFps: 30,
            rFps: 30,
          },
        ],
        audioStreams: [{ index: 1, codecName: "aac", sampleRateHz: 48000, channels: 2 }],
      };
    },
    async detectFacecam(inputPath: string, opts) {
      return {
        status: "detected" as const,
        confidence: 0.92,
        sourceBox: { x: 0, y: 0, width: 0.25, height: 0.25 },
        sourcePixels: { x: 0, y: 0, width: 320, height: 180 },
        naturalAspectRatio: 1.778,
        placement: "top-left",
        sampleTimestamps: [opts?.startSeconds ?? 1, opts?.endSeconds ?? 5],
        clusterFramesMatched: 8,
        sampleCount: opts?.sampleCount ?? 11,
        modelAvailable: true,
        analysisMs: 120.0,
        reason: `Detected persistent top-left cam on ${path.basename(inputPath)}`,
        suggestedComposition: {
          facecamEnabled: true,
          recommendedPresetId: "classic-streamer-9x16",
          recommendedGameplaySourceBox: { x: 0.255, y: 0, width: 0.745, height: 1 },
          recommendedFacecamAspect: "16:9" as const,
          notes: "Matched persistent cam",
        },
      };
    },
    async transcribeClip(_inputPath: string, opts) {
      return {
        language: opts?.language === "hi" ? "hi" : "en",
        languageProbability: 0.94,
        displayLanguage: (opts?.language === "hi" ? (opts?.hinglish ? "Hinglish" : "Hindi") : "English") as
          | "English"
          | "Hindi"
          | "Hinglish"
          | "none",
        hinglishApplied: Boolean(opts?.language === "hi" && opts?.hinglish),
        backendUsed: "cpu/int8",
        modelName: opts?.model ?? "base",
        durationSeconds: Math.max(1, (opts?.endSeconds ?? 10) - (opts?.startSeconds ?? 0)),
        transcriptionMs: 85.0,
        words: [
          { startSeconds: 0.2, endSeconds: 0.6, word: "Insane", probability: 0.95 },
          { startSeconds: 0.6, endSeconds: 1.1, word: "clutch!", probability: 0.97 },
        ],
        cues: [
          {
            startSeconds: 0.2,
            endSeconds: 1.1,
            text: "Insane clutch!",
            words: [
              { startSeconds: 0.2, endSeconds: 0.6, word: "Insane" },
              { startSeconds: 0.6, endSeconds: 1.1, word: "clutch!" },
            ],
          },
        ],
        noSpeechReason: null,
        diagnostics: [],
      };
    },
    async suggestHighlights(inputPath: string, opts) {
      return {
        mediaPath: inputPath,
        sourceDurationSeconds: 90,
        analysisMs: 145.0,
        targetDurationSeconds: opts?.targetDurationSeconds ?? 28,
        minDurationSeconds: opts?.minDurationSeconds ?? 15,
        maxDurationSeconds: opts?.maxDurationSeconds ?? 45,
        candidates: [
          {
            rank: 1,
            startSeconds: 12.5,
            endSeconds: 40.5,
            durationSeconds: 28.0,
            peakSeconds: 21.0,
            heuristicScore: 0.86,
            signals: {
              audioEnergyZ: 3.1,
              speechDensity: 1.4,
              reactionScore: 0.9,
              sceneChangeDensity: 2.3,
            },
            reasons: ["Audio energy spike (+3.1 MAD) near 21.0s", "Dynamic setup/cooldown boundaries (12.5s-40.5s)"],
            disclaimer: "Heuristic audio/scene activity signal only; inspect clip content before approval.",
          },
          {
            rank: 2,
            startSeconds: 52.0,
            endSeconds: 78.0,
            durationSeconds: 26.0,
            peakSeconds: 60.0,
            heuristicScore: 0.72,
            signals: {
              audioEnergyZ: 2.4,
              speechDensity: 0.5,
              reactionScore: 0.0,
              sceneChangeDensity: 1.8,
            },
            reasons: ["Audio energy spike (+2.4 MAD) near 60.0s"],
            disclaimer: "Heuristic audio/scene activity signal only; inspect clip content before approval.",
          },
        ],
        diagnostics: [],
      };
    },
    async renderClip(jobSpec, onProgress) {
      fs.mkdirSync(path.dirname(jobSpec.outputPath), { recursive: true });
      fs.writeFileSync(jobSpec.outputPath, "FAKE_MP4_BYTES");
      onProgress({
        jobId: jobSpec.jobId,
        stage: "rendering",
        percent: 50,
        message: "Rendering with libx264",
      });
      const finalEvent = {
        jobId: jobSpec.jobId,
        stage: "completed" as const,
        percent: 100,
        message: "Clip export verified",
        outputPath: jobSpec.outputPath,
      };
      onProgress(finalEvent);
      return { finalEvent };
    },
    async directEdit(inputPath, opts) {
      const intensity = opts?.intensity ?? "balanced";
      const externalBlocked = opts?.provider && opts.provider !== "local-deterministic" && !opts.allowExternalTransfer;
      const liveOpenAi = opts?.provider === "openai-compatible" && Boolean(opts?.allowExternalTransfer);
      return {
        policyVersion: "1.0.0",
        policyEvidence: ["EditingDNA v1.0.0", `provider=${liveOpenAi ? "openai-compatible" : "local-deterministic"}`],
        sourceAttribution: "cliporyx-generated",
        userOverrides: [],
        schemaVersion: "1.0.0",
        intensity,
        removeDeadSpace: Boolean(opts?.removeDeadSpace),
        keepSegments: [{ startSeconds: 0, endSeconds: 10, reason: "full_interval", transitionOut: "none", transitionDurationSeconds: 0 }],
        zoomEvents: [{ startSeconds: 2.0, endSeconds: 3.6, target: "gameplay", scale: 1.15, anchorX: 0.5, anchorY: 0.45, easing: "ease-in-out", reason: liveOpenAi ? "provider_clutch_peak" : "audio_reaction_peak" }],
        speedSegments: [],
        colorGrade: { enabled: Boolean(opts?.colorEnhance), brightness: 0, contrast: 1.05, saturation: 1.06, gamma: 1.0 },
        audio: { normalizeLoudness: opts?.normalizeLoudness ?? true, targetLufs: -14.0, musicTrackPath: null, musicVolumeDb: -22.0, duckMusicUnderSpeech: true },
        recommendation: {
          providerUsed: liveOpenAi ? "openai-compatible" : "local-deterministic",
          modelUsed: liveOpenAi ? "auto-routed-gpt-oss-120b" : "deterministic-heuristic-v2.6",
          requestedModel: opts?.model ?? (opts?.provider === "openai-compatible" ? "auto" : null),
          reportedModel: liveOpenAi ? "auto-routed-gpt-oss-120b" : null,
          externalTransferAllowed: Boolean(opts?.allowExternalTransfer),
          intensity,
          recommendedTemplateId: "classic-streamer-pro",
          recommendedCaptionPresetId: liveOpenAi ? "yellow-viral" : "purple-active-word",
          recommendedCaptionVerticalPosNorm: liveOpenAi ? 0.72 : 0.80,
          emphasisWordIndicesByCue: { "0": [0] },
          rationale: `Fake AI direct for ${path.basename(inputPath)}`,
          fallbackReason: externalBlocked ? "external_transfer_not_authorized" : null,
        },
      };
    },
    async visualQc(_inputPath, preset, opts) {
      const fixed = structuredClone(preset);
      const fixes: string[] = [];
      if (opts?.autoFix && fixed.gameplay.zoom && fixed.gameplay.zoom > 1.85) {
        fixed.gameplay.zoom = 1.8;
        fixes.push("gameplay.zoom clamped to 1.80x");
      }
      return {
        preset: fixed,
        report: {
          profile: opts?.profile ?? "generic-9x16",
          passed: true,
          needsHumanReview: false,
          autoCorrectionsApplied: fixes,
          metrics: { gameplayAspectError: 0 },
          findings: [{ checkId: "gameplay_stretching", severity: "pass", message: "OK", autoFixable: false, autoFixApplied: false }],
          recompressionReport: opts?.stressTest ? { ran: true, psnrDb: 36.2, captionEdgeRetention: 0.91, passedStressTest: true } : null,
        },
      };
    },
    async qualifyAiProvider(provider, opts) {
      if (provider === "local-deterministic") {
        return {
          provider: "local-deterministic",
          model: opts?.model ?? "deterministic-heuristic-v2.5",
          status: "READY",
          capabilityMode: "local-deterministic-signal",
          hasCredentials: true,
          externalTransferAuthorized: false,
          reachable: true,
          reason: "Local deterministic heuristic requires no credentials.",
          supportsTextIntelligence: false,
          supportsImageUnderstanding: false,
          supportsVideoUnderstanding: false,
        };
      }
      return {
        provider,
        model: opts?.model ?? "gemini-2.5-flash",
        status: opts?.allowExternalTransfer ? "UNVERIFIED" : "BLOCKED",
        capabilityMode: "text-metadata-only",
        hasCredentials: false,
        externalTransferAuthorized: Boolean(opts?.allowExternalTransfer),
        reachable: false,
        reason: opts?.allowExternalTransfer ? "Missing API key" : "External transfer not authorized",
        supportsTextIntelligence: false,
        supportsImageUnderstanding: false,
        supportsVideoUnderstanding: false,
      };
    },
  };
}

function buildMultipartPayload(fieldName: string, filename: string, contentType: string, data: Buffer) {
  const boundary = "----OscTestBoundary7890";
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    boundary,
    body: Buffer.concat([head, data, tail]),
  };
}

describe("Phase 2 API Workflows (Creators, Presets, Inbox, Review & Delivery)", () => {
  it("supports creator workspaces, presets CRUD, clip filtering, and strict review/approval gating", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osc-api-flow-"));
    const sourceDir = path.join(tmp, "sources");
    fs.mkdirSync(sourceDir, { recursive: true });
    const fakeRecording = path.join(sourceDir, "obs_match.mp4");
    fs.writeFileSync(fakeRecording, "DUMMY_SOURCE_BYTES");

    const built = await buildApp({
      paths: {
        appDataDir: path.join(tmp, "appData"),
        localDataDir: path.join(tmp, "localData"),
        dbPath: path.join(tmp, "api.db"),
        defaultOutputDir: path.join(tmp, "exports"),
        defaultAllowedSourceDirs: [sourceDir],
      },
      engine: createFakeEngine(),
      seedDefaultCreator: false,
    });

    try {
      // 1. Health endpoint
      const healthRes = await built.app.inject({ method: "GET", url: "/api/v1/health" });
      expect(healthRes.statusCode).toBe(200);
      expect(healthRes.json().status).toBe("ok");
      expect(healthRes.json().database.foreignKeysEnabled).toBe(true);

      // 2. Creator Workspaces: create two separate creators + upload logo to creator A
      const c1Res = await built.app.inject({
        method: "POST",
        url: "/api/v1/creators",
        payload: { name: "Alpha Streamer", handle: "AlphaStreamer", platform: "twitch" },
      });
      expect(c1Res.statusCode).toBe(201);
      const creatorA = c1Res.json().creator;

      const c2Res = await built.app.inject({
        method: "POST",
        url: "/api/v1/creators",
        payload: { name: "Beta Creator", handle: "@BetaCreator", platform: "youtube" },
      });
      expect(c2Res.statusCode).toBe(201);
      const creatorB = c2Res.json().creator;

      // Upload PNG logo to creator A
      const pngBytes = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
      const logoPart = buildMultipartPayload("file", "alpha-logo.png", "image/png", pngBytes);
      const logoRes = await built.app.inject({
        method: "POST",
        url: `/api/v1/creators/${creatorA.id}/logo`,
        headers: { "content-type": `multipart/form-data; boundary=${logoPart.boundary}` },
        payload: logoPart.body,
      });
      expect(logoRes.statusCode).toBe(200);
      expect(logoRes.json().creator.logoUrl).toMatch(/^\/api\/v1\/assets\/logos\//);

      const logoFetch = await built.app.inject({
        method: "GET",
        url: logoRes.json().creator.logoUrl,
      });
      expect(logoFetch.statusCode).toBe(200);

      // 3. Presets CRUD + normalized bounds rejection
      const badPresetRes = await built.app.inject({
        method: "POST",
        url: "/api/v1/presets",
        payload: {
          name: "Broken Bounds",
          spec: {
            ...DEFAULT_CLASSIC_STREAMER_PRESET,
            facecam: {
              ...DEFAULT_CLASSIC_STREAMER_PRESET.facecam,
              targetBox: { x: 0.9, y: 0.1, width: 0.3, height: 0.2 },
            },
          },
        },
      });
      expect(badPresetRes.statusCode).toBe(400);

      const presetCreateRes = await built.app.inject({
        method: "POST",
        url: "/api/v1/presets",
        payload: {
          name: "Alpha Hype 9:16",
          creatorWorkspaceId: creatorA.id,
          spec: {
            ...DEFAULT_CLASSIC_STREAMER_PRESET,
            facecam: {
              ...DEFAULT_CLASSIC_STREAMER_PRESET.facecam,
              borderColor: "#8B5CF6",
              borderWidthPx: 6,
            },
            logo: {
              ...DEFAULT_CLASSIC_STREAMER_PRESET.logo,
              enabled: true,
            },
          },
        },
      });
      expect(presetCreateRes.statusCode).toBe(201);
      const customPreset = presetCreateRes.json().preset;

      const presetUpdateRes = await built.app.inject({
        method: "PUT",
        url: `/api/v1/presets/${customPreset.id}`,
        payload: {
          name: "Alpha Hype v2",
          spec: {
            ...customPreset.spec,
            captions: { ...customPreset.spec.captions, fontSizePx: 64 },
          },
        },
      });
      expect(presetUpdateRes.statusCode).toBe(200);
      expect(presetUpdateRes.json().preset.name).toBe("Alpha Hype v2");

      // Assign default preset on creator A
      const patchCreatorRes = await built.app.inject({
        method: "PATCH",
        url: `/api/v1/creators/${creatorA.id}`,
        payload: { defaultPresetId: customPreset.id },
      });
      expect(patchCreatorRes.statusCode).toBe(200);
      expect(patchCreatorRes.json().creator.defaultPresetId).toBe(customPreset.id);

      // 4. Register allowed local recording + create clip requests for A and B
      const regRes = await built.app.inject({
        method: "POST",
        url: "/api/v1/media/register-local",
        payload: { filePath: fakeRecording },
      });
      expect(regRes.statusCode).toBe(201);
      const mediaSource = regRes.json().mediaSource;

      const reqARes = await built.app.inject({
        method: "POST",
        url: "/api/v1/clip-requests",
        payload: {
          title: "Alpha Ace Clutch",
          sourcePlatform: "studio",
          sourceMediaId: mediaSource.id,
          startSeconds: 2,
          endSeconds: 12,
          creatorWorkspaceId: creatorA.id,
          presetId: customPreset.id,
          captionCues: [{ startSeconds: 0.2, endSeconds: 2.0, text: "WHAT A CLUTCH!" }],
        },
      });
      expect(reqARes.statusCode).toBe(201);
      const reqA = reqARes.json().clipRequest;
      expect(reqA.status).toBe("NEW_REQUEST");

      const reqBRes = await built.app.inject({
        method: "POST",
        url: "/api/v1/clip-requests",
        payload: {
          title: "Beta Funny Fail",
          sourcePlatform: "manual",
          startSeconds: 5,
          endSeconds: 15,
          creatorWorkspaceId: creatorB.id,
          presetId: "classic-streamer-9x16",
        },
      });
      expect(reqBRes.statusCode).toBe(201);

      // Filter & creator isolation check
      const listARes = await built.app.inject({
        method: "GET",
        url: `/api/v1/clip-requests?creatorId=${creatorA.id}&q=Clutch`,
      });
      expect(listARes.json().clipRequests).toHaveLength(1);
      expect(listARes.json().clipRequests[0].id).toBe(reqA.id);

      // Cannot approve or deliver before rendering!
      const badApprove = await built.app.inject({
        method: "POST",
        url: `/api/v1/clip-requests/${reqA.id}/approve`,
      });
      expect(badApprove.statusCode).toBe(409);

      // Reject endSeconds exceeding probed source duration (30s)
      const exceedDurRes = await built.app.inject({
        method: "POST",
        url: "/api/v1/clip-requests",
        payload: {
          title: "Exceed Duration",
          sourcePlatform: "studio",
          sourceMediaId: mediaSource.id,
          startSeconds: 5,
          endSeconds: 45,
          creatorWorkspaceId: creatorA.id,
          presetId: customPreset.id,
        },
      });
      expect(exceedDurRes.statusCode).toBe(400);
      expect(exceedDurRes.json().error).toMatch(/exceeds source duration/i);

      // 5. Render clip A & verify state stops at READY_FOR_REVIEW (never auto-approved/delivered)
      const renderRes = await built.app.inject({
        method: "POST",
        url: `/api/v1/clip-requests/${reqA.id}/render`,
        payload: {},
      });
      expect(renderRes.statusCode).toBe(202);
      const jobId = renderRes.json().job.id;

      // Wait briefly for async fake render completion
      let jobStatus = "";
      for (let i = 0; i < 30; i += 1) {
        const jRes = await built.app.inject({ method: "GET", url: `/api/v1/jobs/${jobId}` });
        jobStatus = jRes.json().job.status;
        if (jobStatus === "COMPLETED" || jobStatus === "FAILED") break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(jobStatus).toBe("COMPLETED");

      const detailRes = await built.app.inject({
        method: "GET",
        url: `/api/v1/clip-requests/${reqA.id}`,
      });
      expect(detailRes.json().clipRequest.status).toBe("READY_FOR_REVIEW");
      expect(detailRes.json().clipRequest.approvalStatus).toBe("PENDING");

      // Cannot deliver before approval!
      const prematureDeliver = await built.app.inject({
        method: "POST",
        url: `/api/v1/clip-requests/${reqA.id}/deliver`,
      });
      expect(prematureDeliver.statusCode).toBe(409);

      // Request corrections -> approve -> deliver
      const corrRes = await built.app.inject({
        method: "POST",
        url: `/api/v1/clip-requests/${reqA.id}/request-changes`,
        payload: { note: "Move caption slightly higher" },
      });
      expect(corrRes.statusCode).toBe(200);
      expect(corrRes.json().clipRequest.approvalStatus).toBe("CHANGES_REQUESTED");

      const approveRes = await built.app.inject({
        method: "POST",
        url: `/api/v1/clip-requests/${reqA.id}/approve`,
        payload: { note: "Looks crisp" },
      });
      expect(approveRes.statusCode).toBe(200);
      expect(approveRes.json().clipRequest.status).toBe("APPROVED");

      const deliverRes = await built.app.inject({
        method: "POST",
        url: `/api/v1/clip-requests/${reqA.id}/deliver`,
        payload: { note: "Delivered to creator export folder" },
      });
      expect(deliverRes.statusCode).toBe(200);
      expect(deliverRes.json().clipRequest.status).toBe("DELIVERED");

      // Deleting a referenced custom preset returns 409; deleting an unreferenced preset succeeds
      const refDelete = await built.app.inject({
        method: "DELETE",
        url: `/api/v1/presets/${customPreset.id}`,
      });
      expect(refDelete.statusCode).toBe(409);

      const unrefPreset = await built.app.inject({
        method: "POST",
        url: "/api/v1/presets",
        payload: { name: "Temp Preset", spec: DEFAULT_CLASSIC_STREAMER_PRESET },
      });
      const delOk = await built.app.inject({
        method: "DELETE",
        url: `/api/v1/presets/${unrefPreset.json().preset.id}`,
      });
      expect(delOk.statusCode).toBe(200);

      // Facecam detection endpoint validates paths and caches analysis results in SQLite
      const detFirst = await built.app.inject({
        method: "POST",
        url: `/api/v1/media/${mediaSource.id}/detect-facecam`,
        payload: { startSeconds: 1, endSeconds: 10, sampleCount: 9 },
      });
      expect(detFirst.statusCode).toBe(200);
      expect(detFirst.json().detection.status).toBe("detected");
      expect(detFirst.json().cached).toBe(false);

      const detCached = await built.app.inject({
        method: "POST",
        url: `/api/v1/media/${mediaSource.id}/detect-facecam`,
        payload: { startSeconds: 1, endSeconds: 10, sampleCount: 9 },
      });
      expect(detCached.statusCode).toBe(200);
      expect(detCached.json().cached).toBe(true);

      // Transcription endpoint transcribes selected clip interval & caches transcript
      const txRes = await built.app.inject({
        method: "POST",
        url: `/api/v1/media/${mediaSource.id}/transcribe`,
        payload: { startSeconds: 2, endSeconds: 12, model: "tiny", language: "en" },
      });
      expect(txRes.statusCode).toBe(200);
      expect(txRes.json().transcript.displayLanguage).toBe("English");
      expect(txRes.json().transcript.cues[0].text).toBe("Insane clutch!");
      expect(txRes.json().cached).toBe(false);

      const txCached = await built.app.inject({
        method: "POST",
        url: `/api/v1/media/${mediaSource.id}/transcribe`,
        payload: { startSeconds: 2, endSeconds: 12, model: "tiny", language: "en" },
      });
      expect(txCached.statusCode).toBe(200);
      expect(txCached.json().cached).toBe(true);

      // Highlight suggestion endpoint & SQLite caching
      const hlRes = await built.app.inject({
        method: "POST",
        url: `/api/v1/media/${mediaSource.id}/suggest-highlights`,
        payload: { targetDurationSeconds: 28, candidateCount: 3, includeSpeech: true },
      });
      expect(hlRes.statusCode).toBe(200);
      expect(hlRes.json().highlights.candidates).toHaveLength(2);
      expect(hlRes.json().cached).toBe(false);

      const hlCached = await built.app.inject({
        method: "POST",
        url: `/api/v1/media/${mediaSource.id}/suggest-highlights`,
        payload: { targetDurationSeconds: 28, candidateCount: 3, includeSpeech: true },
      });
      expect(hlCached.statusCode).toBe(200);
      expect(hlCached.json().cached).toBe(true);

      // Generate captions directly on an existing clip request
      const genCapRes = await built.app.inject({
        method: "POST",
        url: `/api/v1/clip-requests/${reqA.id}/generate-captions`,
        payload: { model: "tiny", captionStyle: "keyword-emphasis" },
      });
      expect(genCapRes.statusCode).toBe(200);
      expect(genCapRes.json().clipRequest.captionCues[0].text).toBe("Insane clutch!");
      expect(genCapRes.json().clipRequest.presetOverride.captions.animationStyle).toBe("keyword-emphasis");

      // Local automation workflow blocks outside-allowed directory paths
      const blockedAuto = await built.app.inject({
        method: "POST",
        url: "/api/v1/automation/local-clip-workflow",
        payload: { filePath: "C:\\Windows\\System32\\cmd.exe", creatorWorkspaceId: creatorA.id },
      });
      expect(blockedAuto.statusCode).toBe(403);

      // Local automation workflow runs end-to-end and stops strictly at READY_FOR_REVIEW
      const autoRes = await built.app.inject({
        method: "POST",
        url: "/api/v1/automation/local-clip-workflow",
        payload: {
          filePath: fakeRecording,
          creatorWorkspaceId: creatorA.id,
          presetId: "auto",
          renderCount: 1,
          captionStyle: "clean",
          excludeEmbeddedFacecamFromGameplay: true,
        },
      });
      expect(autoRes.statusCode).toBe(202);
      const autoBody = autoRes.json();
      expect(autoBody.reviewPolicy).toBe("manual-approval-required");
      expect(autoBody.clips).toHaveLength(1);
      expect(autoBody.clips[0].clipRequest.captionCues.length).toBeGreaterThan(0);

      // Surprise Me consent & provider provenance checks
      const autoConsented = await built.app.inject({
        method: "POST",
        url: "/api/v1/automation/local-clip-workflow",
        payload: {
          filePath: fakeRecording,
          creatorWorkspaceId: creatorA.id,
          presetId: "auto",
          renderCount: 1,
          aiProvider: "openai-compatible",
          aiModel: "auto",
          allowExternalTransfer: true,
        },
      });
      expect(autoConsented.statusCode).toBe(202);
      const consentedPlan = autoConsented.json().clips[0].clipRequest.editPlan;
      expect(consentedPlan.policyVersion).toBe("1.0.0");
      expect(consentedPlan.recommendation.providerUsed).toBe("openai-compatible");
      expect(consentedPlan.recommendation.requestedModel).toBe("auto");
      expect(consentedPlan.recommendation.reportedModel).toBe("auto-routed-gpt-oss-120b");
      expect(consentedPlan.recommendation.recommendedCaptionVerticalPosNorm).toBe(0.72);

      const autoUnconsented = await built.app.inject({
        method: "POST",
        url: "/api/v1/automation/local-clip-workflow",
        payload: {
          filePath: fakeRecording,
          creatorWorkspaceId: creatorA.id,
          presetId: "auto",
          renderCount: 1,
          aiProvider: "openai-compatible",
          aiModel: "auto",
          allowExternalTransfer: false,
        },
      });
      expect(autoUnconsented.statusCode).toBe(202);
      const unconsentedPlan = autoUnconsented.json().clips[0].clipRequest.editPlan;
      expect(unconsentedPlan.recommendation.providerUsed).toBe("local-deterministic");
      expect(unconsentedPlan.recommendation.fallbackReason).toBe("external_transfer_not_authorized");

      const autoJobId = autoBody.clips[0].job.id;
      const autoReqId = autoBody.clips[0].clipRequest.id;
      for (let i = 0; i < 20; i++) {
        const jRes = await built.app.inject({ method: "GET", url: `/api/v1/jobs/${autoJobId}` });
        if (jRes.json().job.status === "COMPLETED") break;
        await new Promise((r) => setTimeout(r, 25));
      }
      const autoDetail = await built.app.inject({ method: "GET", url: `/api/v1/clip-requests/${autoReqId}` });
      expect(autoDetail.json().clipRequest.status).toBe("READY_FOR_REVIEW");
      expect(autoDetail.json().clipRequest.approvalStatus).toBe("PENDING");
      const autoPrematureDeliver = await built.app.inject({
        method: "POST",
        url: `/api/v1/clip-requests/${autoReqId}/deliver`,
      });
      expect(autoPrematureDeliver.statusCode).toBe(409);

      // Phase 2.4: AI Editing Director + manual editPlan persistence + Visual QC
      const blockedAi = await built.app.inject({
        method: "POST",
        url: `/api/v1/clip-requests/${reqA.id}/ai-direct`,
        payload: { provider: "gemini-api", allowExternalTransfer: false, intensity: "balanced" },
      });
      expect(blockedAi.statusCode).toBe(200);
      expect(blockedAi.json().editPlan.recommendation.providerUsed).toBe("local-deterministic");
      expect(blockedAi.json().editPlan.recommendation.fallbackReason).toBe("external_transfer_not_authorized");

      const updatedPlan = structuredClone(blockedAi.json().editPlan);
      updatedPlan.colorGrade.enabled = true;
      const patchPlan = await built.app.inject({
        method: "PATCH",
        url: `/api/v1/clip-requests/${reqA.id}/edit-plan`,
        payload: { editPlan: updatedPlan },
      });
      expect(patchPlan.statusCode).toBe(200);
      expect(patchPlan.json().clipRequest.editPlan.colorGrade.enabled).toBe(true);

      const qcRes = await built.app.inject({
        method: "POST",
        url: `/api/v1/clip-requests/${reqA.id}/visual-qc`,
        payload: { profile: "tiktok", autoFix: true, stressTest: true },
      });
      expect(qcRes.statusCode).toBe(200);
      expect(qcRes.json().report.passed).toBe(true);
      expect(qcRes.json().report.recompressionReport.passedStressTest).toBe(true);

      // Command 05: AI Provider qualification route
      const qualLocal = await built.app.inject({
        method: "POST",
        url: "/api/v1/ai/qualify-provider",
        payload: { provider: "local-deterministic" },
      });
      expect(qualLocal.statusCode).toBe(200);
      expect(qualLocal.json().qualification.status).toBe("READY");
      expect(qualLocal.json().qualification.capabilityMode).toBe("local-deterministic-signal");

      const qualGemini = await built.app.inject({
        method: "POST",
        url: "/api/v1/ai/qualify-provider",
        payload: { provider: "gemini-api", allowExternalTransfer: false },
      });
      expect(qualGemini.statusCode).toBe(200);
      expect(qualGemini.json().qualification.status).toBe("BLOCKED");

      // Command 05: Unknown job cancellation returns 404
      const missingCancel = await built.app.inject({
        method: "POST",
        url: "/api/v1/jobs/nonexistent-job-id/cancel",
      });
      expect(missingCancel.statusCode).toBe(404);
    } finally {
      await built.app.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("supports cancelling an active render job via POST /api/v1/jobs/:id/cancel", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osc-api-cancel-"));
    const sourceDir = path.join(tmp, "sources");
    fs.mkdirSync(sourceDir, { recursive: true });
    const fakeRecording = path.join(sourceDir, "obs_slow.mp4");
    fs.writeFileSync(fakeRecording, "DUMMY_SOURCE_BYTES");

    const slowEngine = createFakeEngine();
    slowEngine.renderClip = async (jobSpec) => {
      await new Promise((r) => setTimeout(r, 400));
      return {
        finalEvent: {
          schemaVersion: "1.0.0",
          jobId: jobSpec.jobId,
          stage: "completed",
          percent: 100,
          message: "Completed",
          outputPath: jobSpec.outputPath,
        },
      };
    };

    const built = await buildApp({
      paths: {
        appDataDir: path.join(tmp, "appData"),
        localDataDir: path.join(tmp, "localData"),
        dbPath: path.join(tmp, "api.db"),
        defaultOutputDir: path.join(tmp, "exports"),
        defaultAllowedSourceDirs: [sourceDir],
      },
      engine: slowEngine,
      seedDefaultCreator: true,
    });

    try {
      const regRes = await built.app.inject({
        method: "POST",
        url: "/api/v1/media/register-local",
        payload: { filePath: fakeRecording },
      });
      const sourceId = regRes.json().mediaSource.id;
      const creators = (await built.app.inject({ method: "GET", url: "/api/v1/creators" })).json().creators;
      const reqRes = await built.app.inject({
        method: "POST",
        url: "/api/v1/clip-requests",
        payload: {
          title: "Cancelable Render",
          sourceMediaId: sourceId,
          startSeconds: 0,
          endSeconds: 5,
          creatorWorkspaceId: creators[0].id,
          presetId: "classic-streamer-9x16",
        },
      });
      const clipId = reqRes.json().clipRequest.id;
      const renderRes = await built.app.inject({
        method: "POST",
        url: `/api/v1/clip-requests/${clipId}/render`,
        payload: {},
      });
      expect(renderRes.statusCode).toBe(202);
      const jobId = renderRes.json().job.id;

      const cancelRes = await built.app.inject({
        method: "POST",
        url: `/api/v1/jobs/${jobId}/cancel`,
      });
      expect(cancelRes.statusCode).toBe(200);
      expect(cancelRes.json().job.id).toBe(jobId);
      expect(["FAILED", "QUEUED", "RUNNING"]).toContain(cancelRes.json().job.status);
    } finally {
      await built.app.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
