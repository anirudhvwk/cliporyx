import { useEffect, useState } from "react";
import { CheckCircle2, Download, Film, RefreshCw, Send } from "lucide-react";
import { api, type ExportListItem } from "../api/client";
import { ApprovalStatusBadge, RequestStatusBadge } from "./StatusBadge";

interface ExportsViewProps {
  onOpenClipInStudio: (clipId: string) => void;
  onRefreshParent: () => Promise<void>;
}

export function ExportsView({ onOpenClipInStudio, onRefreshParent }: ExportsViewProps) {
  const [exportsList, setExportsList] = useState<ExportListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadExports() {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listExports();
      setExportsList(res.exports);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadExports();
  }, []);

  async function handleAction(clipId: string, action: "approve" | "deliver") {
    setError(null);
    try {
      if (action === "approve") await api.approveClipRequest(clipId, "Approved from Exports");
      if (action === "deliver") await api.deliverClipRequest(clipId, "Delivered from Exports");
      await Promise.all([loadExports(), onRefreshParent()]);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="row-between">
        <div>
          <h1 style={{ margin: 0, fontSize: 20 }}>Rendered MP4 Exports</h1>
          <p className="muted" style={{ margin: "3px 0 0" }}>
            Preview verified 9:16 and 1:1 renders, approve for release, and download final MP4 files.
          </p>
        </div>
        <button type="button" className="btn" onClick={() => void loadExports()}>
          <RefreshCw size={14} />
          Refresh
        </button>
      </div>

      {error && <div className="banner-error">{error}</div>}

      {loading ? (
        <div className="card muted">Loading exports...</div>
      ) : exportsList.length === 0 ? (
        <div className="card muted">
          No completed MP4 exports yet. Open <strong>Video Studio</strong> and render your first clip.
        </div>
      ) : (
        <div className="grid-3">
          {exportsList.map(({ job, clipRequest }) => (
            <div key={job.id} className="card stack">
              <div className="row-between">
                <div style={{ fontWeight: 700, fontSize: 14 }}>
                  {clipRequest?.title ?? job.clipRequestId}
                </div>
                {clipRequest && <RequestStatusBadge status={clipRequest.status} />}
              </div>

              <video
                src={`/api/v1/exports/${encodeURIComponent(job.id)}/video`}
                controls
                playsInline
                style={{
                  width: "100%",
                  maxHeight: 340,
                  borderRadius: 10,
                  background: "#000",
                  border: "1px solid var(--border-subtle)",
                }}
              />

              <div className="row-between">
                <span className="muted mono" style={{ fontSize: 11.5 }}>
                  {job.verification
                    ? `${job.verification.width}×${job.verification.height} • ${job.verification.durationSeconds.toFixed(2)}s • ${job.verification.codecName}`
                    : "Verified MP4"}
                </span>
                {clipRequest && <ApprovalStatusBadge status={clipRequest.approvalStatus} />}
              </div>

              <div className="row" style={{ flexWrap: "wrap", marginTop: "auto" }}>
                <a
                  className="btn btn-sm btn-primary"
                  href={`/api/v1/exports/${encodeURIComponent(job.id)}/download`}
                  download
                >
                  <Download size={13} />
                  Download MP4
                </a>
                {clipRequest && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onOpenClipInStudio(clipRequest.id)}
                  >
                    <Film size={13} />
                    Studio
                  </button>
                )}
                {clipRequest?.status === "READY_FOR_REVIEW" && (
                  <button
                    type="button"
                    className="btn btn-sm btn-success"
                    onClick={() => void handleAction(clipRequest.id, "approve")}
                  >
                    <CheckCircle2 size={13} />
                    Approve
                  </button>
                )}
                {clipRequest?.status === "APPROVED" && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => void handleAction(clipRequest.id, "deliver")}
                  >
                    <Send size={13} />
                    Deliver
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
