import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FacecamDetectionResult, NormalizedRect } from "@open-stream-clipper/contracts";
import { buildApp } from "../src/app.js";
import type { EngineClient } from "../src/modules/media-jobs/engine-client.js";

function create11BFakeEngine(opts: {
  detectCalls?: Array<{ startSeconds?: number; endSeconds?: number }>;
  facecamForWindow?: (callIndex: number, startSeconds?: number, endSeconds?: number) => FacecamDetectionResult;
  failExternalDirectEdit?: boolean;
  huds?: NormalizedRect[];
  cues?: Array<{ startSeconds: number; endSeconds: number; text: string; confidence?: number; needsReview?: boolean }>;
}): EngineClient {
  let detectCallIndex = 0;
  return {
    async getCapabilities() {
      return { hasLibx264: true, hasH264Nvenc: false, preferredEncoder: "libx264" };
    },
    async probeMedia(inputPath: string) {
      return {
        path: inputPath,
        formatName: "mp4",
        durationSeconds: 60,
        sizeBytes: 4096,
        bitRateBps: 800000,
        hasVideo: true,
        hasAudio: true,
        isVariableFrameRate: false,
        videoStreams: [
          {
            index: 0,
            codecName: "h264",
            width: 1920,
            height: 1080,
            pixFmt: "yuv420p",
            avgFps: 60,
            rFps: 60,
          },
        ],
        audioStreams: [{ index: 1, codecName: "aac", sampleRateHz: 48000, channels: 2 }],
      };
    },
    async detectFacecam(_inputPath, callOpts) {
      const idx = detectCallIndex++;
      opts.detectCalls?.push({ startSeconds: callOpts?.startSeconds, endSeconds: callOpts?.endSeconds });
      if (opts.facecamForWindow) {
        return opts.facecamForWindow(idx, callOpts?.startSeconds, callOpts?.endSeconds);
      }
      return {
        status: "detected",
        confidence: 0.92,
        sourceBox: { x: 0.0, y: 0.02, width: 0.19, height: 0.24 },
        sourcePixels: { x: 0, y: 22, width: 365, height: 259 },
        naturalAspectRatio: 1.41,
        placement: "top-left",
        sampleTimestamps: [2, 6, 10, 14],
        clusterFramesMatched: 9,
        sampleCount: 11,
        modelAvailable: true,
        analysisMs: 25,
        reason: "Stable top-left facecam",
        suggestedComposition: { facecamEnabled: true, recommendedPresetId: "classic-streamer-9x16", notes: "" },
      };
    },
    async transcribeClip(_inputPath, callOpts) {
      const cues = opts.cues ?? [
        {
          startSeconds: 0.4,
          endSeconds: 2.1,
          text: "Bhai clutch dekho op",
          confidence: 0.93,
          needsReview: false,
        },
      ];
      return {
        language: callOpts?.hinglish ? "hi" : "en",
        languageProbability: 0.95,
        displayLanguage: callOpts?.hinglish ? "Hinglish" : "English",
        hinglishApplied: Boolean(callOpts?.hinglish),
        backendUsed: "cpu/int8",
        modelName: callOpts?.model ?? "base",
        durationSeconds: 18,
        transcriptionMs: 35,
        words: cues.map((c) => ({
          startSeconds: c.startSeconds,
          endSeconds: c.endSeconds,
          word: c.text.split(" ")[0] ?? "word",
          probability: c.confidence ?? 0.9,
        })),
        cues: cues.map((c) => ({
          startSeconds: c.startSeconds,
          endSeconds: c.endSeconds,
          text: c.text,
          confidence: c.confidence ?? 0.9,
          needsReview: Boolean(c.needsReview),
          words: [{ startSeconds: c.startSeconds, endSeconds: c.endSeconds, word: c.text }],
        })),
        noSpeechReason: null,
        diagnostics: [],
      };
    },
    async suggestHighlights(inputPath) {
      return {
        mediaPath: inputPath,
        sourceDurationSeconds: 60,
        analysisMs: 25,
        targetDurationSeconds: 18,
        minDurationSeconds: 12,
        maxDurationSeconds: 28,
        candidates: [
          {
            rank: 1,
            startSeconds: 4,
            endSeconds: 22,
            durationSeconds: 18,
            peakSeconds: 11,
            heuristicScore: 0.88,
            signals: { audioEnergyZ: 2.8, speechDensity: 1.4, reactionScore: 0.7, sceneChangeDensity: 1.9 },
            reasons: ["Primary action spike"],
            disclaimer: "Heuristic only.",
          },
          {
            rank: 2,
            startSeconds: 32,
            endSeconds: 50,
            durationSeconds: 18,
            peakSeconds: 41,
            heuristicScore: 0.79,
            signals: { audioEnergyZ: 2.2, speechDensity: 1.1, reactionScore: 0.5, sceneChangeDensity: 1.6 },
            reasons: ["Secondary spike"],
            disclaimer: "Heuristic only.",
          },
        ],
        diagnostics: [],
      };
    },
    async renderClip(jobSpec, onProgress) {
      fs.mkdirSync(path.dirname(jobSpec.outputPath), { recursive: true });
      fs.writeFileSync(jobSpec.outputPath, "FAKE_MP4");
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
    async directEdit(_inputPath, callOpts) {
      if (opts.failExternalDirectEdit && callOpts?.provider === "openai-compatible" && callOpts?.allowExternalTransfer) {
        throw new Error("Simulated gateway timeout");
      }
      const isV2 = process.env.OSC_EDITING_DNA_V2 === "1";
      return {
        policyVersion: isV2 ? "2.0.0" : "1.0.0",
        policyEvidence: [isV2 ? "EditingDNA v2.0.0 (disk)" : "EditingDNA v1.0.0 (disk)"],
        sourceAttribution: isV2 ? "unverified" : "cliporyx-generated",
        userOverrides: [],
        schemaVersion: "1.0.0",
        intensity: callOpts?.intensity ?? "balanced",
        removeDeadSpace: false,
        keepSegments: [{ startSeconds: 0, endSeconds: 18, reason: "full_interval", transitionOut: "none", transitionDurationSeconds: 0 }],
        zoomEvents: [{ startSeconds: 2, endSeconds: 4, target: "gameplay", scale: 1.12, anchorX: 0.5, anchorY: 0.5, easing: "ease-in-out", reason: "peak" }],
        speedSegments: [],
        protectedHudRegions: opts.huds ?? [{ x: 0.35, y: 0.84, width: 0.3, height: 0.12 }],
        colorGrade: { enabled: false, brightness: 0, contrast: 1, saturation: 1, gamma: 1 },
        audio: { normalizeLoudness: false, targetLufs: -14, musicTrackPath: null, musicVolumeDb: -22, duckMusicUnderSpeech: true },
        recommendation: {
          providerUsed: "local-deterministic",
          modelUsed: "deterministic-heuristic-v2.6",
          externalTransferAllowed: false,
          intensity: callOpts?.intensity ?? "balanced",
          recommendedTemplateId: "classic-streamer-pro",
          recommendedCaptionPresetId: "purple-active-word",
          recommendedCaptionVerticalPosNorm: 0.78,
          emphasisWordIndicesByCue: {},
          rationale: "Fake directEdit",
        },
      };
    },
    async visualQc(_inputPath, preset) {
      return {
        preset,
        report: {
          profile: "generic-9x16",
          passed: true,
          needsHumanReview: false,
          autoCorrectionsApplied: [],
          metrics: {},
          findings: [],
        },
      };
    },
  };
}

describe("Command 11B R2 Reference Layout, directEdit fallback & window camera recheck", () => {
  const prevV2 = process.env.OSC_EDITING_DNA_V2;
  const prevRef = process.env.OSC_REFERENCE_LAYOUT;
  const temps: string[] = [];

  afterEach(() => {
    if (prevV2 === undefined) delete process.env.OSC_EDITING_DNA_V2;
    else process.env.OSC_EDITING_DNA_V2 = prevV2;
    if (prevRef === undefined) delete process.env.OSC_REFERENCE_LAYOUT;
    else process.env.OSC_REFERENCE_LAYOUT = prevRef;
    for (const t of temps.splice(0)) {
      fs.rmSync(t, { recursive: true, force: true });
    }
  });

  async function setupIsolated(engine: EngineClient) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osc-11b-test-"));
    temps.push(tmp);
    const srcDir = path.join(tmp, "sources");
    fs.mkdirSync(srcDir, { recursive: true });
    const srcFile = path.join(srcDir, "sample.mp4");
    fs.writeFileSync(srcFile, "FAKE_SRC");
    const built = await buildApp({
      paths: {
        repoRoot: path.resolve(import.meta.dirname, "../../.."),
        appDataDir: path.join(tmp, "data"),
        localDataDir: path.join(tmp, "local"),
        dbPath: path.join(tmp, "api.db"),
        defaultOutputDir: path.join(tmp, "exports"),
        defaultAllowedSourceDirs: [srcDir],
      },
      engine,
      seedDefaultCreator: true,
    });
    return { built, srcFile };
  }

  it("applies Reference R2 ~53% height panel, top-center sharp cam, Hinglish title, and per-window facecam recheck", async () => {
    process.env.OSC_EDITING_DNA_V2 = "1";
    process.env.OSC_REFERENCE_LAYOUT = "1";
    const detectCalls: Array<{ startSeconds?: number; endSeconds?: number }> = [];
    const engine = create11BFakeEngine({
      detectCalls,
      facecamForWindow: (idx) =>
        idx === 0
          ? {
              status: "detected",
              confidence: 0.92,
              sourceBox: { x: 0.0, y: 0.02, width: 0.19, height: 0.24 },
              sourcePixels: { x: 0, y: 22, width: 365, height: 259 },
              naturalAspectRatio: 1.41,
              placement: "top-left",
              sampleTimestamps: [2, 6, 10, 14],
              clusterFramesMatched: 9,
              sampleCount: 11,
              modelAvailable: true,
              analysisMs: 25,
              reason: "Stable top-left cam on window 1",
              suggestedComposition: { facecamEnabled: true, recommendedPresetId: "classic-streamer-9x16", notes: "" },
            }
          : {
              status: "uncertain",
              confidence: 0.55,
              sourceBox: null,
              sourcePixels: null,
              naturalAspectRatio: null,
              placement: "left-edge",
              sampleTimestamps: [34, 40],
              clusterFramesMatched: 2,
              sampleCount: 8,
              modelAvailable: true,
              analysisMs: 20,
              reason: "Camera shifted / full-frame on window 2",
              suggestedComposition: { facecamEnabled: null, recommendedPresetId: "classic-streamer-9x16", notes: "" },
            },
    });
    const { built, srcFile } = await setupIsolated(engine);
    try {
      const res = await built.app.inject({
        method: "POST",
        url: "/api/v1/automation/local-clip-workflow",
        payload: {
          filePath: srcFile,
          presetId: "auto",
          captionStyle: "purple-active-word",
          hinglish: true,
          captionLanguage: "hi",
          excludeEmbeddedFacecamFromGameplay: true,
          renderCount: 2,
        },
      });
      expect(res.statusCode).toBe(202);
      const clips = res.json().clips;
      expect(clips.length).toBe(2);

      // Clip 1: separated top-center sharp cam + ~50-54% gameplay panel at y=0.27
      const c1 = clips[0].clipRequest;
      expect(c1.presetOverride.facecam.enabled).toBe(true);
      expect(c1.presetOverride.facecam.borderRadiusPx).toBe(0);
      expect(c1.presetOverride.facecam.borderColor).toBe("#FFFFFF");
      expect(c1.presetOverride.gameplay.targetBox.y).toBeCloseTo(0.27, 4);
      expect(c1.presetOverride.gameplay.targetBox.height).toBeGreaterThanOrEqual(0.5);
      expect(c1.presetOverride.gameplay.targetBox.height).toBeLessThanOrEqual(0.55);
      expect(c1.presetOverride.captions.presetId).toBe("purple-active-word");
      expect(c1.presetOverride.captions.verticalPosNorm).toBeGreaterThanOrEqual(0.8);
      expect(c1.title).toContain("Bhai clutch dekho op");
      expect(c1.editPlan.policyEvidence.some((e: string) => e.includes("Reference R2"))).toBe(true);

      // Clip 2: per-window detectFacecam ran and uncertain cam prevented stale overlay duplication
      const c2 = clips[1].clipRequest;
      expect(detectCalls.length).toBeGreaterThanOrEqual(2);
      expect(detectCalls[1]).toEqual({ startSeconds: 32, endSeconds: 50 });
      expect(c2.presetOverride.facecam.enabled).toBe(false);
    } finally {
      await built.app.close();
    }
  });

  it("falls back safely to local deterministic directEdit when openai-compatible throws and preserves 1:1 square layout", async () => {
    process.env.OSC_EDITING_DNA_V2 = "1";
    process.env.OSC_REFERENCE_LAYOUT = "1";
    const engine = create11BFakeEngine({ failExternalDirectEdit: true });
    const { built, srcFile } = await setupIsolated(engine);
    try {
      const res = await built.app.inject({
        method: "POST",
        url: "/api/v1/automation/local-clip-workflow",
        payload: {
          filePath: srcFile,
          presetId: "auto",
          outputAspectRatio: "1:1",
          aiProvider: "openai-compatible",
          allowExternalTransfer: true,
          startSeconds: 4,
          endSeconds: 22,
        },
      });
      expect(res.statusCode).toBe(202);
      const c1 = res.json().clips[0].clipRequest;
      expect(c1.editPlan.recommendation.providerUsed).toBe("local-deterministic");
      expect(c1.editPlan.recommendation.fallbackReason).toBe("external_director_process_failed; local retry completed");
      expect(c1.presetOverride.outputAspectRatio).toBe("1:1");
      expect(c1.editPlan.policyEvidence.some((e: string) => e.includes("square composition preserved"))).toBe(true);
    } finally {
      await built.app.close();
    }
  });
});
