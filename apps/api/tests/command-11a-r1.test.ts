import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FacecamDetectionResult, NormalizedRect } from "@open-stream-clipper/contracts";
import { buildApp } from "../src/app.js";
import type { EngineClient } from "../src/modules/media-jobs/engine-client.js";

function createR1FakeEngine(cfg: {
  facecam: FacecamDetectionResult;
  huds: NormalizedRect[];
  sourceFps?: number;
  counters?: { highlights: number; transcribe: number };
}): EngineClient {
  return {
    async getCapabilities() {
      return { hasLibx264: true, hasH264Nvenc: false, preferredEncoder: "libx264" };
    },
    async probeMedia(inputPath: string) {
      return {
        path: inputPath,
        formatName: "mp4",
        durationSeconds: 40,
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
            avgFps: cfg.sourceFps ?? 60,
            rFps: cfg.sourceFps ?? 60,
          },
        ],
        audioStreams: [{ index: 1, codecName: "aac", sampleRateHz: 48000, channels: 2 }],
      };
    },
    async detectFacecam() {
      return cfg.facecam;
    },
    async transcribeClip(_inputPath, opts) {
      if (cfg.counters) cfg.counters.transcribe += 1;
      const isV2 = process.env.OSC_EDITING_DNA_V2 === "1";
      return {
        language: "en",
        languageProbability: 0.96,
        displayLanguage: "English",
        hinglishApplied: false,
        backendUsed: "cpu/int8",
        modelName: opts?.model ?? "base",
        durationSeconds: 18,
        transcriptionMs: 42,
        words: [{ startSeconds: 0.5, endSeconds: 1.0, word: isV2 ? "Recovered" : "Baseline", probability: 0.92 }],
        cues: [
          {
            startSeconds: 0.5,
            endSeconds: 1.0,
            text: isV2 ? "Recovered" : "Baseline",
            confidence: 0.92,
            needsReview: false,
            words: [{ startSeconds: 0.5, endSeconds: 1.0, word: isV2 ? "Recovered" : "Baseline" }],
          },
        ],
        noSpeechReason: null,
        diagnostics: isV2 ? ["R1 bounded speech gap retry: 0 additional trusted cues; listen and verify remaining gaps."] : [],
      };
    },
    async suggestHighlights(inputPath) {
      if (cfg.counters) cfg.counters.highlights += 1;
      return {
        mediaPath: inputPath,
        sourceDurationSeconds: 40,
        analysisMs: 30,
        targetDurationSeconds: 18,
        minDurationSeconds: 12,
        maxDurationSeconds: 28,
        candidates: [
          {
            rank: 1,
            startSeconds: 2,
            endSeconds: 20,
            durationSeconds: 18,
            peakSeconds: 8,
            heuristicScore: 0.85,
            signals: { audioEnergyZ: 2.5, speechDensity: 1.1, reactionScore: 0.5, sceneChangeDensity: 2.0 },
            reasons: ["Audio energy spike"],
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
    async directEdit(_inputPath, opts) {
      const isV2 = process.env.OSC_EDITING_DNA_V2 === "1";
      return {
        policyVersion: isV2 ? "2.0.0" : "1.0.0",
        policyEvidence: [isV2 ? "EditingDNA v2.0.0 (disk)" : "EditingDNA v1.0.0 (disk)"],
        sourceAttribution: isV2 ? "unverified" : "cliporyx-generated",
        userOverrides: [],
        schemaVersion: "1.0.0",
        intensity: opts?.intensity ?? "balanced",
        removeDeadSpace: false,
        keepSegments: [{ startSeconds: 0, endSeconds: 18, reason: "full_interval", transitionOut: "none", transitionDurationSeconds: 0 }],
        zoomEvents: [
          { startSeconds: 1, endSeconds: 3, target: "gameplay", scale: 1.15, anchorX: 0.5, anchorY: 0.5, easing: "ease-in-out", reason: "peak" },
        ],
        speedSegments: [],
        protectedHudRegions: cfg.huds,
        colorGrade: { enabled: false, brightness: 0, contrast: 1, saturation: 1, gamma: 1 },
        audio: { normalizeLoudness: false, targetLufs: -14, musicTrackPath: null, musicVolumeDb: -22, duckMusicUnderSpeech: true },
        recommendation: {
          providerUsed: "local-deterministic",
          modelUsed: "deterministic-heuristic-v2.6",
          externalTransferAllowed: false,
          intensity: opts?.intensity ?? "balanced",
          recommendedTemplateId: "classic-streamer-pro",
          recommendedCaptionPresetId: "purple-active-word",
          recommendedCaptionVerticalPosNorm: 0.76,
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

describe("Command 11A-R1 auto framing, HUD guards, cache isolation & manual captions", () => {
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
    delete process.env.OSC_REFERENCE_LAYOUT;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osc-11a-r1-test-"));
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

  it("applies 75% blurred-fill owner framing with source FPS for mobile/no-camera with central HUD", async () => {
    process.env.OSC_EDITING_DNA_V2 = "1";
    const engine = createR1FakeEngine({
      facecam: {
        status: "not_detected",
        confidence: 0.78,
        sourceBox: null,
        sourcePixels: null,
        naturalAspectRatio: null,
        placement: null,
        sampleTimestamps: [],
        clusterFramesMatched: 0,
        sampleCount: 11,
        modelAvailable: true,
        analysisMs: 20,
        reason: "No facecam",
        suggestedComposition: { facecamEnabled: false, recommendedPresetId: "classic-streamer-9x16", notes: "" },
      },
      huds: [{ x: 0.25, y: 0.82, width: 0.5, height: 0.16 }],
      sourceFps: 60,
    });
    const { built, srcFile } = await setupIsolated(engine);
    try {
      const res = await built.app.inject({
        method: "POST",
        url: "/api/v1/automation/local-clip-workflow",
        payload: { filePath: srcFile, presetId: "auto", captionStyle: "purple-active-word" },
      });
      expect(res.statusCode).toBe(202);
      const clip = res.json().clips[0].clipRequest;
      expect(clip.presetOverride.facecam.enabled).toBe(false);
      expect(clip.presetOverride.gameplay.fitMode).toBe("blurred-gameplay");
      expect(clip.presetOverride.gameplay.sourceBox).toEqual({ x: 0.125, y: 0, width: 0.75, height: 1 });
      expect(clip.presetOverride.gameplay.targetBox.height).toBeCloseTo(0.421875, 4);
      expect(clip.presetOverride.targetFps).toBe(60);
      expect(clip.presetOverride.captions.presetId).toBe("purple-active-word");
      expect(clip.editPlan.policyVersion).toBe("2.0.0");
      expect(clip.editPlan.policyEvidence.some((e: string) => e.includes("75% visible source width"))).toBe(true);
    } finally {
      await built.app.close();
    }
  });

  it("keeps full blurred-fill frame and NEEDS_REVIEW on uncertain camera or unknown HUD", async () => {
    process.env.OSC_EDITING_DNA_V2 = "1";
    const uncertainEngine = createR1FakeEngine({
      facecam: {
        status: "uncertain",
        confidence: 0.65,
        sourceBox: null,
        sourcePixels: null,
        naturalAspectRatio: null,
        placement: "left-edge",
        sampleTimestamps: [],
        clusterFramesMatched: 0,
        sampleCount: 11,
        modelAvailable: true,
        analysisMs: 20,
        reason: "Uncertain cam",
        suggestedComposition: { facecamEnabled: null, recommendedPresetId: "classic-streamer-9x16", notes: "" },
      },
      huds: [{ x: 0.4, y: 0.82, width: 0.2, height: 0.15 }],
    });
    const { built: b1, srcFile: f1 } = await setupIsolated(uncertainEngine);
    try {
      const res = await b1.app.inject({
        method: "POST",
        url: "/api/v1/automation/local-clip-workflow",
        payload: { filePath: f1, presetId: "auto" },
      });
      const clip = res.json().clips[0].clipRequest;
      expect(clip.presetOverride.facecam.enabled).toBe(false);
      expect(clip.presetOverride.gameplay.fitMode).toBe("blurred-gameplay");
      expect(clip.presetOverride.gameplay.sourceBox).toBeNull();
      expect(clip.reviewNote).toContain("NEEDS_REVIEW");
    } finally {
      await b1.app.close();
    }

    const unknownHudEngine = createR1FakeEngine({
      facecam: {
        status: "detected",
        confidence: 0.92,
        sourceBox: { x: 0.02, y: 0.30, width: 0.16, height: 0.22 },
        sourcePixels: { x: 38, y: 324, width: 307, height: 238 },
        naturalAspectRatio: 1.29,
        placement: "left-edge",
        sampleTimestamps: [],
        clusterFramesMatched: 10,
        sampleCount: 11,
        modelAvailable: true,
        analysisMs: 20,
        reason: "Detected left cam",
        suggestedComposition: {
          facecamEnabled: true,
          recommendedPresetId: "classic-streamer-9x16",
          recommendedGameplaySourceBox: { x: 0.2, y: 0, width: 0.8, height: 1 },
          recommendedFacecamAspect: "source",
          notes: "",
        },
      },
      huds: [],
    });
    const { built: b2, srcFile: f2 } = await setupIsolated(unknownHudEngine);
    try {
      const res = await b2.app.inject({
        method: "POST",
        url: "/api/v1/automation/local-clip-workflow",
        payload: { filePath: f2, presetId: "auto" },
      });
      const clip = res.json().clips[0].clipRequest;
      expect(clip.presetOverride.facecam.enabled).toBe(false);
      expect(clip.presetOverride.gameplay.sourceBox).toBeNull();
      expect(clip.presetOverride.gameplay.fitMode).toBe("blurred-gameplay");
      expect(clip.reviewNote).toContain("NEEDS_REVIEW");
    } finally {
      await b2.app.close();
    }
  });

  it("retains embedded camera when corner cam cannot be excluded safely, isolates V1/V2 cache, and supports manual captions", async () => {
    const counters = { highlights: 0, transcribe: 0 };
    const retainedEngine = createR1FakeEngine({
      facecam: {
        status: "detected",
        confidence: 0.98,
        sourceBox: { x: 0, y: 0.07, width: 0.25, height: 0.24 },
        sourcePixels: { x: 0, y: 76, width: 480, height: 259 },
        naturalAspectRatio: 1.85,
        placement: "top-left",
        sampleTimestamps: [],
        clusterFramesMatched: 11,
        sampleCount: 11,
        modelAvailable: true,
        analysisMs: 20,
        reason: "Large corner cam",
        suggestedComposition: { facecamEnabled: true, recommendedPresetId: "classic-streamer-9x16", recommendedFacecamAspect: "source", notes: "" },
      },
      huds: [{ x: 0.74, y: 0.02, width: 0.25, height: 0.20 }],
      counters,
    });
    const { built, srcFile } = await setupIsolated(retainedEngine);
    try {
      delete process.env.OSC_EDITING_DNA_V2;
      const v1Res = await built.app.inject({
        method: "POST",
        url: "/api/v1/automation/local-clip-workflow",
        payload: { filePath: srcFile, presetId: "auto", captionStyle: "purple-active-word" },
      });
      const v1Clip = v1Res.json().clips[0].clipRequest;
      expect(v1Clip.editPlan.policyVersion).toBe("1.0.0");
      expect(v1Clip.captionCues[0].text).toBe("Baseline");

      process.env.OSC_EDITING_DNA_V2 = "1";
      const v2Res = await built.app.inject({
        method: "POST",
        url: "/api/v1/automation/local-clip-workflow",
        payload: { filePath: srcFile, presetId: "auto", captionStyle: "purple-active-word" },
      });
      const v2Clip = v2Res.json().clips[0].clipRequest;
      expect(v2Clip.editPlan.policyVersion).toBe("2.0.0");
      expect(v2Clip.captionCues[0].text).toBe("Recovered");
      expect(counters.highlights).toBe(2);
      expect(counters.transcribe).toBe(2);
      expect(v2Clip.presetOverride.facecam.enabled).toBe(false);
      expect(v2Clip.presetOverride.gameplay.sourceBox).toBeNull();
      expect(v2Clip.presetOverride.gameplay.fitMode).toBe("blurred-gameplay");

      const manualRes = await built.app.inject({
        method: "POST",
        url: `/api/v1/clip-requests/${v2Clip.id}/generate-captions`,
        payload: { model: "base", language: "en", captionStyle: "purple-active-word" },
      });
      expect(manualRes.statusCode).toBe(200);
      expect(manualRes.json().transcript.cues[0].text).toBe("Recovered");
      expect(manualRes.json().clipRequest.presetOverride.captions.presetId).toBe("purple-active-word");
    } finally {
      await built.app.close();
    }
  });
});
