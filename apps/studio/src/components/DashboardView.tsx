import { useEffect, useState } from "react";
import {
  Activity,
  Download,
  Film,
  Inbox,
  Palette,
  Plus,
  Sparkles,
  Upload,
  Wand2,
} from "lucide-react";
import type { ClipRequestRecord, CreatorWorkspace, MediaSourceRecord } from "@open-stream-clipper/contracts/domain";
import { api, type EngineCapabilities, type ExportListItem, type PresetRecord } from "../api/client";
import { ApprovalStatusBadge, RequestStatusBadge } from "./StatusBadge";

interface DashboardViewProps {
  creators: CreatorWorkspace[];
  presets: PresetRecord[];
  mediaSources: MediaSourceRecord[];
  clipRequests: ClipRequestRecord[];
  capabilities: EngineCapabilities | null;
  onNavigate: (tab: "autoclip" | "inbox" | "creators" | "presets" | "studio" | "exports" | "settings") => void;
  onOpenClipInStudio: (clipId: string) => void;
  onNewProject: () => void;
  onUsePresetInStudio: (presetId: string) => void;
  onRefresh: () => Promise<void>;
}

export function DashboardView({
  creators,
  presets,
  mediaSources,
  clipRequests,
  capabilities,
  onNavigate,
  onOpenClipInStudio,
  onNewProject,
  onUsePresetInStudio,
  onRefresh,
}: DashboardViewProps) {
  const [recentExports, setRecentExports] = useState<ExportListItem[]>([]);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadMsg, setUploadMsg] = useState<string | null>(null);
  const [uploadErr, setUploadErr] = useState<string | null>(null);

  useEffect(() => {
    void api.listExports().then((res) => setRecentExports(res.exports.slice(0, 4))).catch(() => {});
  }, [clipRequests.length]);

  const countByStatus = (status: ClipRequestRecord["status"]) =>
    clipRequests.filter((r) => r.status === status).length;
  const activeJobs = clipRequests.filter((r) => r.status === "QUEUED" || r.status === "PROCESSING");

  async function handleImportRecording(file: File) {
    setUploadBusy(true);
    setUploadErr(null);
    setUploadMsg(null);
    try {
      const { mediaSource } = await api.uploadMedia(file);
      await onRefresh();
      setUploadMsg(`Imported '${mediaSource.displayName}' into local media library.`);
    } catch (err) {
      setUploadErr((err as Error).message);
    } finally {
      setUploadBusy(false);
    }
  }

  return (
    <div className="stack" style={{ gap: 16 }}>
      {/* Creator Command Header */}
      <div className="row-between" style={{ flexWrap: "wrap", gap: 12 }}>
        <div>
          <div className="muted" style={{ fontSize: 11.5, textTransform: "uppercase", letterSpacing: "0.06em" }}>
            Cliporyx
          </div>
          <h1 style={{ margin: "2px 0 0", fontSize: 21, fontWeight: 700 }}>Find the moment. Own the edit.</h1>
        </div>
        <div className="row" style={{ flexWrap: "wrap" }}>
          <button type="button" className="btn" onClick={onNewProject}>
            <Plus size={14} />
            Create Project
          </button>
          <label className="btn" style={{ cursor: "pointer" }}>
            <Upload size={14} />
            {uploadBusy ? "Importing..." : "Import Recording"}
            <input
              type="file"
              accept=".mp4,.mkv,.mov,.ts,.webm"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImportRecording(f);
              }}
            />
          </label>
          {/* Editing modes below provide the main editing actions. */}
        </div>
      </div>

      {uploadErr && <div className="banner-error">{uploadErr}</div>}
      {uploadMsg && <div className="banner-success">{uploadMsg}</div>}

      
      <div className="editing-modes">
        <div className="card stack" style={{ borderColor: "rgba(139, 92, 246, 0.32)" }}>
          <div className="row-between">
            <div className="row">
              <Sparkles size={16} color="#a78bfa" />
              <h2 style={{ margin: 0, fontSize: 15 }}>Surprise Me</h2>
            </div>
            <span className="badge badge-accent">Local-First</span>
          </div>
          <p className="muted" style={{ margin: 0 }}>
            Import a recording and let Cliporyx find and edit the best moments.
          </p>
          <div className="row">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onNavigate("autoclip")}>
              <Wand2 size={13} />
              Find highlights
            </button>
            <span className="muted" style={{ fontSize: 11.5 }}>
              {mediaSources.length} source recording(s) ready
            </span>
          </div>
        </div>

        <div className="card stack">
          <div className="row">
            <Inbox size={16} />
            <h2 style={{ margin: 0, fontSize: 15 }}>AI Assisted</h2>
          </div>
          <p className="muted" style={{ margin: 0 }}>
            Review suggested clips and refine the cut, captions and layout in Studio.
          </p>
          <button type="button" className="btn btn-sm" onClick={() => onNavigate("inbox")}>
            Review clips
          </button>
        </div>

        <div className="card stack">
          <div className="row-between">
            <div className="row">
              <Film size={16} color="#38bdf8" />
              <h2 style={{ margin: 0, fontSize: 15 }}>Manual Studio</h2>
            </div>
            <span className="badge badge-info">1080×1920 NLE</span>
          </div>
          <p className="muted" style={{ margin: 0 }}>
            Edit your video, move the camera, adjust captions and export.
          </p>
          <div className="row">
            <button type="button" className="btn btn-sm" onClick={onNewProject}>
              <Film size={13} />
              Start editing
            </button>
            <span className="muted" style={{ fontSize: 11.5 }}>
              {creators.length} workspace(s) • {presets.length} presets
            </span>
          </div>
        </div>
      </div>

      {/* Technical status remains available. */}
      <details><summary>Workspace status</summary>
      <div className="grid-stats">
        <div className="card-elevated">
          <div className="muted">Active &amp; Queued Jobs</div>
          <div style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>{activeJobs.length}</div>
          <div className="muted" style={{ fontSize: 11 }}>
            {countByStatus("NEW_REQUEST")} draft project(s)
          </div>
        </div>
        <div className="card-elevated">
          <div className="muted">Ready for Review</div>
          <div style={{ fontSize: 22, fontWeight: 700, marginTop: 4, color: "#c4b5fd" }}>
            {countByStatus("READY_FOR_REVIEW")}
          </div>
          <div className="muted" style={{ fontSize: 11 }}>Awaiting manual approval</div>
        </div>
        <div className="card-elevated">
          <div className="muted">Approved &amp; Delivered</div>
          <div style={{ fontSize: 22, fontWeight: 700, marginTop: 4, color: "#6ee7b7" }}>
            {countByStatus("APPROVED") + countByStatus("DELIVERED")}
          </div>
          <div className="muted" style={{ fontSize: 11 }}>{recentExports.length} recent verified MP4(s)</div>
        </div>
        <div className="card-elevated">
          <div className="row-between">
            <span className="muted">Engine Availability</span>
            <Activity size={13} color={capabilities ? "#10b981" : "#f59e0b"} />
          </div>
          <div className="mono" style={{ fontSize: 14, fontWeight: 700, marginTop: 4 }}>
            {capabilities ? capabilities.preferredEncoder : "Engine unavailable"}
          </div>
          <div className="muted" style={{ fontSize: 11 }}>
            {capabilities
              ? `NVENC: ${capabilities.hasH264Nvenc ? "Ready" : "No"} • x264: ${capabilities.hasLibx264 ? "Ready" : "No"}`
              : "Connecting to Python engine"}
          </div>
        </div>
      </div></details>

      {/* Recent Projects, Active Jobs, Recent Exports, Quick Presets */}
      <div className="grid-2">
        <div className="card stack">
          <div className="row-between">
            <h2 style={{ margin: 0, fontSize: 14.5 }}>Recent Projects &amp; Jobs</h2>
            <button type="button" className="btn btn-sm" onClick={() => onNavigate("inbox")}>
              <Inbox size={13} />
              View All
            </button>
          </div>
          {clipRequests.length === 0 ? (
            <div className="card-elevated muted">
              No projects yet. Import a recording, launch Auto Clip, or open Video Studio.
            </div>
          ) : (
            <div className="stack-xs">
              {clipRequests.slice(0, 6).map((req) => (
                <div key={req.id} className="card-elevated row-between" style={{ padding: "8px 10px" }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {req.title}
                    </div>
                    <div className="muted" style={{ fontSize: 11 }}>
                      {req.sourceLabel} • {req.startSeconds.toFixed(1)}s–{req.endSeconds.toFixed(1)}s
                    </div>
                  </div>
                  <div className="row" style={{ flexShrink: 0 }}>
                    <RequestStatusBadge status={req.status} />
                    <ApprovalStatusBadge status={req.approvalStatus} />
                    <button type="button" className="btn btn-sm" onClick={() => onOpenClipInStudio(req.id)}>
                      Edit
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="stack" style={{ gap: 14 }}>
          <div className="card stack">
            <div className="row-between">
              <h2 style={{ margin: 0, fontSize: 14.5 }}>Recent Exports</h2>
              <button type="button" className="btn btn-sm" onClick={() => onNavigate("exports")}>
                <Download size={13} />
                All Exports
              </button>
            </div>
            {recentExports.length === 0 ? (
              <div className="card-elevated muted">No completed MP4 exports yet.</div>
            ) : (
              <div className="stack-xs">
                {recentExports.map(({ job, clipRequest }) => (
                  <div key={job.id} className="card-elevated row-between" style={{ padding: "8px 10px" }}>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 12.5 }}>
                        {clipRequest?.title ?? job.clipRequestId}
                      </div>
                      <div className="muted mono" style={{ fontSize: 11 }}>
                        {job.verification
                          ? `${job.verification.width}×${job.verification.height} • ${job.verification.durationSeconds.toFixed(1)}s • ${job.encoderUsed ?? job.verification.codecName}`
                          : "Verified MP4"}
                      </div>
                    </div>
                    <a
                      className="btn btn-sm"
                      href={`/api/v1/exports/${encodeURIComponent(job.id)}/download`}
                      download
                    >
                      <Download size={12} />
                      MP4
                    </a>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card stack">
            <div className="row-between">
              <h2 style={{ margin: 0, fontSize: 14.5 }}>Saved Layout Presets</h2>
              <button type="button" className="btn btn-sm" onClick={() => onNavigate("presets")}>
                <Palette size={13} />
                Library
              </button>
            </div>
            <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
              {presets.slice(0, 6).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onUsePresetInStudio(p.id)}
                >
                  {p.name}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
