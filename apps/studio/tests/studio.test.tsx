import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CLASSIC_STREAMER_PRESET } from "@open-stream-clipper/contracts";
import {
  BLURRED_BACKDROP_PRESET,
  REFERENCE_CINEMA_PRESET,
} from "@open-stream-clipper/contracts/domain";
import { App } from "../src/App";
import { VerticalCanvasPreview } from "../src/components/VerticalCanvasPreview";

const mockCreators = [
  {
    id: "creator-1",
    name: "Starter Creator",
    handle: "@StarterCreator",
    platform: "twitch",
    bio: "Default workspace",
    logoAssetId: null,
    logoUrl: null,
    branding: {
      creditText: "via @StarterCreator",
      creditSubtext: "Stream Highlights",
      accentColor: "#8B5CF6",
      facecamBorderColor: "#FFFFFF",
      facecamBorderWidthPx: 5,
      captionPrimaryColor: "#FFFFFF",
      captionHighlightColor: "#FACC15",
    },
    defaultPresetId: "classic-streamer-9x16",
    createdAt: "2026-12-27T00:00:00.000Z",
    updatedAt: "2026-12-27T00:00:00.000Z",
  },
];

const mockPresets = [
  {
    id: "classic-streamer-9x16",
    name: "Classic Streamer (9:16)",
    creatorWorkspaceId: null,
    isSystem: true,
    templateId: "classic-streamer-9x16",
    spec: DEFAULT_CLASSIC_STREAMER_PRESET,
    createdAt: "2026-12-27T00:00:00.000Z",
    updatedAt: "2026-12-27T00:00:00.000Z",
  },
  {
    id: "reference-cinema-9x16",
    name: "Reference Cinema (9:16)",
    creatorWorkspaceId: null,
    isSystem: true,
    templateId: "classic-streamer-9x16",
    spec: REFERENCE_CINEMA_PRESET,
    createdAt: "2026-12-27T00:00:00.000Z",
    updatedAt: "2026-12-27T00:00:00.000Z",
  },
  {
    id: "blurred-backdrop-9x16",
    name: "Blurred Gameplay (9:16)",
    creatorWorkspaceId: null,
    isSystem: true,
    templateId: "classic-streamer-9x16",
    spec: BLURRED_BACKDROP_PRESET,
    createdAt: "2026-12-27T00:00:00.000Z",
    updatedAt: "2026-12-27T00:00:00.000Z",
  },
];

function mockFetchImplementation() {
  const creatorsState = structuredClone(mockCreators);
  const presetsState = structuredClone(mockPresets);
  let nextCreatorNum = 2;
  let nextPresetNum = 1;

  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || "GET";

    if (url.endsWith("/api/v1/health")) {
      return new Response(
        JSON.stringify({
          status: "ok",
          service: "open-stream-clipper-api",
          version: "0.2.0",
          nodeVersion: "v26.14.0",
          database: { adapter: "sqlite", migrations: ["001_initial.sql"], foreignKeysEnabled: true },
          engineCapabilities: { hasLibx264: true, hasH264Nvenc: true, preferredEncoder: "h264_nvenc" },
        }),
      );
    }
    if (url.endsWith("/api/v1/creators") && method === "GET") {
      return new Response(JSON.stringify({ creators: creatorsState }));
    }
    if (url.startsWith("/api/v1/creators/") && method === "GET") {
      return new Response(
        JSON.stringify({ creator: creatorsState[0], clipRequests: [], presets: presetsState }),
      );
    }
    if (url.endsWith("/api/v1/creators") && method === "POST") {
      const body = JSON.parse(String(init?.body || "{}"));
      const created = {
        ...creatorsState[0],
        id: `creator-${nextCreatorNum++}`,
        name: body.name,
        handle: body.handle.startsWith("@") ? body.handle : `@${body.handle}`,
      };
      creatorsState.push(created);
      return new Response(JSON.stringify({ creator: created }), { status: 201 });
    }
    if (url.startsWith("/api/v1/presets") && method === "GET") {
      return new Response(JSON.stringify({ presets: presetsState }));
    }
    if (url.endsWith("/api/v1/presets") && method === "POST") {
      const body = JSON.parse(String(init?.body || "{}"));
      const nextId = `preset-custom-${nextPresetNum++}`;
      const created = {
        id: nextId,
        name: body.name,
        creatorWorkspaceId: body.creatorWorkspaceId ?? null,
        isSystem: false,
        templateId: body.spec.templateId,
        spec: { ...body.spec, id: nextId, name: body.name },
        createdAt: "2026-12-27T00:00:00.000Z",
        updatedAt: "2026-12-27T00:00:00.000Z",
      };
      presetsState.push(created);
      return new Response(JSON.stringify({ preset: created }), { status: 201 });
    }
    if (url.endsWith("/api/v1/media/library")) {
      return new Response(
        JSON.stringify({
          mediaSources: [
            {
              id: "src-demo-1",
              kind: "upload",
              displayName: "demo-stream.mp4",
              sizeBytes: 1024000,
              mimeType: "video/mp4",
              createdAt: "2026-12-27T00:00:00.000Z",
              probe: {
                path: "/tmp/demo-stream.mp4",
                formatName: "mp4",
                durationSeconds: 30,
                sizeBytes: 1024000,
                bitRateBps: 500000,
                hasVideo: true,
                hasAudio: true,
                isVariableFrameRate: false,
                videoStreams: [
                  {
                    index: 0,
                    codecName: "h264",
                    width: 1280,
                    height: 720,
                    pixFmt: "yuv420p",
                    avgFps: 30,
                    rFps: 30,
                  },
                ],
                audioStreams: [],
              },
            },
          ],
          libraryFiles: [],
        }),
      );
    }
    if (url.includes("/detect-facecam") && method === "POST") {
      return new Response(
        JSON.stringify({
          detection: {
            status: "detected",
            confidence: 0.91,
            sourceBox: { x: 0, y: 0, width: 0.25, height: 0.25 },
            sourcePixels: { x: 0, y: 0, width: 320, height: 180 },
            naturalAspectRatio: 1.778,
            placement: "top-left",
            sampleTimestamps: [1, 5, 10],
            clusterFramesMatched: 9,
            sampleCount: 11,
            modelAvailable: true,
            analysisMs: 95,
            reason: "Detected persistent top-left facecam across 9/11 frames.",
            suggestedComposition: {
              facecamEnabled: true,
              recommendedPresetId: "classic-streamer-9x16",
              recommendedGameplaySourceBox: { x: 0.255, y: 0, width: 0.745, height: 1 },
              recommendedFacecamAspect: "16:9",
              notes: "Matched cam",
            },
          },
          cached: false,
        }),
      );
    }
    if (url.includes("/transcribe") && method === "POST") {
      return new Response(
        JSON.stringify({
          transcript: {
            language: "en",
            languageProbability: 0.96,
            displayLanguage: "English",
            hinglishApplied: false,
            backendUsed: "cpu/int8",
            modelName: "base",
            durationSeconds: 15,
            transcriptionMs: 110,
            words: [
              { startSeconds: 0.2, endSeconds: 0.6, word: "Massive", probability: 0.96 },
              { startSeconds: 0.6, endSeconds: 1.1, word: "clutch", probability: 0.97 },
              { startSeconds: 1.1, endSeconds: 1.5, word: "win!", probability: 0.98 },
            ],
            cues: [
              {
                startSeconds: 0.2,
                endSeconds: 1.5,
                text: "Massive clutch win!",
                words: [
                  { startSeconds: 0.2, endSeconds: 0.6, word: "Massive" },
                  { startSeconds: 0.6, endSeconds: 1.1, word: "clutch" },
                  { startSeconds: 1.1, endSeconds: 1.5, word: "win!" },
                ],
              },
            ],
            noSpeechReason: null,
            diagnostics: [],
          },
          cached: false,
        }),
      );
    }
    if (url.includes("/suggest-highlights") && method === "POST") {
      return new Response(
        JSON.stringify({
          highlights: {
            mediaPath: "/tmp/demo-stream.mp4",
            sourceDurationSeconds: 30,
            analysisMs: 180,
            targetDurationSeconds: 28,
            minDurationSeconds: 15,
            maxDurationSeconds: 45,
            candidates: [
              {
                rank: 1,
                startSeconds: 8.5,
                endSeconds: 26.5,
                durationSeconds: 18.0,
                peakSeconds: 14.0,
                heuristicScore: 0.84,
                signals: {
                  audioEnergyZ: 2.9,
                  speechDensity: 1.1,
                  reactionScore: 0.9,
                  sceneChangeDensity: 2.2,
                },
                reasons: ["Audio energy spike (+2.9 MAD) near 14.0s", "Dynamic setup/cooldown boundaries (8.5s–26.5s)"],
                disclaimer: "Heuristic audio/scene activity signal only; inspect clip content before approval.",
              },
            ],
            diagnostics: [],
          },
          cached: false,
        }),
      );
    }
    if (url === "/api/v1/clip-requests" && method === "POST") {
      return new Response(
        JSON.stringify({
          clipRequest: {
            id: "req-mock-1",
            sourcePlatform: "studio",
            sourceMediaId: "src-demo-1",
            sourceLabel: "demo-stream.mp4",
            title: "Highlight Vertical Clip",
            startSeconds: 0,
            endSeconds: 5,
            durationSeconds: 5,
            creatorWorkspaceId: "creator-demo",
            presetId: "classic-streamer-9x16",
            presetOverride: null,
            captionCues: [{ startSeconds: 0.1, endSeconds: 2.0, text: "Insane Stream Highlight" }],
            status: "NEW_REQUEST",
            approvalStatus: "PENDING",
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
          },
        }),
        { status: 201 },
      );
    }
    if (url.includes("/ai-direct") && method === "POST") {
      return new Response(
        JSON.stringify({
          clipRequest: {
            id: "req-mock-1",
            sourcePlatform: "studio",
            sourceMediaId: "src-demo-1",
            sourceLabel: "demo-stream.mp4",
            title: "Highlight Vertical Clip",
            startSeconds: 0,
            endSeconds: 5,
            durationSeconds: 5,
            creatorWorkspaceId: "creator-demo",
            presetId: "classic-streamer-9x16",
            captionCues: [{ startSeconds: 0.1, endSeconds: 2.0, text: "Insane Stream Highlight", emphasisWords: [0] }],
            status: "NEW_REQUEST",
            approvalStatus: "PENDING",
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
          },
          editPlan: {
            schemaVersion: "1.0.0",
            intensity: "balanced",
            removeDeadSpace: false,
            keepSegments: [{ startSeconds: 0, endSeconds: 5, reason: "full_interval", transitionOut: "none", transitionDurationSeconds: 0 }],
            zoomEvents: [{ startSeconds: 1.0, endSeconds: 2.5, target: "gameplay", scale: 1.16, anchorX: 0.5, anchorY: 0.45, easing: "ease-in-out", reason: "audio_reaction_peak" }],
            speedSegments: [],
            colorGrade: { enabled: false, brightness: 0, contrast: 1.0, saturation: 1.0, gamma: 1.0 },
            audio: { normalizeLoudness: true, targetLufs: -14.0, musicTrackPath: null, musicVolumeDb: -22.0, duckMusicUnderSpeech: true },
            recommendation: {
              providerUsed: "local-deterministic",
              modelUsed: "deterministic-heuristic-v2.6",
              externalTransferAllowed: false,
              intensity: "balanced",
              recommendedTemplateId: "classic-streamer-pro",
              recommendedCaptionPresetId: "purple-active-word",
              recommendedCaptionVerticalPosNorm: 0.80,
              emphasisWordIndicesByCue: { "0": [0] },
              rationale: "Local deterministic direction",
              fallbackReason: null,
            },
          },
        }),
      );
    }
    if (url.endsWith("/api/v1/automation/local-clip-workflow") && method === "POST") {
      const reqBody = JSON.parse(String(init?.body ?? "{}"));
      const allowed = Boolean(reqBody.allowExternalTransfer) && reqBody.aiProvider === "openai-compatible";
      return new Response(
        JSON.stringify({
          workflow: "local-automation",
          reviewPolicy: "manual-approval-required",
          clips: [
            {
              clipRequest: {
                id: "req-auto-1",
                sourcePlatform: "local",
                sourceMediaId: "src-demo-1",
                sourceLabel: "demo-stream.mp4",
                title: "Auto Clip (balanced) #1",
                startSeconds: 8.5,
                endSeconds: 26.5,
                durationSeconds: 18,
                creatorWorkspaceId: "creator-1",
                presetId: "classic-streamer-pro",
                captionCues: [{ startSeconds: 0.5, endSeconds: 2.2, text: "Auto clutch cue" }],
                editPlan: {
                  policyVersion: "1.0.0",
                  policyEvidence: ["EditingDNA v1.0.0"],
                  sourceAttribution: "cliporyx-generated",
                  userOverrides: [],
                  schemaVersion: "1.0.0",
                  intensity: "balanced",
                  removeDeadSpace: false,
                  keepSegments: [{ startSeconds: 0, endSeconds: 18, reason: "full_interval", transitionOut: "none", transitionDurationSeconds: 0 }],
                  zoomEvents: [],
                  speedSegments: [],
                  colorGrade: { enabled: false, brightness: 0, contrast: 1, saturation: 1, gamma: 1 },
                  audio: { normalizeLoudness: true, targetLufs: -14, musicTrackPath: null, musicVolumeDb: -22, duckMusicUnderSpeech: true },
                  recommendation: {
                    providerUsed: allowed ? "openai-compatible" : "local-deterministic",
                    modelUsed: allowed ? "auto-routed-gpt-oss-120b" : "deterministic-heuristic-v2.6",
                    requestedModel: reqBody.aiProvider === "openai-compatible" ? "auto" : null,
                    reportedModel: allowed ? "auto-routed-gpt-oss-120b" : null,
                    externalTransferAllowed: Boolean(reqBody.allowExternalTransfer),
                    intensity: "balanced",
                    recommendedTemplateId: "classic-streamer-pro",
                    recommendedCaptionPresetId: "cinematic-gold",
                    recommendedCaptionVerticalPosNorm: 0.75,
                    emphasisWordIndicesByCue: {},
                    rationale: "Provenance test plan",
                    fallbackReason: !allowed && reqBody.aiProvider === "openai-compatible" ? "external_transfer_not_authorized" : null,
                  },
                },
                status: "QUEUED",
                approvalStatus: "PENDING",
                createdAt: "2026-01-01T00:00:00Z",
                updatedAt: "2026-01-01T00:00:00Z",
              },
              job: {
                id: "job-auto-1",
                clipRequestId: "req-auto-1",
                status: "COMPLETED",
                stage: "completed",
                progressPercent: 100,
                message: "Done",
                createdAt: "2026-01-01T00:00:00Z",
                updatedAt: "2026-01-01T00:00:00Z",
              },
            },
          ],
        }),
        { status: 202 },
      );
    }
    if (url.includes("/visual-qc") && method === "POST") {
      return new Response(
        JSON.stringify({
          preset: {
            ...DEFAULT_CLASSIC_STREAMER_PRESET,
            gameplay: { ...DEFAULT_CLASSIC_STREAMER_PRESET.gameplay, zoom: 1.8 },
          },
          clipRequest: { id: "req-mock-1" },
          report: {
            profile: "tiktok",
            passed: true,
            needsHumanReview: false,
            autoCorrectionsApplied: ["gameplay.zoom clamped to 1.80x"],
            metrics: { gameplayAspectError: 0 },
            findings: [{ checkId: "gameplay_stretching", severity: "pass", message: "Aspect error=0", autoFixable: false, autoFixApplied: false }],
          },
        }),
      );
    }
    if (url.startsWith("/api/v1/clip-requests/req-mock-1") && method === "GET") {
      return new Response(
        JSON.stringify({
          clipRequest: {
            id: "req-mock-1",
            sourcePlatform: "studio",
            sourceMediaId: "src-demo-1",
            sourceLabel: "demo-stream.mp4",
            title: "Highlight Vertical Clip",
            startSeconds: 0,
            endSeconds: 5,
            durationSeconds: 5,
            creatorWorkspaceId: "creator-demo",
            presetId: "classic-streamer-9x16",
            captionCues: [{ startSeconds: 0.1, endSeconds: 2.0, text: "Insane Stream Highlight" }],
            status: "NEW_REQUEST",
            approvalStatus: "PENDING",
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
          },
          jobs: [],
          reviewEvents: [],
        }),
      );
    }
    if (url.startsWith("/api/v1/clip-requests")) {
      return new Response(JSON.stringify({ clipRequests: [] }));
    }
    if (url.endsWith("/api/v1/exports")) {
      return new Response(JSON.stringify({ exports: [] }));
    }
    if (url.startsWith("/api/v1/jobs/") && method === "GET") {
      return new Response(
        JSON.stringify({
          job: {
            id: "job-auto-1",
            clipRequestId: "req-auto-1",
            status: "COMPLETED",
            stage: "completed",
            progressPercent: 100,
            message: "Done",
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
          },
        }),
      );
    }
    if (url.endsWith("/api/v1/settings")) {
      return new Response(
        JSON.stringify({
          settings: {
            outputDir: "C:\\Users\\test\\Videos\\Open Stream Clipper",
            allowedSourceDirs: ["C:\\Users\\test\\Videos"],
            preferredEncoder: "auto",
            defaultTargetFps: 30,
          },
          capabilities: { hasLibx264: true, hasH264Nvenc: true, preferredEncoder: "h264_nvenc" },
        }),
      );
    }
    return new Response(JSON.stringify({}), { status: 200 });
  });
}

describe("Open Stream Clipper Web Studio UI", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", mockFetchImplementation());
  });

  it("recovers persisted workspaces after an unavailable API proxy returns 500", async () => {
    const fetcher = mockFetchImplementation();
    fetcher.mockResolvedValueOnce(new Response("", { status: 500 }));
    vi.stubGlobal("fetch", fetcher);
    render(<App />);
    const retry = await screen.findByRole("button", { name: "Retry connection" });
    expect(screen.queryByRole("heading", { name: "Find the moment. Own the edit." })).toBeNull();
    fireEvent.click(retry);
    await screen.findByRole("heading", { name: "Find the moment. Own the edit." });
    expect(screen.getByLabelText("Active Creator Workspace")).toHaveValue("creator-1");
    fireEvent.click(screen.getByRole("button", { name: "Presets" }));
    expect(await screen.findByText("Classic Streamer (9:16)")).toBeInTheDocument();
  });
  it("renders all primary navigation sections and switches into Video Studio with 9:16 overlays", async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Find the moment. Own the edit." })).toBeInTheDocument();
    });

    for (const label of [
      "Dashboard",
      "Clip Inbox",
      "Creators",
      "Presets",
      "Video Studio",
      "Exports",
      "Settings",
    ]) {
      expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    }

    // Navigate to Presets and verify both default and reference presets
    fireEvent.click(screen.getByRole("button", { name: "Presets" }));
    await waitFor(() => {
      expect(screen.getByText("Classic Streamer (9:16)")).toBeInTheDocument();
      expect(screen.getByText("Reference Cinema (9:16)")).toBeInTheDocument();
    });

    // Navigate to Video Studio and inspect interactive 9:16 canvas overlays
    fireEvent.click(screen.getByRole("button", { name: "Video Studio" }));
    await waitFor(() => {
      expect(screen.getByTestId("studio-9x16-canvas")).toBeInTheDocument();
      expect(screen.getByTestId("overlay-facecam")).toBeInTheDocument();
      expect(screen.getByTestId("overlay-captions")).toBeInTheDocument();
    });

    // Enable Branding -> Logo & Creator Credit Panel and verify overlays appear
    fireEvent.click(screen.getByRole("button", { name: "Branding" }));
    fireEvent.click(screen.getByLabelText("Creator Logo Overlay"));
    fireEvent.click(screen.getByLabelText("Creator Credit Panel"));

    expect(screen.getByTestId("overlay-logo")).toBeInTheDocument();
    expect(screen.getByTestId("overlay-credit")).toBeInTheDocument();
  });

  it("allows creating a new creator workspace in the Creators tab", async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Find the moment. Own the edit." })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Creators" }));
    fireEvent.click(screen.getByRole("button", { name: /New Creator Profile/i }));

    fireEvent.change(screen.getByPlaceholderText("e.g., NovaGaming"), {
      target: { value: "ApexClips" },
    });
    fireEvent.change(screen.getByPlaceholderText("@novagaming"), {
      target: { value: "@apexclips" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create Workspace" }));

    await waitFor(() => {
      expect(screen.getByText(/Created workspace for ApexClips/i)).toBeInTheDocument();
    });
  });

  it("supports creating presets in Presets tab and editing facecam outline + saving preset in Video Studio", async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Find the moment. Own the edit." })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Presets" }));
    fireEvent.click(screen.getByRole("button", { name: /New Preset/i }));
    fireEvent.change(screen.getByPlaceholderText("e.g., Ranked Shorts Upper-Right Cam"), {
      target: { value: "Tournament Highlight 9:16" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create Preset" }));

    await waitFor(() => {
      expect(screen.getByText(/Reusable creator preset saved/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Video Studio" }));
    await waitFor(() => {
      expect(screen.getByTestId("studio-9x16-canvas")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText("New preset name..."), {
      target: { value: "Studio Saved Preset" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save New" }));

    await waitFor(() => {
      expect(screen.getByText(/Saved reusable preset 'Studio Saved Preset'/i)).toBeInTheDocument();
    });
  });

  it("renders cropped <video> inside facecam inset, preserves border styling, and supports independent drag/resize", async () => {
    let latestPreset = structuredClone(DEFAULT_CLASSIC_STREAMER_PRESET);
    latestPreset.facecam.aspectRatio = "4:3";
    latestPreset.facecam.borderColor = "#FF00FF";
    latestPreset.facecam.borderWidthPx = 6;
    latestPreset.facecam.borderRadiusPx = 18;
    latestPreset.facecam.opacity = 0.85;
    latestPreset.facecam.sourceBox = { x: 0.72, y: 0.04, width: 0.24, height: 0.24 };

    const { rerender } = render(
      <VerticalCanvasPreview
        preset={latestPreset}
        sourceStreamUrl="/api/v1/media/stream/src-test"
        sourceDimensions={{ width: 1920, height: 1080 }}
        captionCues={[{ startSeconds: 0, endSeconds: 2, text: "Test Crop" }]}
        showSafeAreas={false}
        selectedOverlay="facecam"
        onSelectOverlay={() => {}}
        onChangePreset={(updater) => {
          latestPreset = updater(latestPreset);
        }}
      />,
    );

    const camVideo = screen.getByTestId("facecam-cropped-video");
    expect(camVideo).toHaveStyle({ objectFit: "fill" });
    expect(parseFloat(camVideo.style.width)).toBeGreaterThan(400);
    expect(parseFloat(camVideo.style.left)).toBeLessThan(-250);

    const borderEl = screen.getByTestId("facecam-border-overlay");
    expect(borderEl.style.borderColor).toBe("rgb(255, 0, 255)");
    expect(screen.getByTestId("overlay-facecam")).toHaveStyle({ opacity: "0.85" });

    // Resize facecam independently via SE handle
    const stage = screen.getByTestId("studio-9x16-canvas");
    vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 360,
      bottom: 640,
      width: 360,
      height: 640,
      toJSON: () => {},
    });

    const beforeWidth = latestPreset.facecam.targetBox.width;
    const resizeSe = screen.getByTestId("facecam-resize-se");
    fireEvent.pointerDown(resizeSe, { clientX: 340, clientY: 120 });
    fireEvent.pointerMove(window, { clientX: 358, clientY: 140 });
    fireEvent.pointerUp(window);

    expect(latestPreset.facecam.targetBox.width).toBeGreaterThan(beforeWidth);
    // sourceBox remains untouched when resizing target facecam window
    expect(latestPreset.facecam.sourceBox).toEqual({ x: 0.72, y: 0.04, width: 0.24, height: 0.24 });

    rerender(
      <VerticalCanvasPreview
        preset={latestPreset}
        sourceStreamUrl="/api/v1/media/stream/src-test"
        sourceDimensions={{ width: 1920, height: 1080 }}
        captionCues={[{ startSeconds: 0, endSeconds: 2, text: "Test Crop" }]}
        showSafeAreas={false}
        selectedOverlay="facecam"
        onSelectOverlay={() => {}}
        onChangePreset={(updater) => {
          latestPreset = updater(latestPreset);
        }}
      />,
    );
    expect(screen.getByTestId("facecam-geometry-readout")).toHaveTextContent("1382,43 462×260");
  });

  it("supports visual dragging and resizing of facecam sourceBox in Source Crop mode", async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Find the moment. Own the edit." })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Video Studio" }));
    fireEvent.click(screen.getByRole("button", { name: "Source Crop" }));

    const cropStage = screen.getByTestId("source-crop-stage");
    vi.spyOn(cropStage, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 500,
      bottom: 281.25,
      width: 500,
      height: 281.25,
      toJSON: () => {},
    });

    expect(screen.getByTestId("source-crop-readout")).toHaveTextContent("x=1382, y=43");

    const cropBox = screen.getByTestId("source-crop-box");
    fireEvent.pointerDown(cropBox, { clientX: 400, clientY: 30 });
    fireEvent.pointerMove(window, { clientX: 300, clientY: 80 });
    fireEvent.pointerUp(window);

    expect(screen.getByTestId("source-crop-readout")).not.toHaveTextContent("x=1382, y=43");

    const seHandle = screen.getByTestId("source-crop-handle-se");
    const prevText = screen.getByTestId("source-crop-readout").textContent;
    fireEvent.pointerDown(seHandle, { clientX: 380, clientY: 140 });
    fireEvent.pointerMove(window, { clientX: 430, clientY: 170 });
    fireEvent.pointerUp(window);

    expect(screen.getByTestId("source-crop-readout").textContent).not.toBe(prevText);
  });

  it("applies Gameplay Source Region exclusion cleanly to exclude embedded facecam", async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Find the moment. Own the edit." })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Video Studio" }));
    const regionSelect = screen.getByLabelText("Gameplay Source Region") as HTMLSelectElement;
    expect(regionSelect.value).toBe("full");

    fireEvent.change(regionSelect, { target: { value: "exclude-cam-centered" } });
    expect(regionSelect.value).toBe("exclude-cam-centered");
  });

  it("runs Detect Facecam action, displays evidence, and applies or keeps manual crop", async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Find the moment. Own the edit." })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Video Studio" }));
    const recSelect = screen.getByDisplayValue("Select uploaded recording...") as HTMLSelectElement;
    fireEvent.change(recSelect, { target: { value: "src-demo-1" } });

    const detectBtn = await screen.findByRole("button", { name: "Detect Facecam" });
    fireEvent.click(detectBtn);

    const panel = await screen.findByTestId("facecam-detection-panel");
    expect(panel).toHaveTextContent("Detected (top-left)");
    expect(panel).toHaveTextContent("91%");

    fireEvent.click(screen.getByRole("button", { name: "Apply Detected Crop" }));
    expect(screen.getByTestId("facecam-geometry-readout")).toHaveTextContent("(0,0 320×180)");

    // Generate Whisper auto captions & switch Caption Style
    fireEvent.click(screen.getByRole("button", { name: "Auto Captions" }));
    const summary = await screen.findByTestId("transcript-summary");
    expect(summary).toHaveTextContent("English");
    expect(summary).toHaveTextContent("3 words");
    expect(screen.getByTestId("overlay-captions")).toHaveTextContent("Massive clutch win!");

    fireEvent.click(screen.getByRole("button", { name: "Captions" }));
    const styleSel = screen.getByLabelText("Caption Style") as HTMLSelectElement;
    fireEvent.change(styleSel, { target: { value: "keyword-emphasis" } });
    expect(styleSel.value).toBe("keyword-emphasis");
    fireEvent.change(styleSel, { target: { value: "soft-background" } });
    expect(styleSel.value).toBe("soft-background");
    expect(screen.getByTestId("overlay-captions-pill")).toHaveStyle({
      backgroundColor: "#0F172A",
    });

    // Highlight suggestion analysis & Use Range action
    const hlBtn = screen.getByRole("button", { name: "Suggest Highlights" });
    fireEvent.click(hlBtn);
    const hlPanel = await screen.findByTestId("highlight-suggestions-panel");
    expect(hlPanel).toHaveTextContent("8.5s–26.5s");
    expect(hlPanel).toHaveTextContent("score 0.84");
    fireEvent.click(screen.getByRole("button", { name: "Use Range" }));
    expect(screen.getByDisplayValue("8.5")).toBeInTheDocument();
    expect(screen.getByDisplayValue("26.5")).toBeInTheDocument();
  });

  it("supports interactive layout controls, gameplay zoom, undo/redo/reset, and preset import", async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Find the moment. Own the edit." })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Video Studio" }));
    const zoomInput = screen.getByLabelText("Gameplay Zoom") as HTMLInputElement;
    expect(zoomInput.value).toBe("1");
    fireEvent.change(zoomInput, { target: { value: "1.5" } });
    expect(zoomInput.value).toBe("1.5");

    // Undo restores 1.0x zoom; Redo restores 1.5x zoom; Reset restores saved preset
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(zoomInput.value).toBe("1");
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    expect(zoomInput.value).toBe("1.5");
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(zoomInput.value).toBe("1");

    // 12 Pro caption presets selector + Cue Split/Emphasis check
    fireEvent.click(screen.getByRole("button", { name: "Captions" }));
    const presetSel = screen.getByLabelText("Caption Preset") as HTMLSelectElement;
    fireEvent.change(presetSel, { target: { value: "speech-bubble" } });
    expect(presetSel.value).toBe("speech-bubble");
    expect(screen.getByTestId("overlay-captions-pill")).toHaveStyle({
      backgroundColor: "#1E293B",
    });

    expect(screen.getByText("Caption Cues (0)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Cue$/ }));
    fireEvent.change(screen.getByLabelText("Caption 1 text"), { target: { value: "Manual editorial text" } });
    fireEvent.click(screen.getByRole("button", { name: "Split" }));
    expect(screen.getByText("Caption Cues (2)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Undo captions" }));
    expect(screen.getByText("Caption Cues (1)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Redo captions" }));
    expect(screen.getByText("Caption Cues (2)")).toBeInTheDocument();

    // Select demo media source & test AI Editing Director + Visual QC workflow
    const recSel = screen.getByDisplayValue("Select uploaded recording...") as HTMLSelectElement;
    fireEvent.change(recSel, { target: { value: "src-demo-1" } });

    fireEvent.click(screen.getByRole("button", { name: /Director & QC/ }));
    fireEvent.click(screen.getByRole("button", { name: "Generate Edit Plan" }));
    const epSummary = await screen.findByTestId("edit-plan-summary");
    expect(epSummary).toHaveTextContent("local-deterministic");
    expect(epSummary).toHaveTextContent("Zooms: 1");

    const qcSelect = screen.getByLabelText("QC Platform Profile") as HTMLSelectElement;
    fireEvent.change(qcSelect, { target: { value: "tiktok" } });
    fireEvent.click(screen.getByRole("button", { name: "QC + Auto-Fix" }));
    const qcPanel = await screen.findByTestId("visual-qc-panel");
    expect(qcPanel).toHaveTextContent("PASS");
    expect(qcPanel).toHaveTextContent("gameplay.zoom clamped");
  });

  it("supports Word Style Inspector, Persistent Layout Anchors, Preset Library search, and Auto Clip view", async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Find the moment. Own the edit." })).toBeInTheDocument();
    });

    // 1. Navigate to Auto Clip workflow
    fireEvent.click(screen.getAllByRole("button", { name: "Auto Clip" })[0]);
    expect(screen.getByText(/One-Click Auto Clip Workflow/i)).toBeInTheDocument();
    const intelSel = screen.getByLabelText("Editing intelligence") as HTMLSelectElement;
    fireEvent.change(intelSel, { target: { value: "openai-compatible" } });
    const consentBox = screen.getByLabelText(/Allow external metadata transfer through gateway/i) as HTMLInputElement;
    expect(consentBox.checked).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /Generate Automatic Clips/i }));
    const provBanner = await screen.findByTestId("autoclip-provider-provenance");
    expect(provBanner).toHaveTextContent("local-deterministic");
    expect(provBanner).toHaveTextContent("external_transfer_not_authorized");
    expect(provBanner).toHaveTextContent("DNA v1.0.0");

    // 2. Navigate to Presets and verify 19 caption presets + search filter
    fireEvent.click(screen.getAllByRole("button", { name: "Presets" })[0]);
    const searchInput = screen.getByPlaceholderText(/Search presets or caption styles/i) as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: "Purple Active" } });
    expect(screen.getByText("Purple Active Word")).toBeInTheDocument();

    // 3. Enter Video Studio -> Captions -> Word Style Inspector & Keyframes & Persistent Anchors
    fireEvent.click(screen.getAllByRole("button", { name: "Video Studio" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Captions" }));
    fireEvent.click(screen.getByRole("button", { name: /^Cue$/ }));

    const inspector = await screen.findByTestId("cue-word-inspector");
    expect(inspector).toBeInTheDocument();
    expect(screen.getByTestId("selected-word-style-panel")).toBeInTheDocument();

    const colorInput = screen.getByLabelText("Word Fill Color") as HTMLInputElement;
    fireEvent.change(colorInput, { target: { value: "#FF44CC" } });
    expect(colorInput.value.toLowerCase()).toBe("#ff44cc");

    const sizeInput = screen.getByLabelText("Word Font Size Scale") as HTMLInputElement;
    fireEvent.change(sizeInput, { target: { value: "1.35" } });
    expect(sizeInput.value).toBe("1.35");

    const motionSelect = screen.getByLabelText("Word Motion Effect") as HTMLSelectElement;
    fireEvent.change(motionSelect, { target: { value: "bounce" } });
    expect(motionSelect.value).toBe("bounce");

    fireEvent.click(screen.getByRole("button", { name: /Keyframe/i }));
    expect(screen.getByText("Keyframes (1)")).toBeInTheDocument();

    // Persistent Layout Anchors
    fireEvent.click(screen.getByRole("button", { name: "Gameplay Region" }));
    fireEvent.click(screen.getByRole("button", { name: "Lower Matte" }));
    expect(screen.getByTestId("overlay-captions-pill")).toBeInTheDocument();

    // Platform Safe Zone Simulation Overlay (preview-only, never rendered)
    const platSelect = screen.getByLabelText("Preview Safe Platform") as HTMLSelectElement;
    fireEvent.change(platSelect, { target: { value: "youtube-shorts" } });
    const safeOverlay = screen.getByTestId("platform-safe-zone-overlay");
    expect(safeOverlay).toHaveTextContent(/YouTube Shorts Organic UI Safe Zone/i);
    fireEvent.change(platSelect, { target: { value: "universal-9x16" } });
    expect(screen.getByTestId("platform-safe-zone-overlay")).toHaveTextContent(/Universal Cross-Platform Safe Zone/i);
  });

  it("supports 1:1 native output format, timeline split/SFX removal/undo-redo, zoom focal point, and Safe URL import UI", async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Find the moment. Own the edit." })).toBeInTheDocument();
    });

    // Safe URL Import UI in Import & Projects
    fireEvent.click(screen.getByRole("button", { name: "Import & Projects" }));
    const urlInput = screen.getByLabelText("Remote Video URL") as HTMLInputElement;
    const importBtn = screen.getByRole("button", { name: "Import URL" }) as HTMLButtonElement;
    expect(importBtn.disabled).toBe(true);
    fireEvent.change(urlInput, { target: { value: "https://example.com/sample.mp4" } });
    expect(importBtn.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/I confirm I own or have permission to clip this video/i));
    expect(importBtn.disabled).toBe(false);

    // Switch to Video Studio: 9:16 -> 1:1 Output Format
    fireEvent.click(screen.getAllByRole("button", { name: "Video Studio" })[0]);
    const formatSel = screen.getByLabelText("Output Format") as HTMLSelectElement;
    fireEvent.change(formatSel, { target: { value: "1:1" } });
    expect(screen.getByTestId("studio-9x16-canvas")).toHaveStyle({ aspectRatio: "1080 / 1080" });

    // Generate EditPlan -> Zoom Focal Point crosshair & sliders -> SFX Add/Remove -> Timeline Split & EditPlan Undo/Redo
    const recSel = screen.getByDisplayValue("Select uploaded recording...") as HTMLSelectElement;
    fireEvent.change(recSel, { target: { value: "src-demo-1" } });
    fireEvent.click(screen.getByRole("button", { name: /Director & QC/ }));
    fireEvent.click(screen.getByRole("button", { name: "Generate Edit Plan" }));
    await screen.findByTestId("edit-plan-summary");

    // Select zoom event on timeline -> verify focal crosshair + Focal X/Y sliders
    fireEvent.click(screen.getByRole("button", { name: /gameplay zoom/i }));
    expect(screen.getByTestId("zoom-focal-handle")).toBeInTheDocument();
    const focalX = screen.getByLabelText("Zoom Focal X") as HTMLInputElement;
    fireEvent.change(focalX, { target: { value: "0.72" } });
    expect(focalX.value).toBe("0.72");

    // Add & Remove SFX marker on timeline + Undo/Redo edit
    fireEvent.click(screen.getByRole("button", { name: /SFX/i }));
    const removeSfxBtn = await screen.findByLabelText("Remove SFX 1");
    fireEvent.click(removeSfxBtn);
    expect(screen.queryByLabelText("Remove SFX 1")).toBeNull();

    // Undo edit restores the removed SFX marker!
    fireEvent.click(screen.getByRole("button", { name: "Undo edit" }));
    expect(await screen.findByLabelText("Remove SFX 1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Redo edit" }));
    expect(screen.queryByLabelText("Remove SFX 1")).toBeNull();
  });
});
