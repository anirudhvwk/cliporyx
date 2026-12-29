import { useEffect, useState } from "react";
import { Plus, Save, Upload, Users } from "lucide-react";
import type { HexColor } from "@open-stream-clipper/contracts";
import type {
  ClipRequestRecord,
  CreatorPlatform,
  CreatorWorkspace,
} from "@open-stream-clipper/contracts/domain";
import { api, type PresetRecord } from "../api/client";
import { ApprovalStatusBadge, RequestStatusBadge } from "./StatusBadge";

interface CreatorsViewProps {
  creators: CreatorWorkspace[];
  presets: PresetRecord[];
  selectedCreatorId: string | null;
  onSelectCreator: (id: string) => void;
  onRefresh: () => Promise<void>;
  onOpenClipInStudio: (clipId: string) => void;
}

export function CreatorsView({
  creators,
  presets,
  selectedCreatorId,
  onSelectCreator,
  onRefresh,
  onOpenClipInStudio,
}: CreatorsViewProps) {
  const activeCreator = creators.find((c) => c.id === selectedCreatorId) ?? creators[0] ?? null;

  const [showNew, setShowNew] = useState(false);
  const [newName, setNewName] = useState("");
  const [newHandle, setNewHandle] = useState("");
  const [newPlatform, setNewPlatform] = useState<CreatorPlatform>("twitch");
  const [newBio, setNewBio] = useState("");

  const [editName, setEditName] = useState("");
  const [editHandle, setEditHandle] = useState("");
  const [editPlatform, setEditPlatform] = useState<CreatorPlatform>("twitch");
  const [editBio, setEditBio] = useState("");
  const [editPresetId, setEditPresetId] = useState("");
  const [editCreditText, setEditCreditText] = useState("");
  const [editCreditSubtext, setEditCreditSubtext] = useState("");
  const [editAccentColor, setEditAccentColor] = useState("#8B5CF6");
  const [editBorderColor, setEditBorderColor] = useState("#FFFFFF");
  const [editBorderWidth, setEditBorderWidth] = useState(5);

  const [history, setHistory] = useState<ClipRequestRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!activeCreator) return;
    setEditName(activeCreator.name);
    setEditHandle(activeCreator.handle);
    setEditPlatform(activeCreator.platform);
    setEditBio(activeCreator.bio);
    setEditPresetId(activeCreator.defaultPresetId ?? "classic-streamer-9x16");
    setEditCreditText(activeCreator.branding.creditText);
    setEditCreditSubtext(activeCreator.branding.creditSubtext ?? "");
    setEditAccentColor(activeCreator.branding.accentColor);
    setEditBorderColor(activeCreator.branding.facecamBorderColor);
    setEditBorderWidth(activeCreator.branding.facecamBorderWidthPx);

    void api.getCreator(activeCreator.id).then((res) => {
      setHistory(res.clipRequests);
    });
  }, [activeCreator?.id, activeCreator?.updatedAt]);

  async function handleCreateCreator(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { creator } = await api.createCreator({
        name: newName.trim(),
        handle: newHandle.trim(),
        platform: newPlatform,
        bio: newBio.trim(),
        defaultPresetId: "classic-streamer-9x16",
      });
      await onRefresh();
      onSelectCreator(creator.id);
      setNewName("");
      setNewHandle("");
      setNewBio("");
      setShowNew(false);
      setStatusMsg(`Created workspace for ${creator.name}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveCreator(e: React.FormEvent) {
    e.preventDefault();
    if (!activeCreator) return;
    setBusy(true);
    setError(null);
    setStatusMsg(null);
    try {
      await api.updateCreator(activeCreator.id, {
        name: editName.trim(),
        handle: editHandle.trim(),
        platform: editPlatform,
        bio: editBio.trim(),
        defaultPresetId: editPresetId || null,
        branding: {
          ...activeCreator.branding,
          creditText: editCreditText.trim(),
          creditSubtext: editCreditSubtext.trim() || null,
          accentColor: editAccentColor as HexColor,
          facecamBorderColor: editBorderColor as HexColor,
          facecamBorderWidthPx: editBorderWidth,
        },
      });
      await onRefresh();
      setStatusMsg("Creator profile & branding saved.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleLogoUpload(file: File) {
    if (!activeCreator) return;
    setBusy(true);
    setError(null);
    try {
      await api.uploadCreatorLogo(activeCreator.id, file);
      await onRefresh();
      setStatusMsg("Creator logo uploaded.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="row-between">
        <div>
          <h1 style={{ margin: 0, fontSize: 20 }}>Creator Workspaces</h1>
          <p className="muted" style={{ margin: "3px 0 0" }}>
            Isolate creator branding, uploaded logos, default presets, and separate clip histories.
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => setShowNew((v) => !v)}>
          <Plus size={15} />
          New Creator Profile
        </button>
      </div>

      {error && <div className="banner-error">{error}</div>}
      {statusMsg && <div className="banner-success">{statusMsg}</div>}

      {showNew && (
        <form onSubmit={handleCreateCreator} className="card stack">
          <h2 style={{ margin: 0, fontSize: 15 }}>New Creator Workspace</h2>
          <div className="grid-2">
            <label className="field">
              <span className="field-label">Creator Display Name</span>
              <input
                className="input"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g., NovaGaming"
                required
              />
            </label>
            <label className="field">
              <span className="field-label">Channel Handle</span>
              <input
                className="input"
                value={newHandle}
                onChange={(e) => setNewHandle(e.target.value)}
                placeholder="@novagaming"
                required
              />
            </label>
            <label className="field">
              <span className="field-label">Primary Platform</span>
              <select
                className="select"
                value={newPlatform}
                onChange={(e) => setNewPlatform(e.target.value as CreatorPlatform)}
              >
                <option value="twitch">Twitch</option>
                <option value="youtube">YouTube</option>
                <option value="kick">Kick</option>
                <option value="multi">Multi-Platform</option>
              </select>
            </label>
            <label className="field">
              <span className="field-label">Workspace Bio / Notes</span>
              <input
                className="input"
                value={newBio}
                onChange={(e) => setNewBio(e.target.value)}
                placeholder="FPS & variety streams"
              />
            </label>
          </div>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="btn" onClick={() => setShowNew(false)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Create Workspace
            </button>
          </div>
        </form>
      )}

      <div className="grid-2" style={{ gridTemplateColumns: "300px 1fr" }}>
        <div className="card stack">
          <div className="row">
            <Users size={15} color="#98a4be" />
            <h2 style={{ margin: 0, fontSize: 14 }}>Workspaces ({creators.length})</h2>
          </div>
          <div className="stack" style={{ gap: 8 }}>
            {creators.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => onSelectCreator(c.id)}
                className="card-elevated row-between"
                style={{
                  cursor: "pointer",
                  borderColor: c.id === activeCreator?.id ? "var(--accent)" : undefined,
                  textAlign: "left",
                }}
              >
                <div className="row">
                  {c.logoUrl ? (
                    <img
                      src={c.logoUrl}
                      alt={c.name}
                      style={{ width: 34, height: 34, borderRadius: 8, objectFit: "cover" }}
                    />
                  ) : (
                    <div
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: 8,
                        background: c.branding.accentColor,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontWeight: 700,
                      }}
                    >
                      {c.name.slice(0, 2).toUpperCase()}
                    </div>
                  )}
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13.5 }}>{c.name}</div>
                    <div className="muted" style={{ fontSize: 11.5 }}>
                      {c.handle} • {c.platform}
                    </div>
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>

        {activeCreator ? (
          <div className="stack" style={{ gap: 16 }}>
            <form onSubmit={handleSaveCreator} className="card stack">
              <div className="row-between">
                <h2 style={{ margin: 0, fontSize: 16 }}>
                  {activeCreator.name} — Profile & Branding
                </h2>
                <label className="btn btn-sm">
                  <Upload size={13} />
                  Upload Creator Logo
                  <input
                    type="file"
                    accept=".png,.jpg,.jpeg,.webp"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleLogoUpload(f);
                    }}
                  />
                </label>
              </div>

              <div className="grid-2">
                <label className="field">
                  <span className="field-label">Display Name</span>
                  <input
                    className="input"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    required
                  />
                </label>
                <label className="field">
                  <span className="field-label">Handle</span>
                  <input
                    className="input"
                    value={editHandle}
                    onChange={(e) => setEditHandle(e.target.value)}
                    required
                  />
                </label>
                <label className="field">
                  <span className="field-label">Platform</span>
                  <select
                    className="select"
                    value={editPlatform}
                    onChange={(e) => setEditPlatform(e.target.value as CreatorPlatform)}
                  >
                    <option value="twitch">Twitch</option>
                    <option value="youtube">YouTube</option>
                    <option value="kick">Kick</option>
                    <option value="multi">Multi-Platform</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Default Editing Preset</span>
                  <select
                    className="select"
                    value={editPresetId}
                    onChange={(e) => setEditPresetId(e.target.value)}
                  >
                    {presets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Creator Credit Line</span>
                  <input
                    className="input"
                    value={editCreditText}
                    onChange={(e) => setEditCreditText(e.target.value)}
                  />
                </label>
                <label className="field">
                  <span className="field-label">Credit Subtext</span>
                  <input
                    className="input"
                    value={editCreditSubtext}
                    onChange={(e) => setEditCreditSubtext(e.target.value)}
                  />
                </label>
                <div className="row">
                  <label className="field" style={{ flex: 1 }}>
                    <span className="field-label">Brand Accent Color</span>
                    <input
                      className="input"
                      type="color"
                      style={{ height: 36, padding: 2 }}
                      value={editAccentColor}
                      onChange={(e) => setEditAccentColor(e.target.value)}
                    />
                  </label>
                  <label className="field" style={{ flex: 1 }}>
                    <span className="field-label">Facecam Border</span>
                    <input
                      className="input"
                      type="color"
                      style={{ height: 36, padding: 2 }}
                      value={editBorderColor}
                      onChange={(e) => setEditBorderColor(e.target.value)}
                    />
                  </label>
                  <label className="field" style={{ flex: 1 }}>
                    <span className="field-label">Border (px)</span>
                    <input
                      className="input"
                      type="number"
                      min={0}
                      max={32}
                      value={editBorderWidth}
                      onChange={(e) => setEditBorderWidth(Number(e.target.value))}
                    />
                  </label>
                </div>
                <label className="field">
                  <span className="field-label">Workspace Notes</span>
                  <input
                    className="input"
                    value={editBio}
                    onChange={(e) => setEditBio(e.target.value)}
                  />
                </label>
              </div>

              <div className="row-between">
                <div className="row muted">
                  {activeCreator.logoUrl ? (
                    <>
                      <img
                        src={activeCreator.logoUrl}
                        alt="Uploaded logo"
                        style={{ width: 28, height: 28, borderRadius: 6, objectFit: "contain" }}
                      />
                      <span>Logo stored in isolated app-data directory</span>
                    </>
                  ) : (
                    <span>No logo uploaded yet</span>
                  )}
                </div>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  <Save size={14} />
                  Save Creator Settings
                </button>
              </div>
            </form>

            <div className="card stack">
              <h3 style={{ margin: 0, fontSize: 15 }}>
                Clip History for {activeCreator.name} ({history.length})
              </h3>
              {history.length === 0 ? (
                <div className="muted">No clips created for this creator workspace yet.</div>
              ) : (
                <div className="stack" style={{ gap: 8 }}>
                  {history.map((item) => (
                    <div key={item.id} className="card-elevated row-between">
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 13 }}>{item.title}</div>
                        <div className="muted" style={{ fontSize: 12 }}>
                          {item.sourceLabel} • {item.startSeconds.toFixed(1)}s–{item.endSeconds.toFixed(1)}s
                        </div>
                      </div>
                      <div className="row">
                        <RequestStatusBadge status={item.status} />
                        <ApprovalStatusBadge status={item.approvalStatus} />
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => onOpenClipInStudio(item.id)}
                        >
                          Open
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="card muted">Select or create a creator workspace.</div>
        )}
      </div>
    </div>
  );
}
