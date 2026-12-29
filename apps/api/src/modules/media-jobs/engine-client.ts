import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type {
  CaptionCue,
  ClipJobSpec,
  CreatorPreset,
  DirectorProvider,
  EditingIntensity,
  EditPlan,
  FacecamDetectionResult,
  HighlightSuggestionResult,
  JobProgressEvent,
  MediaProbeResult,
  PlatformSafeProfile,
  TranscriptResult,
  VisualQCReport,
} from "@open-stream-clipper/contracts";

export interface EngineCapabilities {
  hasLibx264: boolean;
  hasH264Nvenc: boolean;
  preferredEncoder: string;
}

export interface EngineClient {
  getCapabilities(): Promise<EngineCapabilities>;
  probeMedia(inputPath: string): Promise<MediaProbeResult>;
  detectFacecam(
    inputPath: string,
    options?: {
      startSeconds?: number;
      endSeconds?: number;
      sampleCount?: number;
      allowModelDownload?: boolean;
      manualSourceBox?: { x: number; y: number; width: number; height: number } | null;
    },
  ): Promise<FacecamDetectionResult>;
  transcribeClip(
    inputPath: string,
    options?: {
      startSeconds?: number;
      endSeconds?: number;
      model?: "tiny" | "base" | "small" | "medium";
      language?: string;
      hinglish?: boolean;
      profanityFilter?: boolean;
      maxWordsPerLine?: number;
      maxCharsPerCue?: number;
      maxPauseSeconds?: number;
      breakOnSentenceEnd?: boolean;
      cueHoldMs?: number;
    },
  ): Promise<TranscriptResult>;
  suggestHighlights(
    inputPath: string,
    options?: {
      targetDurationSeconds?: number;
      minDurationSeconds?: number;
      maxDurationSeconds?: number;
      candidateCount?: number;
      includeSpeech?: boolean;
      density?: "low" | "normal" | "high";
      dedupeIou?: number;
    },
  ): Promise<HighlightSuggestionResult>;
  renderClip(
    jobSpec: ClipJobSpec,
    onProgress: (event: JobProgressEvent) => void,
  ): Promise<{ finalEvent: JobProgressEvent }>;
  directEdit?(
    inputPath: string,
    options?: {
      startSeconds?: number;
      endSeconds?: number;
      preset?: CreatorPreset | null;
      cues?: CaptionCue[];
      intensity?: EditingIntensity;
      provider?: DirectorProvider;
      model?: string;
      allowExternalTransfer?: boolean;
      removeDeadSpace?: boolean;
      colorEnhance?: boolean;
      normalizeLoudness?: boolean;
    },
  ): Promise<EditPlan>;
  visualQc?(
    inputPath: string,
    preset: CreatorPreset,
    options?: {
      cues?: CaptionCue[];
      editPlan?: EditPlan | null;
      renderedMp4Path?: string | null;
      profile?: PlatformSafeProfile;
      autoFix?: boolean;
      stressTest?: boolean;
    },
  ): Promise<{ report: VisualQCReport; preset: CreatorPreset }>;
  renderPreviewFrame?(
    jobSpec: ClipJobSpec,
    timeSeconds: number,
    outPngPath: string,
  ): Promise<string>;
  generateTimelineAssets?(
    inputPath: string,
    startSeconds: number,
    endSeconds: number,
    outDir: string,
  ): Promise<{ startSeconds: number; endSeconds: number; thumbnails: string[]; waveform: number[] }>;
  qualifyAiProvider?(
    provider: DirectorProvider,
    options?: { allowExternalTransfer?: boolean; model?: string; baseUrl?: string },
  ): Promise<Record<string, unknown>>;
  generateCaptionPreviews?(outDir: string): Promise<{ count: number; previews: Array<{ id: string; label: string; file: string }> }>;
}

export interface PythonEngineClientOptions {
  pythonExecutable: string;
  enginePythonDir: string;
  scratchDir: string;
  capabilitiesTimeoutMs?: number;
  probeTimeoutMs?: number;
  renderTimeoutMs?: number;
}

function buildControlledEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH || "",
    PYTHONUNBUFFERED: "1",
    PYTHONIOENCODING: "utf-8",
  };
  for (const key of [
    "PATHEXT",
    "SystemRoot",
    "COMSPEC",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "HOME",
    "LOCALAPPDATA",
    "OSC_MODELS_DIR",
    "OSC_LOCAL_DIR",
    "HF_HOME",
    "HF_HUB_OFFLINE",
    "CUDA_PATH",
    "GEMINI_API_KEY",
    "OSC_GEMINI_MODEL",
    "OSC_OPENAI_BASE_URL",
    "OSC_OPENAI_MODEL",
    "OSC_OPENAI_API_KEY",
    "OSC_AI_TIMEOUT_SECONDS",
    "OSC_OPENAI_LOCAL_ONLY",
    "OSC_EDITING_DNA_PATH",
    "OSC_EDITING_DNA_V2",
    "OSC_AI_SESSION_BUDGET",
    "OSC_REFERENCE_LAYOUT",
  ]) {
    if (process.env[key]) {
      env[key] = process.env[key];
    }
  }
  return env;
}

export class PythonEngineClient implements EngineClient {
  private readonly pythonExecutable: string;
  private readonly enginePythonDir: string;
  private readonly scratchDir: string;
  private readonly capabilitiesTimeoutMs: number;
  private readonly probeTimeoutMs: number;
  private readonly renderTimeoutMs: number;

  constructor(options: PythonEngineClientOptions) {
    this.pythonExecutable = options.pythonExecutable;
    this.enginePythonDir = options.enginePythonDir;
    this.scratchDir = options.scratchDir;
    this.capabilitiesTimeoutMs = options.capabilitiesTimeoutMs ?? 15_000;
    this.probeTimeoutMs = options.probeTimeoutMs ?? 30_000;
    this.renderTimeoutMs = options.renderTimeoutMs ?? 600_000;
    fs.mkdirSync(this.scratchDir, { recursive: true });
  }

  private runJsonCommand<T>(args: string[], timeoutMs: number): Promise<T> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.pythonExecutable, args, {
        cwd: this.enginePythonDir,
        env: buildControlledEnv(),
        shell: false,
        windowsHide: true,
      });

      const started = Date.now();
      let stdout = "";
      let stderr = "";
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill();
        reject(new Error(`Python engine timed out after ${timeoutMs}ms (${args[2] || "command"})`));
      }, timeoutMs);

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });

      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });

      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Failed to spawn Python engine: ${err.message}`));
      });

      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (args[2] === "direct-edit" || args[2] === "qualify-ai-provider") {
          const stages = stderr.split(/\r?\n/).filter(line => line.startsWith("OSC_AI_STAGE ")).map(line => {
            try {
              const raw = JSON.parse(line.slice(13));
              return Object.fromEntries(["stage", "elapsedMs", "ok", "requestedModel", "reportedModel", "reportedProvider", "attemptsMade"].filter(k => typeof raw[k] === "number" || typeof raw[k] === "boolean" || (typeof raw[k] === "string" && /^[a-zA-Z0-9_./:-]{1,120}$/.test(raw[k]))).map(k => [k, raw[k]]));
            } catch { return {}; }
          });
          console.error(JSON.stringify({ event: "ai_engine_timing", command: args[2], elapsedMs: Date.now()-started, exitCode: code, keyPresent: Boolean(process.env.OSC_OPENAI_API_KEY), stages }));
        }
        if (code !== 0) {
          reject(new Error(`Python engine exited with code ${code}: ${stderr.trim() || stdout.trim()}`));
          return;
        }
        try {
          resolve(JSON.parse(stdout) as T);
        } catch (err) {
          reject(
            new Error(
              `Invalid JSON returned by Python engine: ${(err as Error).message}. Output: ${stdout.slice(0, 400)}`,
            ),
          );
        }
      });
    });
  }

  public async getCapabilities(): Promise<EngineCapabilities> {
    return this.runJsonCommand<EngineCapabilities>(
      ["-m", "osc_engine.cli", "capabilities"],
      this.capabilitiesTimeoutMs,
    );
  }

  public async probeMedia(inputPath: string): Promise<MediaProbeResult> {
    return this.runJsonCommand<MediaProbeResult>(
      ["-m", "osc_engine.cli", "probe", inputPath],
      this.probeTimeoutMs,
    );
  }

  public async detectFacecam(
    inputPath: string,
    options?: {
      startSeconds?: number;
      endSeconds?: number;
      sampleCount?: number;
      allowModelDownload?: boolean;
      manualSourceBox?: { x: number; y: number; width: number; height: number } | null;
    },
  ): Promise<FacecamDetectionResult> {
    const args = ["-m", "osc_engine.cli", "detect-facecam", inputPath];
    if (options?.startSeconds !== undefined) {
      args.push("--start", String(options.startSeconds));
    }
    if (options?.endSeconds !== undefined) {
      args.push("--end", String(options.endSeconds));
    }
    if (options?.sampleCount !== undefined) {
      args.push("--samples", String(options.sampleCount));
    }
    if (options?.allowModelDownload) {
      args.push("--allow-download");
    }
    if (options?.manualSourceBox) {
      args.push("--manual-source-box", JSON.stringify(options.manualSourceBox));
    }
    return this.runJsonCommand<FacecamDetectionResult>(args, Math.max(this.probeTimeoutMs, 60_000));
  }

  public async transcribeClip(
    inputPath: string,
    options?: {
      startSeconds?: number;
      endSeconds?: number;
      model?: "tiny" | "base" | "small" | "medium";
      language?: string;
      hinglish?: boolean;
      profanityFilter?: boolean;
      maxWordsPerLine?: number;
      maxCharsPerCue?: number;
      maxPauseSeconds?: number;
      breakOnSentenceEnd?: boolean;
      cueHoldMs?: number;
    },
  ): Promise<TranscriptResult> {
    const args = ["-m", "osc_engine.cli", "transcribe", inputPath];
    if (options?.startSeconds !== undefined) {
      args.push("--start", String(options.startSeconds));
    }
    if (options?.endSeconds !== undefined) {
      args.push("--end", String(options.endSeconds));
    }
    if (options?.model) {
      args.push("--model", options.model);
    }
    if (options?.language) {
      args.push("--language", options.language);
    }
    if (options?.hinglish) {
      args.push("--hinglish");
    }
    if (options?.profanityFilter) {
      args.push("--profanity-filter");
    }
    if (options?.maxWordsPerLine !== undefined) {
      args.push("--max-words", String(options.maxWordsPerLine));
    }
    if (options?.maxCharsPerCue !== undefined) {
      args.push("--max-chars", String(options.maxCharsPerCue));
    }
    if (options?.maxPauseSeconds !== undefined) {
      args.push("--max-pause", String(options.maxPauseSeconds));
    }
    if (options?.breakOnSentenceEnd === false) {
      args.push("--no-sentence-break");
    }
    if (options?.cueHoldMs !== undefined) {
      args.push("--cue-hold-ms", String(options.cueHoldMs));
    }
    return this.runJsonCommand<TranscriptResult>(args, Math.max(this.renderTimeoutMs, 180_000));
  }

  public async suggestHighlights(
    inputPath: string,
    options?: {
      targetDurationSeconds?: number;
      minDurationSeconds?: number;
      maxDurationSeconds?: number;
      candidateCount?: number;
      includeSpeech?: boolean;
      density?: "low" | "normal" | "high";
      dedupeIou?: number;
    },
  ): Promise<HighlightSuggestionResult> {
    const args = ["-m", "osc_engine.cli", "suggest-highlights", inputPath];
    if (options?.targetDurationSeconds !== undefined) {
      args.push("--target-duration", String(options.targetDurationSeconds));
    }
    if (options?.minDurationSeconds !== undefined) {
      args.push("--min-duration", String(options.minDurationSeconds));
    }
    if (options?.maxDurationSeconds !== undefined) {
      args.push("--max-duration", String(options.maxDurationSeconds));
    }
    if (options?.candidateCount !== undefined) {
      args.push("--candidates", String(options.candidateCount));
    }
    if (options?.density) {
      args.push("--density", options.density);
    }
    if (options?.dedupeIou !== undefined) {
      args.push("--dedupe-iou", String(options.dedupeIou));
    }
    if (options?.includeSpeech) {
      args.push("--speech");
    }
    return this.runJsonCommand<HighlightSuggestionResult>(args, Math.max(this.renderTimeoutMs, 180_000));
  }

  public async renderClip(
    jobSpec: ClipJobSpec,
    onProgress: (event: JobProgressEvent) => void,
  ): Promise<{ finalEvent: JobProgressEvent }> {
    const specPath = path.join(this.scratchDir, `${jobSpec.jobId}.job.json`);
    fs.writeFileSync(specPath, JSON.stringify(jobSpec, null, 2), "utf8");

    try {
      return await new Promise<{ finalEvent: JobProgressEvent }>((resolve, reject) => {
        const child = spawn(
          this.pythonExecutable,
          ["-m", "osc_engine.cli", "render", specPath],
          {
            cwd: this.enginePythonDir,
            env: buildControlledEnv(),
            shell: false,
            windowsHide: true,
          },
        );

        let lineBuffer = "";
        let stderr = "";
        let lastEvent: JobProgressEvent | null = null;
        let settled = false;

        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          child.kill();
          reject(new Error(`Python render timed out after ${this.renderTimeoutMs}ms`));
        }, this.renderTimeoutMs);

        const handleLine = (line: string) => {
          const trimmed = line.trim();
          if (!trimmed) return;
          try {
            const evt = JSON.parse(trimmed) as JobProgressEvent;
            lastEvent = evt;
            onProgress(evt);
          } catch {
            // Non-JSON diagnostic line ignored for progress parsing
          }
        };

        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
          lineBuffer += chunk;
          const parts = lineBuffer.split(/\r?\n/);
          lineBuffer = parts.pop() ?? "";
          for (const part of parts) {
            handleLine(part);
          }
        });

        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (chunk: string) => {
          stderr += chunk;
        });

        child.on("error", (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Failed to spawn Python render process: ${err.message}`));
        });

        child.on("close", (code) => {
          if (lineBuffer.trim()) {
            handleLine(lineBuffer);
          }
          if (settled) return;
          settled = true;
          clearTimeout(timer);

          if (code !== 0) {
            const errDetail = lastEvent?.stage === "failed"
              ? lastEvent.message
              : stderr.trim() || `Python render exited with code ${code}`;
            reject(new Error(errDetail));
            return;
          }

          if (!lastEvent || lastEvent.stage !== "completed") {
            reject(new Error("Python render exited 0 without a completed progress event."));
            return;
          }
          resolve({ finalEvent: lastEvent });
        });
      });
    } finally {
      if (fs.existsSync(specPath)) {
        fs.unlinkSync(specPath);
      }
    }
  }

  public async directEdit(
    inputPath: string,
    options?: {
      startSeconds?: number;
      endSeconds?: number;
      preset?: CreatorPreset | null;
      cues?: CaptionCue[];
      intensity?: EditingIntensity;
      provider?: DirectorProvider;
      model?: string;
      allowExternalTransfer?: boolean;
      removeDeadSpace?: boolean;
      colorEnhance?: boolean;
      normalizeLoudness?: boolean;
    },
  ): Promise<EditPlan> {
    const uid = crypto.randomUUID();
    const temps: string[] = [];
    const args = ["-m", "osc_engine.cli", "direct-edit", inputPath];
    if (options?.startSeconds !== undefined) args.push("--start", String(options.startSeconds));
    if (options?.endSeconds !== undefined) args.push("--end", String(options.endSeconds));
    if (options?.intensity) args.push("--intensity", options.intensity);
    if (options?.provider) args.push("--provider", options.provider);
    if (options?.model) args.push("--model", options.model);
    if (options?.allowExternalTransfer) args.push("--allow-external-transfer");
    if (options?.removeDeadSpace) args.push("--remove-dead-space");
    if (options?.colorEnhance) args.push("--color-enhance");
    if (options?.normalizeLoudness === false) args.push("--no-loudnorm");
    if (options?.preset) {
      const p = path.join(this.scratchDir, `${uid}.preset.json`);
      fs.writeFileSync(p, JSON.stringify(options.preset), "utf8");
      temps.push(p);
      args.push("--preset-json", p);
    }
    if (options?.cues?.length) {
      const cp = path.join(this.scratchDir, `${uid}.cues.json`);
      fs.writeFileSync(cp, JSON.stringify(options.cues), "utf8");
      temps.push(cp);
      args.push("--cues-json", cp);
    }
    try {
      return await this.runJsonCommand<EditPlan>(args, Math.max(this.probeTimeoutMs, 45_000));
    } finally {
      for (const f of temps) {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      }
    }
  }

  public async visualQc(
    inputPath: string,
    preset: CreatorPreset,
    options?: {
      cues?: CaptionCue[];
      editPlan?: EditPlan | null;
      renderedMp4Path?: string | null;
      profile?: PlatformSafeProfile;
      autoFix?: boolean;
      stressTest?: boolean;
    },
  ): Promise<{ report: VisualQCReport; preset: CreatorPreset }> {
    const uid = crypto.randomUUID();
    const temps: string[] = [];
    const presetFile = path.join(this.scratchDir, `${uid}.qc.preset.json`);
    fs.writeFileSync(presetFile, JSON.stringify(preset), "utf8");
    temps.push(presetFile);
    const args = ["-m", "osc_engine.cli", "visual-qc", inputPath, "--preset-json", presetFile];
    if (options?.profile) args.push("--profile", options.profile);
    if (options?.autoFix) args.push("--auto-fix");
    if (options?.stressTest) args.push("--stress-test");
    if (options?.renderedMp4Path) args.push("--rendered-mp4", options.renderedMp4Path);
    if (options?.cues?.length) {
      const cp = path.join(this.scratchDir, `${uid}.qc.cues.json`);
      fs.writeFileSync(cp, JSON.stringify(options.cues), "utf8");
      temps.push(cp);
      args.push("--cues-json", cp);
    }
    if (options?.editPlan) {
      const ep = path.join(this.scratchDir, `${uid}.qc.ep.json`);
      fs.writeFileSync(ep, JSON.stringify(options.editPlan), "utf8");
      temps.push(ep);
      args.push("--edit-plan-json", ep);
    }
    try {
      return await this.runJsonCommand<{ report: VisualQCReport; preset: CreatorPreset }>(
        args,
        Math.max(this.renderTimeoutMs, 120_000),
      );
    } finally {
      for (const f of temps) {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      }
    }
  }

  public async renderPreviewFrame(
    jobSpec: ClipJobSpec,
    timeSeconds: number,
    outPngPath: string,
  ): Promise<string> {
    const specPath = path.join(this.scratchDir, `${jobSpec.jobId}.frame.json`);
    fs.writeFileSync(specPath, JSON.stringify(jobSpec), "utf8");
    try {
      const res = await this.runJsonCommand<{ outputPath: string }>(
        ["-m", "osc_engine.cli", "render-frame", specPath, "--time", String(timeSeconds), "--out", outPngPath],
        45_000,
      );
      return res.outputPath;
    } finally {
      if (fs.existsSync(specPath)) fs.unlinkSync(specPath);
    }
  }

  public async generateTimelineAssets(
    inputPath: string,
    startSeconds: number,
    endSeconds: number,
    outDir: string,
  ): Promise<{ startSeconds: number; endSeconds: number; thumbnails: string[]; waveform: number[] }> {
    return this.runJsonCommand(
      [
        "-m", "osc_engine.cli", "timeline-assets", inputPath,
        "--start", String(startSeconds), "--end", String(endSeconds), "--out-dir", outDir,
      ],
      45_000,
    );
  }

  public async qualifyAiProvider(
    provider: DirectorProvider,
    options?: { allowExternalTransfer?: boolean; model?: string; baseUrl?: string },
  ): Promise<Record<string, unknown>> {
    const args = ["-m", "osc_engine.cli", "qualify-provider", "--provider", provider];
    if (options?.allowExternalTransfer) args.push("--allow-external-transfer");
    if (options?.model) args.push("--model", options.model);
    if (options?.baseUrl) args.push("--base-url", options.baseUrl);
    return this.runJsonCommand(args, 25_000);
  }

  public async generateCaptionPreviews(
    outDir: string,
  ): Promise<{ count: number; previews: Array<{ id: string; label: string; file: string }> }> {
    return this.runJsonCommand(
      ["-m", "osc_engine.cli", "caption-previews", "--out-dir", outDir],
      45_000,
    );
  }
}
