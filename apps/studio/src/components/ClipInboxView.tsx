import { useState } from "react";
import { CheckCircle2, Film, Plus, Search, Upload } from "lucide-react";
import type { ClipRequestStatus } from "@open-stream-clipper/contracts";
import type {
  ClipRequestRecord,
  CreatorWorkspace,
  MediaSourceRecord,
} from "@open-stream-clipper/contracts/domain";
import { api, type PresetRecord } from "../api/client";
import { ApprovalStatusBadge, RequestStatusBadge } from "./StatusBadge";

interface ClipInboxViewProps {
  creators: CreatorWorkspace[];
  presets: PresetRecord[];
  mediaSources: MediaSourceRecord[];
  clipRequests: ClipRequestRecord[];
  onRefresh: () => Promise<void>;
  onOpenClipInStudio: (clipId: string) => void;
}

const STATUS_OPTIONS: Array<{ value: "" | ClipRequestStatus; label: string }> = [
  { value: "", label: "All Statuses" },
  { value: "NEW_REQUEST", label: "New Request" },
  { value: "QUEUED", label: "Queued" },
  { value: "PROCESSING", label: "Processing" },
  { value: "READY_FOR_REVIEW", label: "Ready for Review" },
  { value: "APPROVED", label: "Approved" },
  { value: "DELIVERED", label: "Delivered" },
];

export function ClipInboxView({
  creators,
  presets,
  mediaSources,
  clipRequests,
  onRefresh,
  onOpenClipInStudio,
}: ClipInboxViewProps) {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"" | ClipRequestStatus>("");
  const [creatorFilter, setCreatorFilter] = useState("");
  const [showCreate, setShowCreate] = useState(false);

  const [title, setTitle] = useState("");
  const [creatorId, setCreatorId] = useState(creators[0]?.id ?? "");
  const [presetId, setPresetId] = useState(presets[0]?.id ?? "classic-streamer-9x16");
  const [sourceMediaId, setSourceMediaId] = useState(mediaSources[0]?.id ?? "");
  const [startSeconds, setStartSeconds] = useState("0");
  const [endSeconds, setEndSeconds] = useState("5");
  const [requesterName, setRequesterName] = useState("Studio Operator");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const creatorMap = new Map(creators.map((c) => [c.id, c]));
  const presetMap = new Map(presets.map((p) => [p.id, p]));

  const filtered = clipRequests.filter((req) => {
    if (statusFilter && req.status !== statusFilter) return false;
    if (creatorFilter && req.creatorWorkspaceId !== creatorFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const hay = `${req.title} ${req.sourceLabel} ${req.requesterName ?? ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  async function handleQuickUpload(file: File) {
    setBusy(true);
    setError(null);
    try {
      const { mediaSource } = await api.uploadMedia(file);
      await onRefresh();
      setSourceMediaId(mediaSource.id);
      if (mediaSource.probe?.durationSeconds) {
        setStartSeconds("0");
        setEndSeconds(String(Math.min(15, Number(mediaSource.probe.durationSeconds.toFixed(1)))));
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    const targetCreatorId = creatorId || creators[0]?.id;
    if (!targetCreatorId) {
      setError("Create a creator workspace first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { clipRequest } = await api.createClipRequest({
        title: title.trim() || "Untitled Stream Clip",
        sourcePlatform: "studio",
        sourceMediaId: sourceMediaId || null,
        startSeconds: Number(startSeconds),
        endSeconds: Number(endSeconds),
        requesterName: requesterName.trim() || null,
        creatorWorkspaceId: targetCreatorId,
        presetId: presetId || "classic-streamer-9x16",
      });
      await onRefresh();
      setTitle("");
      setShowCreate(false);
      onOpenClipInStudio(clipRequest.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleLifecycleAction(
    id: string,
    action: "approve" | "deliver" | "render",
  ) {
    setError(null);
    try {
      if (action === "approve") await api.approveClipRequest(id, "Approved from Clip Inbox");
      if (action === "deliver") await api.deliverClipRequest(id, "Delivered from Clip Inbox");
      if (action === "render") await api.renderClipRequest(id, {});
      await onRefresh();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="row-between" style={{ flexWrap: "wrap" }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 20 }}>Unified Clip Request Inbox</h1>
          <p className="muted" style={{ margin: "3px 0 0" }}>
            Track every clip request from intake through rendering, review, approval, and delivery.
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => setShowCreate((v) => !v)}>
          <Plus size={15} />
          New Clip Request
        </button>
      </div>

      {error && <div className="banner-error">{error}</div>}

      {showCreate && (
        <form onSubmit={handleCreate} className="card stack">
          <h2 style={{ margin: 0, fontSize: 15 }}>Create Clip Request</h2>
          <div className="grid-2">
            <label className="field">
              <span className="field-label">Clip Title</span>
              <input
                className="input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Endgame Clutch 1v3"
                required
              />
            </label>
            <label className="field">
              <span className="field-label">Creator Workspace</span>
              <select
                className="select"
                value={creatorId || creators[0]?.id || ""}
                onChange={(e) => {
                  const cid = e.target.value;
                  setCreatorId(cid);
                  const c = creators.find((x) => x.id === cid);
                  if (c?.defaultPresetId) setPresetId(c.defaultPresetId);
                }}
              >
                {creators.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.handle})
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">Editing Preset</span>
              <select
                className="select"
                value={presetId}
                onChange={(e) => setPresetId(e.target.value)}
              >
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">Requester</span>
              <input
                className="input"
                value={requesterName}
                onChange={(e) => setRequesterName(e.target.value)}
              />
            </label>
          </div>

          <div className="grid-2">
            <div className="field">
              <span className="field-label">Local Source Video</span>
              <div className="row">
                <select
                  className="select"
                  value={sourceMediaId}
                  onChange={(e) => setSourceMediaId(e.target.value)}
                >
                  <option value="">Attach later in Studio</option>
                  {mediaSources.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.displayName} ({s.probe ? `${s.probe.durationSeconds.toFixed(1)}s` : "unprobed"})
                    </option>
                  ))}
                </select>
                <label className="btn" style={{ whiteSpace: "nowrap" }}>
                  <Upload size={14} />
                  Upload
                  <input
                    type="file"
                    accept=".mp4,.mkv,.mov,.ts,.webm"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleQuickUpload(f);
                    }}
                  />
                </label>
              </div>
            </div>
            <div className="row">
              <label className="field" style={{ flex: 1 }}>
                <span className="field-label">Start (sec)</span>
                <input
                  className="input"
                  type="number"
                  min={0}
                  step="0.1"
                  value={startSeconds}
                  onChange={(e) => setStartSeconds(e.target.value)}
                />
              </label>
              <label className="field" style={{ flex: 1 }}>
                <span className="field-label">End (sec)</span>
                <input
                  className="input"
                  type="number"
                  min={0.1}
                  step="0.1"
                  value={endSeconds}
                  onChange={(e) => setEndSeconds(e.target.value)}
                />
              </label>
            </div>
          </div>

          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="btn" onClick={() => setShowCreate(false)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Create & Open in Studio
            </button>
          </div>
        </form>
      )}

      <div className="card row" style={{ flexWrap: "wrap" }}>
        <div className="row" style={{ flex: 1, minWidth: 220 }}>
          <Search size={15} color="#98a4be" />
          <input
            className="input"
            placeholder="Search clip title, source, requester..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <select
          className="select"
          style={{ width: 190 }}
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as "" | ClipRequestStatus)}
        >
          {STATUS_OPTIONS.map((opt) => (
            <option key={opt.label} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <select
          className="select"
          style={{ width: 200 }}
          value={creatorFilter}
          onChange={(e) => setCreatorFilter(e.target.value)}
        >
          <option value="">All Creators</option>
          {creators.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>

      <div className="card table-wrap" style={{ padding: 0 }}>
        <table className="osc-table">
          <thead>
            <tr>
              <th>Title / Source</th>
              <th>Creator</th>
              <th>Preset</th>
              <th>Trim</th>
              <th>Lifecycle Status</th>
              <th>Approval</th>
              <th style={{ textAlign: "right" }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={7} className="muted" style={{ textAlign: "center", padding: 28 }}>
                  No clip requests match the active filters.
                </td>
              </tr>
            ) : (
              filtered.map((req) => {
                const creator = creatorMap.get(req.creatorWorkspaceId);
                const preset = presetMap.get(req.presetId);
                return (
                  <tr key={req.id}>
                    <td>
                      {req.latestJobId && req.outputArtifactName && <video controls preload="none" width={132} aria-label={`Preview ${req.title}`} src={`/api/v1/exports/${encodeURIComponent(req.latestJobId)}/video`} />}
                      <div style={{ fontWeight: 600 }}>{req.title}</div>
                      <div className="muted" style={{ fontSize: 11.5 }}>
                        {req.sourceLabel} • {req.sourcePlatform}
                      </div>
                    </td>
                    <td>{creator ? `${creator.name} (${creator.handle})` : req.creatorWorkspaceId}</td>
                    <td>{preset?.name ?? req.presetId}</td>
                    <td className="mono" style={{ fontSize: 12 }}>
                      {req.startSeconds.toFixed(1)}s–{req.endSeconds.toFixed(1)}s ({req.durationSeconds.toFixed(1)}s)
                    </td>
                    <td>
                      <RequestStatusBadge status={req.status} />
                      {req.reviewNote?.startsWith("NEEDS_REVIEW") && (
                        <div className="muted" style={{fontSize: 11, maxWidth: 200}}>{req.reviewNote}</div>
                      )}
                    </td>
                    <td>
                      <ApprovalStatusBadge status={req.approvalStatus} />
                    </td>
                    <td style={{ textAlign: "right" }}>
                      <div className="row" style={{ justifyContent: "flex-end" }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => onOpenClipInStudio(req.id)}
                        >
                          <Film size={13} />
                          Edit / Preview
                        </button>
                        {req.status === "READY_FOR_REVIEW" && (
                          <button
                            type="button"
                            className="btn btn-sm btn-success"
                            disabled={req.captionCues?.some(cue => cue.needsReview)}
                            title={req.captionCues?.some(cue => cue.needsReview) ? "Review flagged captions and re-render" : undefined}
                            onClick={() => void handleLifecycleAction(req.id, "approve")}
                          >
                            <CheckCircle2 size={13} />
                            Approve
                          </button>
                        )}
                        {req.status === "APPROVED" && (
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            onClick={() => void handleLifecycleAction(req.id, "deliver")}
                          >
                            Deliver
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
