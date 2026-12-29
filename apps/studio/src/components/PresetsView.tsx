import { useMemo, useState } from "react";
import { Copy, Download, Eye, Film, Plus, Search, Trash2, Upload } from "lucide-react";
import { DEFAULT_CLASSIC_STREAMER_PRESET, type CreatorPreset } from "@open-stream-clipper/contracts";
import type { CreatorWorkspace } from "@open-stream-clipper/contracts/domain";
import { api, type PresetRecord } from "../api/client";
import { CAPTION_PRESET_LIBRARY, type CaptionPresetItem } from "../utils/captionPresets";

interface PresetsViewProps {
  presets: PresetRecord[];
  creators: CreatorWorkspace[];
  onRefresh: () => Promise<void>;
  onUsePresetInStudio: (presetId: string) => void;
}

export function PresetsView({
  presets,
  creators,
  onRefresh,
  onUsePresetInStudio,
}: PresetsViewProps) {
  const [libraryTab, setLibraryTab] = useState<"all" | "layout" | "captions" | "custom">("all");
  const [search, setSearch] = useState("");
  const [previewItem, setPreviewItem] = useState<PresetRecord | null>(null);
  const [previewCaption, setPreviewCaption] = useState<CaptionPresetItem | null>(null);

  const [name, setName] = useState("");
  const [creatorId, setCreatorId] = useState("");
  const [fitMode, setFitMode] = useState<"fill-crop" | "blurred-gameplay" | "solid-color">("fill-crop");
  const [borderColor, setBorderColor] = useState("#FFFFFF");
  const [borderWidth, setBorderWidth] = useState(5);
  const [showNew, setShowNew] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const q = search.trim().toLowerCase();

  const filteredLayouts = useMemo(() => {
    return presets.filter((p) => {
      if (libraryTab === "captions") return false;
      if (libraryTab === "custom" && p.isSystem) return false;
      if (libraryTab === "layout" && !p.isSystem) return false;
      if (!q) return true;
      return `${p.name} ${p.templateId} ${p.spec.gameplay.fitMode}`.toLowerCase().includes(q);
    });
  }, [presets, libraryTab, q]);

  const filteredCaptions = useMemo(() => {
    if (libraryTab === "layout" || libraryTab === "custom") return [];
    if (!q) return CAPTION_PRESET_LIBRARY;
    return CAPTION_PRESET_LIBRARY.filter((c) => `${c.label} ${c.id}`.toLowerCase().includes(q));
  }, [libraryTab, q]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await api.createPreset({
        name: name.trim(),
        creatorWorkspaceId: creatorId || null,
        spec: {
          ...DEFAULT_CLASSIC_STREAMER_PRESET,
          gameplay: { ...DEFAULT_CLASSIC_STREAMER_PRESET.gameplay, fitMode },
          facecam: {
            ...DEFAULT_CLASSIC_STREAMER_PRESET.facecam,
            borderColor: borderColor as `#${string}`,
            borderWidthPx: borderWidth,
          },
        },
      });
      await onRefresh();
      setName("");
      setShowNew(false);
      setMsg("Reusable creator preset saved.");
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleDuplicate(preset: PresetRecord) {
    setError(null);
    setMsg(null);
    try {
      await api.createPreset({
        name: `${preset.name} (Copy)`,
        creatorWorkspaceId: preset.creatorWorkspaceId ?? null,
        spec: preset.spec,
      });
      await onRefresh();
      setMsg(`Duplicated '${preset.name}'.`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleDelete(preset: PresetRecord) {
    setError(null);
    setMsg(null);
    try {
      await api.deletePreset(preset.id);
      await onRefresh();
      setMsg(`Deleted '${preset.name}'.`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleCreateFromCaption(cap: CaptionPresetItem) {
    setError(null);
    setMsg(null);
    try {
      const base = structuredClone(DEFAULT_CLASSIC_STREAMER_PRESET);
      const spec: CreatorPreset = {
        ...base,
        name: `${cap.label} Preset`,
        captions: {
          ...base.captions,
          ...cap.patch,
          box: cap.patch.box ? { ...(base.captions.box ?? {}), ...cap.patch.box } : base.captions.box,
          gradient: cap.patch.gradient ? { ...(base.captions.gradient ?? {}), ...cap.patch.gradient } : base.captions.gradient,
          shadow: cap.patch.shadow ? { ...(base.captions.shadow ?? {}), ...cap.patch.shadow } : base.captions.shadow,
          glow: cap.patch.glow ? { ...(base.captions.glow ?? {}), ...cap.patch.glow } : base.captions.glow,
          underline: cap.patch.underline ? { ...(base.captions.underline ?? {}), ...cap.patch.underline } : base.captions.underline,
        },
      };
      const { preset } = await api.createPreset({ name: `${cap.label} Layout`, spec });
      await onRefresh();
      onUsePresetInStudio(preset.id);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  function handleExportJson(preset: PresetRecord) {
    const blob = new Blob([JSON.stringify(preset.spec, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${preset.id}.osc-preset.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleImportJson(file: File) {
    setError(null);
    setMsg(null);
    try {
      const parsed = JSON.parse(await file.text()) as Partial<CreatorPreset>;
      if (!parsed || typeof parsed.name !== "string" || !parsed.gameplay || !parsed.facecam || !parsed.captions) {
        throw new Error("Invalid preset JSON structure.");
      }
      await api.createPreset({
        name: parsed.name,
        spec: { ...structuredClone(DEFAULT_CLASSIC_STREAMER_PRESET), ...parsed },
      });
      await onRefresh();
      setMsg(`Imported preset '${parsed.name}'.`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="row-between" style={{ flexWrap: "wrap" }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 20 }}>Preset Library</h1>
          <p className="muted" style={{ margin: "3px 0 0" }}>
            Layout templates, caption styles with rendered engine previews, and reusable custom creator presets.
          </p>
        </div>
        <div className="row" style={{ flexWrap: "wrap" }}>
          <label className="btn" style={{ cursor: "pointer" }}>
            <Upload size={14} />
            Import JSON
            <input
              type="file"
              accept=".json"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImportJson(f);
                e.target.value = "";
              }}
            />
          </label>
          <button type="button" className="btn btn-primary" onClick={() => setShowNew((v) => !v)}>
            <Plus size={15} />
            New Preset
          </button>
        </div>
      </div>

      {/* Filter Tabs & Search */}
      <div className="row-between" style={{ flexWrap: "wrap", gap: 10 }}>
        <div className="tabs" style={{ maxWidth: 440 }}>
          {(
            [
              ["all", "All Presets"],
              ["layout", "Layout Presets"],
              ["captions", `Caption Presets (${CAPTION_PRESET_LIBRARY.length})`],
              ["custom", "Custom Presets"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`tab-btn ${libraryTab === id ? "active" : ""}`}
              onClick={() => setLibraryTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="row" style={{ minWidth: 240, maxWidth: 320, flex: 1 }}>
          <Search size={14} color="#94a3b8" />
          <input
            className="input"
            placeholder="Search presets or caption styles..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {error && <div className="banner-error">{error}</div>}
      {msg && <div className="banner-success">{msg}</div>}

      {showNew && (
        <form onSubmit={handleCreate} className="card stack">
          <h2 style={{ margin: 0, fontSize: 15 }}>Create Vertical Preset (1080×1920)</h2>
          <div className="grid-2">
            <label className="field">
              <span className="field-label">Preset Name</span>
              <input
                className="input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Ranked Shorts Upper-Right Cam"
                required
              />
            </label>
            <label className="field">
              <span className="field-label">Assign to Creator (optional)</span>
              <select className="select" value={creatorId} onChange={(e) => setCreatorId(e.target.value)}>
                <option value="">Shared across all creators</option>
                {creators.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.handle})
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">Gameplay Framing</span>
              <select
                className="select"
                value={fitMode}
                onChange={(e) => setFitMode(e.target.value as typeof fitMode)}
              >
                <option value="fill-crop">Full-Screen 9:16 Fill</option>
                <option value="blurred-gameplay">16:9 Gameplay + Blurred Backdrop</option>
                <option value="solid-color">Cinema Letterbox (Solid Canvas)</option>
              </select>
            </label>
            <div className="row">
              <label className="field" style={{ flex: 1 }}>
                <span className="field-label">Facecam Outline Color</span>
                <input
                  className="input"
                  type="color"
                  style={{ height: 34, padding: 2 }}
                  value={borderColor}
                  onChange={(e) => setBorderColor(e.target.value)}
                />
              </label>
              <label className="field" style={{ flex: 1 }}>
                <span className="field-label">Outline Width (px)</span>
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={32}
                  value={borderWidth}
                  onChange={(e) => setBorderWidth(Number(e.target.value))}
                />
              </label>
            </div>
          </div>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="btn" onClick={() => setShowNew(false)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary">
              Create Preset
            </button>
          </div>
        </form>
      )}

      {/* Layout & Custom Presets Section */}
      {filteredLayouts.length > 0 && (
        <div className="stack" style={{ gap: 10 }}>
          <h2 style={{ margin: 0, fontSize: 14, color: "var(--text-secondary)" }}>
            Layout &amp; Custom Presets ({filteredLayouts.length})
          </h2>
          <div className="grid-3">
            {filteredLayouts.map((p) => {
              const s = p.spec;
              return (
                <div key={p.id} className="card stack">
                  <div className="row-between">
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 14 }}>{p.name}</div>
                      <div className="muted" style={{ fontSize: 11.5 }}>
                        {s.outputResolution.width}×{s.outputResolution.height} • {s.gameplay.fitMode}
                      </div>
                    </div>
                    {p.isSystem ? (
                      <span className="badge badge-info">Built-in</span>
                    ) : (
                      <span className="badge badge-accent">Custom</span>
                    )}
                  </div>

                  {/* Schematic 9:16 layout preview */}
                  <div
                    style={{
                      width: 104,
                      aspectRatio: "9 / 16",
                      margin: "2px auto",
                      borderRadius: 8,
                      background: s.gameplay.fitMode === "solid-color" ? s.gameplay.backgroundColor : "#151d2e",
                      border: "1px solid var(--border-strong)",
                      position: "relative",
                      overflow: "hidden",
                    }}
                  >
                    <div
                      style={{
                        position: "absolute",
                        left: `${(s.gameplay.targetBox?.x ?? 0) * 100}%`,
                        top: `${(s.gameplay.targetBox?.y ?? (s.gameplay.fitMode === "fill-crop" ? 0 : 0.22)) * 100}%`,
                        width: `${(s.gameplay.targetBox?.width ?? 1) * 100}%`,
                        height: `${(s.gameplay.targetBox?.height ?? (s.gameplay.fitMode === "fill-crop" ? 1 : 0.56)) * 100}%`,
                        background: "linear-gradient(160deg, #1e3a5f, #0f172a)",
                      }}
                    />
                    {s.facecam.enabled && (
                      <div
                        style={{
                          position: "absolute",
                          left: `${s.facecam.targetBox.x * 100}%`,
                          top: `${s.facecam.targetBox.y * 100}%`,
                          width: `${s.facecam.targetBox.width * 100}%`,
                          height: `${s.facecam.targetBox.height * 100}%`,
                          border: `2px solid ${s.facecam.borderColor}`,
                          borderRadius: Math.min(6, Math.round(s.facecam.borderRadiusPx / 4)),
                          background: "rgba(139, 92, 246, 0.45)",
                        }}
                      />
                    )}
                    {s.captions.enabled && (
                      <div
                        style={{
                          position: "absolute",
                          left: "14%",
                          right: "14%",
                          top: `${s.captions.verticalPosNorm * 100}%`,
                          height: 7,
                          borderRadius: 4,
                          background: s.captions.highlightColor,
                          opacity: 0.9,
                        }}
                      />
                    )}
                  </div>

                  <div className="row" style={{ flexWrap: "wrap", marginTop: "auto" }}>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => onUsePresetInStudio(p.id)}
                    >
                      <Film size={12} />
                      Apply
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setPreviewItem(p)}
                    >
                      <Eye size={12} />
                      Preview
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void handleDuplicate(p)}
                    >
                      <Copy size={12} />
                      Duplicate
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => handleExportJson(p)}
                      title="Export JSON"
                    >
                      <Download size={12} />
                    </button>
                    {!p.isSystem && (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => void handleDelete(p)}
                        title="Delete preset"
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Caption Presets Section (All 19 Presets with Engine-Rendered PNG Previews) */}
      {filteredCaptions.length > 0 && (
        <div className="stack" style={{ gap: 10 }}>
          <h2 style={{ margin: 0, fontSize: 14, color: "var(--text-secondary)" }}>
            Caption Style Presets ({filteredCaptions.length})
          </h2>
          <div className="grid-3">
            {filteredCaptions.map((cap) => (
              <div key={cap.id} className="card stack" style={{ gap: 8 }}>
                <div className="row-between">
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>{cap.label}</div>
                    <div className="muted mono" style={{ fontSize: 11 }}>{cap.id}</div>
                  </div>
                  <span className={`badge ${cap.group === "pro" ? "badge-accent" : "badge-neutral"}`}>
                    {cap.group === "pro" ? "Pro" : "Core"}
                  </span>
                </div>

                <div
                  style={{
                    height: 82,
                    borderRadius: 8,
                    background: "linear-gradient(145deg, #161d2c, #0b0e15)",
                    border: "1px solid var(--border-subtle)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    overflow: "hidden",
                    padding: 6,
                  }}
                >
                  <img
                    src={`/api/v1/presets/caption-previews/${encodeURIComponent(cap.id)}.png`}
                    alt={`${cap.label} rendered caption preview`}
                    style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }}
                    onError={(e) => {
                      e.currentTarget.style.display = "none";
                    }}
                  />
                </div>

                <div className="muted" style={{ fontSize: 11 }}>
                  {cap.patch.fontName ?? "Arial"} • {cap.patch.fontSizePx ?? 58}px •{" "}
                  {cap.patch.animationStyle ?? "clean"}
                </div>

                <div className="row">
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => void handleCreateFromCaption(cap)}
                  >
                    <Film size={12} />
                    Apply in Studio
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setPreviewCaption(cap)}
                  >
                    <Eye size={12} />
                    Details
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Simple Modal for Preset Inspection */}
      {(previewItem || previewCaption) && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.68)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 100,
            padding: 20,
          }}
          onClick={() => {
            setPreviewItem(null);
            setPreviewCaption(null);
          }}
        >
          <div
            className="card stack"
            style={{ maxWidth: 520, width: "100%", maxHeight: "80vh", overflowY: "auto" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="row-between">
              <h3 style={{ margin: 0, fontSize: 16 }}>
                {previewItem ? previewItem.name : previewCaption?.label}
              </h3>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setPreviewItem(null);
                  setPreviewCaption(null);
                }}
              >
                Close
              </button>
            </div>
            {previewCaption && (
              <div style={{ background: "#090c12", borderRadius: 8, padding: 12, textAlign: "center" }}>
                <img
                  src={`/api/v1/presets/caption-previews/${encodeURIComponent(previewCaption.id)}.png`}
                  alt={previewCaption.label}
                  style={{ maxWidth: "100%", height: "auto" }}
                />
              </div>
            )}
            <pre
              className="mono"
              style={{
                fontSize: 11,
                background: "var(--bg-input)",
                padding: 10,
                borderRadius: 6,
                overflowX: "auto",
                margin: 0,
              }}
            >
              {JSON.stringify(previewItem ? previewItem.spec : previewCaption?.patch, null, 2)}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
