import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Film,
  Loader2,
  Play,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Upload,
} from "lucide-react";
import type { EditingIntensity, EncoderChoice } from "@open-stream-clipper/contracts";
import type {
  ClipRequestRecord,
  CreatorWorkspace,
  MediaJobRecord,
  MediaSourceRecord,
} from "@open-stream-clipper/contracts/domain";
import { api, type PresetRecord } from "../api/client";
import { CAPTION_PRESET_LIBRARY } from "../utils/captionPresets";
import { ApprovalStatusBadge, RequestStatusBadge } from "./StatusBadge";

interface AutoClipViewProps {
  projectsOnly: boolean;
  onAnalyze: () => void;
  clipRequests: ClipRequestRecord[];
  creators: CreatorWorkspace[];
  presets: PresetRecord[];
  mediaSources: MediaSourceRecord[];
  selectedCreatorId: string | null;
  onRefresh: () => Promise<void>;
  onOpenClipInStudio: (clipId: string) => void;
}

export function AutoClipView({
  projectsOnly,
  onAnalyze,
  clipRequests,
  creators,
  presets,
  mediaSources,
  selectedCreatorId,
  onRefresh,
  onOpenClipInStudio,
}: AutoClipViewProps) {
  const [sourceMediaId, setSourceMediaId] = useState(mediaSources[0]?.id ?? "");
  const [creatorId, setCreatorId] = useState(selectedCreatorId ?? creators[0]?.id ?? "");
  const [presetId, setPresetId] = useState("auto");
  const [captionStyle, setCaptionStyle] = useState("purple-active-word");
  const [captionModel, setCaptionModel] = useState<"tiny" | "base" | "small" | "medium">("base");
  const [language, setLanguage] = useState("auto");
  const [aiProvider, setAiProvider] = useState<"local-deterministic" | "openai-compatible">("local-deterministic");
  const [allowTransfer, setAllowTransfer] = useState(false);
  const [providerStatus, setProviderStatus] = useState<string | null>(null);
  const [intensity, setIntensity] = useState<EditingIntensity>("balanced");
  const [targetDuration, setTargetDuration] = useState(25);
  const [outputAspectRatio, setOutputAspectRatio] = useState<"9:16" | "1:1">("9:16");
  const [renderCount, setRenderCount] = useState(1);
  const [excludeCam, setExcludeCam] = useState(true);
  const [encoder, setEncoder] = useState<EncoderChoice>("auto");

  const [libraryFiles, setLibraryFiles] = useState<Array<{ displayName: string; filePath: string; sizeBytes: number }>>([]);
  const [importUrl, setImportUrl] = useState("");
  const [importRights, setImportRights] = useState(false);
  const [importing, setImporting] = useState(false);
  const [running, setRunning] = useState(false);
  const [stageLabel, setStageLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resultClips, setResultClips] = useState<Array<{ clipRequest: ClipRequestRecord; job: MediaJobRecord }>>([]);
  const stopSubsRef = useRef<Array<() => void>>([]);

  useEffect(() => {
    void api.listMediaLibrary().then((r) => setLibraryFiles(r.libraryFiles)).catch(() => {});
    return () => {
      for (const stop of stopSubsRef.current) stop();
    };
  }, [mediaSources.length]);

  async function handleUpload(file: File) {
    setImporting(true);
    setError(null);
    try {
      const { mediaSource } = await api.uploadMedia(file);
      await onRefresh();
      setSourceMediaId(mediaSource.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setImporting(false);
    }
  }

  async function handleRegisterLibrary(filePath: string) {
    if (!filePath) return;
    setError(null);
    try {
      const { mediaSource } = await api.registerLocalMedia(filePath);
      await onRefresh();
      setSourceMediaId(mediaSource.id);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleImportUrl(e: React.FormEvent) {
    e.preventDefault();
    if (!importUrl.trim()) return;
    setImporting(true);
    setError(null);
    try {
      const { mediaSource } = await api.importMediaFromUrl({
        url: importUrl.trim(),
        rightsConfirmed: importRights,
      });
      await onRefresh();
      setSourceMediaId(mediaSource.id);
      setImportUrl("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setImporting(false);
    }
  }

  async function handleRunAutoClip() {
    if (!sourceMediaId) {
      setError("Upload or select a local recording first.");
      return;
    }
    setRunning(true);
    setError(null);
    setResultClips([]);
    setStageLabel("Analyzing highlights, detecting facecam, and transcribing speech...");
    for (const stop of stopSubsRef.current) stop();
    stopSubsRef.current = [];

    try {
      const workflow = await api.runLocalAutoClipWorkflow({
        sourceId: sourceMediaId,
        creatorWorkspaceId: creatorId || creators[0]?.id,
        presetId,
        intensity,
        titlePrefix: `Auto Clip (${intensity})`,
        targetDurationSeconds: targetDuration,
        outputAspectRatio,
        candidateCount: 5,
        renderCount,
        includeSpeech: true,
        detectFacecam: true,
        generateCaptions: true,
        captionModel,
        captionLanguage: language === "hinglish" ? "hi" : language,
        hinglish: language === "hinglish",
        captionStyle,
        excludeEmbeddedFacecamFromGameplay: excludeCam,
        encoder,
        aiProvider,
        aiModel: "auto",
        allowExternalTransfer: allowTransfer,
      });

      const initialItems = workflow.clips.map((c) => ({
        clipRequest: c.clipRequest,
        job: c.job,
      }));
      setResultClips(initialItems);
      const recommendation = initialItems[0]?.clipRequest.editPlan?.recommendation;
      const planMeta = initialItems[0]?.clipRequest.editPlan;
      setProviderStatus(
        recommendation
          ? `Provider: ${recommendation.providerUsed} • Model: ${recommendation.modelUsed}${
              recommendation.requestedModel ? ` (requested: ${recommendation.requestedModel})` : ""
            } • External transfer: ${recommendation.externalTransferAllowed ? "allowed" : "blocked"} • DNA v${
              planMeta?.policyVersion ?? "1.0.0"
            }${recommendation.fallbackReason ? ` • Fallback: ${recommendation.fallbackReason}` : ""}`
          : "Plan provenance unavailable",
      );
      if (!initialItems.length) {
        setRunning(false);
        setStageLabel("No suitable highlights. Review the source or choose a manual interval.");
        return;
      }
      setStageLabel(`Queued ${initialItems.length} clip(s). Rendering MP4 for review...`);

      // API resolves the plan before the job is queued.
      const terminal = new Map<string, string>();
      for (const item of initialItems) {
        const stop = api.pollJobStatus(item.job.id, (updatedJob) => {
          setResultClips((prev) =>
            prev.map((row) =>
              row.job.id === updatedJob.id
                ? {
                    ...row,
                    job: updatedJob,
                    clipRequest:
                      updatedJob.status === "COMPLETED"
                        ? { ...row.clipRequest, status: "READY_FOR_REVIEW" }
                        : row.clipRequest,
                  }
                : row,
            ),
          );
          if (updatedJob.status === "COMPLETED" || updatedJob.status === "FAILED") {
            terminal.set(updatedJob.id, updatedJob.status);
            if (terminal.size === initialItems.length) {
              setRunning(false);
              setStageLabel([...terminal.values()].every(s=>s==="COMPLETED")
                ? "Finished. Review your clips before export."
                : "Some jobs failed or were cancelled. Check the review queue for details.");
              void onRefresh();
            }
          }
        }, () => {
          terminal.set(item.job.id, "STATUS_UNAVAILABLE");
          setError("Could not refresh one render status. Open the review queue to check the job; do not generate a duplicate.");
          if (terminal.size === initialItems.length) setRunning(false);
        });
        stopSubsRef.current.push(stop);
      }
    } catch (err) {
      setError((err as Error).message);
      setRunning(false);
      setStageLabel(null);
    }
  }

  async function handleCancelJob(jobId: string) {
    try {
      const { job } = await api.cancelJob(jobId);
      setResultClips((prev) => prev.map((r) => (r.job.id === jobId ? { ...r, job } : r)));
      setStageLabel("Cancellation requested. Checking remaining jobs…");
      await onRefresh();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleReview(clipId: string, action: "approve" | "deliver") {
    try {
      if (action === "approve") await api.approveClipRequest(clipId, "Approved after Auto Clip review");
      if (action === "deliver") await api.deliverClipRequest(clipId, "Delivered from Auto Clip");
      await onRefresh();
      const detail = await api.getClipRequestDetail(clipId);
      setResultClips((prev) =>
        prev.map((r) => (r.clipRequest.id === clipId ? { ...r, clipRequest: detail.clipRequest } : r)),
      );
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="stack" style={{ gap: 16, maxWidth: 1120 }}>
      <div className="row-between" style={{ flexWrap: "wrap" }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 24 }}>{projectsOnly ? "Import & Projects" : "Surprise Me"}</h1>
          <p className="muted" style={{ margin: "3px 0 0" }}>
            {projectsOnly ? "Recordings and saved clips in this workspace." : "One-Click Auto Clip Workflow for local recordings."}
          </p>
        </div>
        <span className="badge badge-info">
          <ShieldCheck size={12} /> Stops at READY_FOR_REVIEW • Never Auto-Publishes
        </span>
      </div>

      {error && <div className="banner-error">{error}</div>}
      {providerStatus && (
        <div className="card-elevated" data-testid="autoclip-provider-provenance" style={{ fontSize: 12 }}>
          <strong>Editing AI Provenance:</strong> {providerStatus}
        </div>
      )}
      {stageLabel && (
        <div className="card-elevated row-between">
          <div className="row">
            {running ? <Loader2 size={15} className="spin" /> : <CheckCircle2 size={15} color="#10b981" />}
            <span style={{ fontSize: 12.5 }}>{stageLabel}</span>
          </div>
          {running && resultClips[0] && (
            <button
              type="button"
              className="btn btn-sm btn-danger"
              onClick={() => void handleCancelJob(resultClips[0].job.id)}
            >
              <Square size={11} />
              Cancel Render
            </button>
          )}
        </div>
      )}

      <div className="grid-2">
        <div className="card stack">
          <h2 style={{ margin: 0, fontSize: 15 }}>Local recordings</h2>
          <div
            className="import-drop"
            aria-busy={importing}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              const file = event.dataTransfer.files[0];
              if (file && !importing && !running) void handleUpload(file);
            }}
          >
            {importing ? "Importing recording…" : "Drop a local video here or use Upload"}
          </div>
          <div className="row">
            <select
              aria-label="Auto Clip Source Recording"
              className="select"
              value={sourceMediaId}
              onChange={(e) => setSourceMediaId(e.target.value)}
            >
              <option value="">Select uploaded recording...</option>
              {mediaSources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.displayName} ({s.probe ? `${s.probe.durationSeconds.toFixed(1)}s` : "unprobed"})
                </option>
              ))}
            </select>
            <label className="btn btn-sm" style={{ whiteSpace: "nowrap", cursor: "pointer" }}>
              <Upload size={13} />
              Upload
              <input
                type="file"
                accept=".mp4,.mkv,.mov,.ts,.webm"
                disabled={importing || running}
                style={{ display: "none" }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleUpload(f);
                }}
              />
            </label>
          </div>

          {libraryFiles.length > 0 && (
            <label className="field">
              <span className="field-label">Or Import from Allowed Source Folder</span>
              <select
                className="select"
                value=""
                onChange={(e) => void handleRegisterLibrary(e.target.value)}
              >
                <option value="">Choose local library file...</option>
                {libraryFiles.map((lf) => (
                  <option key={lf.filePath} value={lf.filePath}>
                    {lf.displayName}
                  </option>
                ))}
              </select>
            </label>
          )}

          <details><summary>Import an authorized video link</summary>
          <form onSubmit={handleImportUrl} className="stack-xs" style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 8 }}>
            <span className="field-label">Direct video file URL</span>
            <p className="muted" style={{fontSize:12,margin:0}}>For your own YouTube videos, download the MP4 from YouTube Studio and upload it above. Watch-page links are not supported.</p>
            <div className="row">
              <input
                aria-label="Remote Video URL"
                className="input"
                type="url"
                placeholder="https://example.com/clip.mp4"
                value={importUrl}
                onChange={(e) => setImportUrl(e.target.value)}
                disabled={importing || running}
              />
              <button type="submit" className="btn btn-sm" disabled={importing || running || !importUrl.trim() || !importRights}>
                Import URL
              </button>
            </div>
            <label className="row muted" style={{ fontSize: 11.5, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={importRights}
                onChange={(e) => setImportRights(e.target.checked)}
              />
              I confirm I own or have permission to clip this video
            </label>
          </form>
          </details>

          <details><summary>Workspace and layout settings</summary>
          <div className="grid-2">
            <label className="field">
              <span className="field-label">Creator Workspace</span>
              <select className="select" value={creatorId} onChange={(e) => setCreatorId(e.target.value)}>
                {creators.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.handle})
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">Layout Preset</span>
              <select className="select" value={presetId} onChange={(e) => setPresetId(e.target.value)}>
                <option value="auto">Auto-select from facecam detection</option>
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          </details>
        </div>

        {projectsOnly ? (
          <section className="card stack">
            <h2>Saved clips</h2>
            {clipRequests
              .filter((clip) => clip.creatorWorkspaceId === creatorId)
              .map((clip) => (
                <button key={clip.id} type="button" className="btn" onClick={() => onOpenClipInStudio(clip.id)}>
                  {clip.title}
                </button>
              ))}
            <button type="button" className="btn btn-primary" disabled={!sourceMediaId} onClick={onAnalyze}>
              Analyze selected recording
            </button>
          </section>
        ) : (
          <div className="card stack">
            <h2 style={{ margin: 0, fontSize: 15 }}>Create your clip</h2>
            <label className="field"><span className="field-label">Video shape</span>
              <select className="select" value={outputAspectRatio} onChange={e=>setOutputAspectRatio(e.target.value as "9:16" | "1:1")}>
                <option value="9:16">Vertical (Shorts / Reels)</option><option value="1:1">Square</option>
              </select>
            </label>
            <div className="grid-2">
              <label className="field">
                <span className="field-label">Editing Mode</span>
                <select
                  className="select"
                  value={intensity}
                  onChange={(e) => setIntensity(e.target.value as EditingIntensity)}
                >
                  <option value="restrained">Restrained (Clean cuts, gentle zoom)</option>
                  <option value="balanced">Balanced (Creator pacing &amp; hooks)</option>
                  <option value="energetic">Energetic (Dynamic punch-ins &amp; ramps)</option>
                </select>
              </label>
              <label className="field">
                <span className="field-label">Caption Preset</span>
                <select className="select" value={captionStyle} onChange={(e) => setCaptionStyle(e.target.value)}>
                  {CAPTION_PRESET_LIBRARY.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">Target Clip Duration (sec)</span>
                <input
                  className="input"
                  type="number"
                  min={8}
                  max={90}
                  value={targetDuration}
                  onChange={(e) => setTargetDuration(Number(e.target.value))}
                />
              </label>
              <label className="field">
                <span className="field-label">Caption quality / Number of clips</span>
                <div className="row">
                  <select
                    className="select"
                    value={captionModel}
                    onChange={(e) => setCaptionModel(e.target.value as "tiny" | "base" | "small" | "medium")}
                  >
                    <option value="tiny">Tiny</option>
                    <option value="base">Base</option>
                    <option value="small">Small</option>
                    <option value="medium">Medium (cached)</option>
                  </select>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={3}
                    style={{ width: 62 }}
                    value={renderCount}
                    onChange={(e) => setRenderCount(Math.max(1, Math.min(3, Number(e.target.value))))}
                  />
                </div>
              </label>
            </div>

            <details open={aiProvider === "openai-compatible" ? true : undefined}><summary>Advanced AI options</summary>
            <label className="field">
              <span className="field-label">Editing intelligence</span>
              <select
                className="select"
                value={aiProvider}
                onChange={(e) => setAiProvider(e.target.value as "local-deterministic" | "openai-compatible")}
              >
                <option value="local-deterministic">Local only</option>
                <option value="openai-compatible">FreeLLMAPI (auto)</option>
              </select>
            </label>
            {aiProvider === "openai-compatible" && (
              <label className="row">
                <input
                  type="checkbox"
                  checked={allowTransfer}
                  onChange={(e) => setAllowTransfer(e.target.checked)}
                />
                Allow external metadata transfer through gateway
              </label>
            )}
            </details>
            <label className="field">
              <span className="field-label">Speech language</span>
              <select className="select" value={language} onChange={(event) => setLanguage(event.target.value)}>
                <option value="auto">Detect automatically</option>
                <option value="en">English</option>
                <option value="hi">Hindi</option>
                <option value="hinglish">Hinglish (Roman Hindi + English)</option>
              </select>
            </label>
            <details><summary>Advanced export settings</summary><div className="row-between" style={{ flexWrap: "wrap" }}>
              <label className="row" style={{ cursor: "pointer", fontSize: 12 }}>
                <input type="checkbox" checked={excludeCam} onChange={(e) => setExcludeCam(e.target.checked)} />
                Exclude embedded webcam from gameplay crop
              </label>
              <select
                className="select"
                style={{ width: 160 }}
                value={encoder}
                onChange={(e) => setEncoder(e.target.value as EncoderChoice)}
              >
                <option value="auto">Auto Encoder</option>
                <option value="h264_nvenc">NVENC</option>
                <option value="libx264">x264</option>
              </select>
            </div></details>

            <button
              type="button"
              className="btn btn-primary"
              disabled={running || importing || !sourceMediaId}
              onClick={() => void handleRunAutoClip()}
            >
              <Sparkles size={15} />
              {running ? "Generating Automatic Clips..." : "Generate Automatic Clips"}
            </button>
          </div>
        )}
      </div>

      {!projectsOnly && resultClips.length > 0 && (
        <div className="card stack">
          <h2 style={{ margin: 0, fontSize: 15 }}>Generated Review Queue</h2>
          <div className="stack">
            {resultClips.map(({ clipRequest, job }) => (
              <div key={clipRequest.id} className="card-elevated stack">
                <div className="row-between" style={{ flexWrap: "wrap" }}>
                  <div>
                    <div style={{ fontWeight: 600 }}>{clipRequest.title}</div>
                    <div className="muted mono" style={{ fontSize: 11.5 }}>
                      {clipRequest.startSeconds.toFixed(1)}s–{clipRequest.endSeconds.toFixed(1)}s •{" "}
                      {clipRequest.captionCues.length} caption cues • {job.stage} ({Math.round(job.progressPercent)}%)
                    </div>
                    {clipRequest.editPlan && (
                      <div className="muted mono" style={{ fontSize: 11, marginTop: 3 }}>
                        Plan: {clipRequest.editPlan.recommendation.providerUsed} ({clipRequest.editPlan.recommendation.modelUsed})
                        {clipRequest.editPlan.recommendation.fallbackReason
                          ? ` • fallback: ${clipRequest.editPlan.recommendation.fallbackReason}`
                          : ""}
                        {` • DNA v${clipRequest.editPlan.policyVersion ?? "1.0.0"}`}
                        {` • transfer: ${clipRequest.editPlan.recommendation.externalTransferAllowed ? "yes" : "no"}`}
                      </div>
                    )}
                  </div>
                  <div className="row">
                    <RequestStatusBadge status={clipRequest.status} />
                    <ApprovalStatusBadge status={clipRequest.approvalStatus} />
                  </div>
                </div>
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${job.progressPercent}%` }} />
                </div>
                <div className="row" style={{ flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onOpenClipInStudio(clipRequest.id)}
                  >
                    <Film size={13} />
                    Refine in Video Studio
                  </button>
                  {clipRequest.status === "READY_FOR_REVIEW" && (
                    <button
                      type="button"
                      className="btn btn-sm btn-success"
                      onClick={() => void handleReview(clipRequest.id, "approve")}
                    >
                      <CheckCircle2 size={13} />
                      Approve
                    </button>
                  )}
                  {clipRequest.status === "APPROVED" && (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => void handleReview(clipRequest.id, "deliver")}
                    >
                      <Send size={13} />
                      Deliver
                    </button>
                  )}
                  {job.status === "QUEUED" || job.status === "PROCESSING" ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={() => void handleCancelJob(job.id)}
                    >
                      <Play size={11} /> Cancel
                    </button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
