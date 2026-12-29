import type {
  CaptionCue,
  ClipRequestStatus,
  CreatorPreset,
  DirectorProvider,
  EditingIntensity,
  EditPlan,
  EncoderChoice,
  FacecamDetectionResult,
  HighlightSuggestionResult,
  MediaProbeResult,
  PlatformSafeProfile,
  TranscriptResult,
  VisualQCReport,
} from "@open-stream-clipper/contracts";
import type {
  AppSettingsRecord,
  ClipRequestRecord,
  CreatorBrandingSettings,
  CreatorPlatform,
  CreatorWorkspace,
  MediaJobRecord,
  MediaSourceRecord,
  ReviewEventRecord,
} from "@open-stream-clipper/contracts/domain";

export interface PresetRecord {
  id: string;
  name: string;
  creatorWorkspaceId?: string | null;
  isSystem: boolean;
  templateId: string;
  spec: CreatorPreset;
  createdAt: string;
  updatedAt: string;
}

export interface EngineCapabilities {
  hasLibx264: boolean;
  hasH264Nvenc: boolean;
  preferredEncoder: string;
}

export interface HealthResponse {
  status: string;
  service: string;
  version: string;
  nodeVersion: string;
  database: {
    adapter: string;
    migrations: string[];
    foreignKeysEnabled: boolean;
  };
  engineCapabilities: EngineCapabilities | null;
}

export interface ExportListItem {
  job: MediaJobRecord;
  clipRequest: ClipRequestRecord | null;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const text = await res.text();
  let data: any;
  try { data = text ? JSON.parse(text) : {}; }
  catch { throw new Error(`Studio API returned a non-JSON response (HTTP ${res.status}). Check that Cliporyx is running and view the server log.`); }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getHealth: () => requestJson<HealthResponse>("/api/v1/health"),

  getSettings: () =>
    requestJson<{ settings: AppSettingsRecord; capabilities: EngineCapabilities | null }>(
      "/api/v1/settings",
    ),
  updateSettings: (payload: Partial<AppSettingsRecord>) =>
    requestJson<{ settings: AppSettingsRecord }>("/api/v1/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }),

  listCreators: () => requestJson<{ creators: CreatorWorkspace[] }>("/api/v1/creators"),
  getCreator: (id: string) =>
    requestJson<{
      creator: CreatorWorkspace;
      clipRequests: ClipRequestRecord[];
      presets: PresetRecord[];
    }>(`/api/v1/creators/${encodeURIComponent(id)}`),
  createCreator: (payload: {
    name: string;
    handle: string;
    platform: CreatorPlatform;
    bio?: string;
    defaultPresetId?: string | null;
    branding?: CreatorBrandingSettings;
  }) =>
    requestJson<{ creator: CreatorWorkspace }>("/api/v1/creators", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }),
  updateCreator: (
    id: string,
    payload: Partial<{
      name: string;
      handle: string;
      platform: CreatorPlatform;
      bio: string;
      defaultPresetId: string | null;
      branding: CreatorBrandingSettings;
    }>,
  ) =>
    requestJson<{ creator: CreatorWorkspace }>(`/api/v1/creators/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }),
  uploadCreatorLogo: (creatorId: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return requestJson<{ creator: CreatorWorkspace }>(
      `/api/v1/creators/${encodeURIComponent(creatorId)}/logo`,
      { method: "POST", body: form },
    );
  },

  listPresets: (creatorId?: string) => {
    const qs = creatorId ? `?creatorId=${encodeURIComponent(creatorId)}` : "";
    return requestJson<{ presets: PresetRecord[] }>(`/api/v1/presets${qs}`);
  },
  createPreset: (payload: {
    name: string;
    creatorWorkspaceId?: string | null;
    spec: Omit<CreatorPreset, "id"> & { id?: string };
  }) =>
    requestJson<{ preset: PresetRecord }>("/api/v1/presets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }),
  updatePreset: (
    id: string,
    payload: { name?: string; creatorWorkspaceId?: string | null; spec: CreatorPreset },
  ) =>
    requestJson<{ preset: PresetRecord }>(`/api/v1/presets/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }),
  deletePreset: (id: string) =>
    requestJson<{ deleted: boolean; id: string }>(`/api/v1/presets/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  listMediaLibrary: () =>
    requestJson<{
      mediaSources: MediaSourceRecord[];
      libraryFiles: Array<{ displayName: string; filePath: string; sizeBytes: number }>;
    }>("/api/v1/media/library"),
  uploadMedia: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return requestJson<{ mediaSource: MediaSourceRecord }>("/api/v1/media/upload", {
      method: "POST",
      body: form,
    });
  },
  registerLocalMedia: (filePath: string) =>
    requestJson<{ mediaSource: MediaSourceRecord }>("/api/v1/media/register-local", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ filePath }),
    }),
  importMediaFromUrl: (payload: { url: string; rightsConfirmed: boolean; title?: string }) =>
    requestJson<{ mediaSource: MediaSourceRecord; importMethod: string }>("/api/v1/media/import-url", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }),
  probeMedia: (sourceId: string) =>
    requestJson<{ mediaSource: MediaSourceRecord; probe: MediaProbeResult }>("/api/v1/media/probe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourceId }),
    }),
  detectFacecam: (
    sourceId: string,
    opts?: { startSeconds?: number; endSeconds?: number; sampleCount?: number; refresh?: boolean },
  ) =>
    requestJson<{
      mediaSource: MediaSourceRecord;
      detection: FacecamDetectionResult;
      cached: boolean;
    }>(`/api/v1/media/${encodeURIComponent(sourceId)}/detect-facecam`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(opts ?? {}),
    }),
  transcribeClip: (
    sourceId: string,
    opts?: {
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
      refresh?: boolean;
    },
  ) =>
    requestJson<{
      mediaSource: MediaSourceRecord;
      transcript: TranscriptResult;
      cached: boolean;
    }>(`/api/v1/media/${encodeURIComponent(sourceId)}/transcribe`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(opts ?? {}),
    }),
  suggestHighlights: (
    sourceId: string,
    opts?: {
      targetDurationSeconds?: number;
      minDurationSeconds?: number;
      maxDurationSeconds?: number;
      candidateCount?: number;
      includeSpeech?: boolean;
      density?: "low" | "normal" | "high";
      dedupeIou?: number;
      refresh?: boolean;
    },
  ) =>
    requestJson<{
      mediaSource: MediaSourceRecord;
      highlights: HighlightSuggestionResult;
      cached: boolean;
    }>(`/api/v1/media/${encodeURIComponent(sourceId)}/suggest-highlights`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(opts ?? {}),
    }),
  generateClipRequestCaptions: (
    clipRequestId: string,
    opts?: {
      model?: "tiny" | "base" | "small" | "medium";
      language?: string;
      hinglish?: boolean;
      profanityFilter?: boolean;
      maxWordsPerLine?: number;
      captionStyle?: CreatorPreset["captions"]["animationStyle"];
    },
  ) =>
    requestJson<{ clipRequest: ClipRequestRecord; transcript: TranscriptResult }>(
      `/api/v1/clip-requests/${encodeURIComponent(clipRequestId)}/generate-captions`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(opts ?? {}),
      },
    ),

  listClipRequests: (filter?: {
    status?: ClipRequestStatus;
    creatorId?: string;
    q?: string;
  }) => {
    const params = new URLSearchParams();
    if (filter?.status) params.set("status", filter.status);
    if (filter?.creatorId) params.set("creatorId", filter.creatorId);
    if (filter?.q) params.set("q", filter.q);
    const qs = params.toString() ? `?${params.toString()}` : "";
    return requestJson<{ clipRequests: ClipRequestRecord[] }>(`/api/v1/clip-requests${qs}`);
  },
  getClipRequestDetail: (id: string) =>
    requestJson<{
      clipRequest: ClipRequestRecord;
      jobs: MediaJobRecord[];
      reviewEvents: ReviewEventRecord[];
    }>(`/api/v1/clip-requests/${encodeURIComponent(id)}`),
  createClipRequest: (payload: {
    title: string;
    sourcePlatform?: ClipRequestRecord["sourcePlatform"];
    sourceMediaId?: string | null;
    sourceLabel?: string;
    startSeconds: number;
    endSeconds: number;
    requesterName?: string | null;
    creatorWorkspaceId: string;
    presetId: string;
    presetOverride?: CreatorPreset | null;
    captionCues?: CaptionCue[];
  }) =>
    requestJson<{ clipRequest: ClipRequestRecord }>("/api/v1/clip-requests", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }),
  updateClipRequest: (
    id: string,
    payload: Partial<{
      title: string;
      sourceMediaId: string | null;
      sourceLabel: string;
      startSeconds: number;
      endSeconds: number;
      presetId: string;
      presetOverride: CreatorPreset | null;
      captionCues: CaptionCue[];
    }>,
  ) =>
    requestJson<{ clipRequest: ClipRequestRecord }>(
      `/api/v1/clip-requests/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      },
    ),
  renderClipRequest: (
    id: string,
    payload?: {
      presetOverride?: CreatorPreset | null;
      captionCues?: CaptionCue[];
      startSeconds?: number;
      endSeconds?: number;
      encoder?: EncoderChoice;
    aiProvider?: "local-deterministic" | "openai-compatible";
    aiModel?: string;
    allowExternalTransfer?: boolean;
    },
  ) =>
    requestJson<{ job: MediaJobRecord; clipRequest: ClipRequestRecord }>(
      `/api/v1/clip-requests/${encodeURIComponent(id)}/render`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload ?? {}),
      },
    ),

  approveClipRequest: (id: string, note?: string) =>
    requestJson<{ clipRequest: ClipRequestRecord; reviewEvent: ReviewEventRecord }>(
      `/api/v1/clip-requests/${encodeURIComponent(id)}/approve`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ note }),
      },
    ),
  requestClipChanges: (id: string, note?: string) =>
    requestJson<{ clipRequest: ClipRequestRecord; reviewEvent: ReviewEventRecord }>(
      `/api/v1/clip-requests/${encodeURIComponent(id)}/request-changes`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ note }),
      },
    ),
  deliverClipRequest: (id: string, note?: string) =>
    requestJson<{ clipRequest: ClipRequestRecord; reviewEvent: ReviewEventRecord }>(
      `/api/v1/clip-requests/${encodeURIComponent(id)}/deliver`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ note }),
      },
    ),

  aiDirectClip: (
    id: string,
    payload?: {
      intensity?: EditingIntensity;
      provider?: DirectorProvider;
      model?: string;
      allowExternalTransfer?: boolean;
      removeDeadSpace?: boolean;
      colorEnhance?: boolean;
      normalizeLoudness?: boolean;
    },
  ) =>
    requestJson<{ clipRequest: ClipRequestRecord; editPlan: EditPlan }>(
      `/api/v1/clip-requests/${encodeURIComponent(id)}/ai-direct`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload ?? {}),
      },
    ),
  updateClipEditPlan: (id: string, editPlan: EditPlan | null) =>
    requestJson<{ clipRequest: ClipRequestRecord; editPlan: EditPlan | null }>(
      `/api/v1/clip-requests/${encodeURIComponent(id)}/edit-plan`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ editPlan }),
      },
    ),
  runVisualQc: (
    id: string,
    payload?: {
      profile?: PlatformSafeProfile;
      autoFix?: boolean;
      stressTest?: boolean;
      preset?: CreatorPreset;
    },
  ) =>
    requestJson<{ report: VisualQCReport; preset: CreatorPreset; clipRequest: ClipRequestRecord }>(
      `/api/v1/clip-requests/${encodeURIComponent(id)}/visual-qc`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload ?? {}),
      },
    ),

  getJob: (id: string) => requestJson<{ job: MediaJobRecord }>(`/api/v1/jobs/${encodeURIComponent(id)}`),
  cancelJob: (id: string) =>
    requestJson<{ job: MediaJobRecord }>(`/api/v1/jobs/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
    }),
  listExports: () => requestJson<{ exports: ExportListItem[] }>("/api/v1/exports"),

  getTimelineAssets: (sourceId: string, startSeconds: number, endSeconds: number) =>
    requestJson<{
      cacheKey: string;
      startSeconds: number;
      endSeconds: number;
      waveform: number[];
      thumbnailUrls: string[];
    }>(`/api/v1/media/${encodeURIComponent(sourceId)}/timeline-assets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ startSeconds, endSeconds }),
    }),

  renderPreviewFrameBlob: async (
    sourceId: string,
    payload: {
      startSeconds: number;
      endSeconds: number;
      clipTimeSeconds: number;
      preset: CreatorPreset;
      captionCues: CaptionCue[];
      editPlan?: EditPlan | null;
    },
  ): Promise<string> => {
    const res = await fetch(`/api/v1/media/${encodeURIComponent(sourceId)}/preview-frame`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(txt || `Preview frame failed (${res.status})`);
    }
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  },

  runLocalAutoClipWorkflow: (payload: {
    sourceId?: string;
    filePath?: string;
    creatorWorkspaceId?: string;
    presetId?: string;
    titlePrefix?: string;
    intensity?: "restrained" | "balanced" | "energetic";
    targetDurationSeconds?: number;
    outputAspectRatio?: "9:16" | "1:1";
    candidateCount?: number;
    renderCount?: number;
    includeSpeech?: boolean;
    captionLanguage?: string;
    hinglish?: boolean;
    detectFacecam?: boolean;
    generateCaptions?: boolean;
    captionModel?: "tiny" | "base" | "small" | "medium";
    captionStyle?: string;
    excludeEmbeddedFacecamFromGameplay?: boolean;
    encoder?: EncoderChoice;
    aiProvider?: "local-deterministic" | "openai-compatible";
    aiModel?: string;
    allowExternalTransfer?: boolean;
  }) =>
    requestJson<{
      workflow: string;
      reviewPolicy: string;
      mediaSource: { id: string; displayName: string; probe?: MediaProbeResult | null };
      highlights: HighlightSuggestionResult | null;
      facecamDetection: FacecamDetectionResult | null;
      appliedPresetId: string;
      clips: Array<{
        clipRequest: ClipRequestRecord;
        job: MediaJobRecord;
        candidate: unknown;
        transcript: TranscriptResult | null;
      }>;
    }>("/api/v1/automation/local-clip-workflow", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }),

  qualifyAiProvider: (payload: {
    provider: DirectorProvider;
    allowExternalTransfer?: boolean;
    model?: string;
    baseUrl?: string;
  }) =>
    requestJson<{ qualification: Record<string, unknown> }>("/api/v1/ai/qualify-provider", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }),

  pollJobStatus: (jobId: string, onProgress: (job: MediaJobRecord) => void, onConnectionError?: () => void): (() => void) => {
    let closed=false, failures=0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll=async()=>{
      if (closed) return;
      try {
        const {job}=await requestJson<{job?:MediaJobRecord}>(`/api/v1/jobs/${encodeURIComponent(jobId)}`, {signal:AbortSignal.timeout(12000)});
        if(!job?.id)throw new Error("Missing job status payload");
        if(closed)return;
        failures=0; onProgress(job);
        if(job.status==="COMPLETED"||job.status==="FAILED"){closed=true;return;}
      } catch { if(closed)return; if(++failures>=4){closed=true;onConnectionError?.();return;} }
      if(!closed)timer=setTimeout(poll,1500);
    };
    void poll();
    return ()=>{closed=true;if(timer)clearTimeout(timer);};
  },

  subscribeJobEvents: (
    jobId: string,
    onProgress: (job: MediaJobRecord) => void,
    onConnectionError?: () => void,
  ): (() => void) => {
    const source = new EventSource(`/api/v1/jobs/${encodeURIComponent(jobId)}/events`);
    source.addEventListener("progress", (evt) => {
      try {
        const job = JSON.parse((evt as MessageEvent<string>).data) as MediaJobRecord;
        onProgress(job);
        if (job.status === "COMPLETED" || job.status === "FAILED") {
          source.close();
        }
      } catch {
        // ignore malformed event chunk
      }
    });
    source.onerror = () => {
      source.close();
      onConnectionError?.();
    };
    return () => source.close();
  },
};
