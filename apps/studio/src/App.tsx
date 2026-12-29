import { useCallback, useEffect, useState } from "react";
import {
  Clapperboard,
  Download,
  Film,
  Inbox,
  LayoutDashboard,
  Palette,
  Settings,
  Users,
  Wand2,
} from "lucide-react";
import type {
  ClipRequestRecord,
  CreatorWorkspace,
  MediaSourceRecord,
} from "@open-stream-clipper/contracts/domain";
import { api, type EngineCapabilities, type PresetRecord } from "./api/client";
import { AutoClipView } from "./components/AutoClipView";
import { ClipInboxView } from "./components/ClipInboxView";
import { CreatorsView } from "./components/CreatorsView";
import { DashboardView } from "./components/DashboardView";
import { ExportsView } from "./components/ExportsView";
import { PresetsView } from "./components/PresetsView";
import { SettingsView } from "./components/SettingsView";
import { VideoStudioView } from "./components/VideoStudioView";

type NavKey = "projects" | "dashboard" | "autoclip" | "inbox" | "studio" | "creators" | "presets" | "exports" | "settings";

const NAV_ITEMS: Array<{ key: NavKey; label: string; Icon: typeof LayoutDashboard }> = [
  { key: "dashboard", label: "Dashboard", Icon: LayoutDashboard },
  { key: "projects", label: "Import & Projects", Icon: Download },
  { key: "autoclip", label: "Auto Clip", Icon: Wand2 },
  { key: "inbox", label: "Clip Inbox", Icon: Inbox },
  { key: "studio", label: "Video Studio", Icon: Film },
  { key: "creators", label: "Creators", Icon: Users },
  { key: "presets", label: "Presets", Icon: Palette },
  { key: "exports", label: "Exports", Icon: Download },
  { key: "settings", label: "Settings", Icon: Settings },
];

export function App() {
  const [activeNav, setActiveNav] = useState<NavKey>("dashboard");
  const [creators, setCreators] = useState<CreatorWorkspace[]>([]);
  const [presets, setPresets] = useState<PresetRecord[]>([]);
  const [mediaSources, setMediaSources] = useState<MediaSourceRecord[]>([]);
  const [clipRequests, setClipRequests] = useState<ClipRequestRecord[]>([]);
  const [capabilities, setCapabilities] = useState<EngineCapabilities | null>(null);

  const [selectedCreatorId, setSelectedCreatorId] = useState<string | null>(null);
  const [activeClipId, setActiveClipId] = useState<string | null>(null);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [studioDirty, setStudioDirty] = useState(false);
  const [pendingNav, setPendingNav] = useState<NavKey | null>(null);
  const [loading, setLoading] = useState(true);
  const [hasSnapshot, setHasSnapshot] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refreshAll = useCallback(async () => {
    try {
      const [healthRes, creatorsRes, presetsRes, mediaRes, requestsRes] = await Promise.all([
        api.getHealth(),
        api.listCreators(),
        api.listPresets(),
        api.listMediaLibrary(),
        api.listClipRequests(),
      ]);
      setCapabilities(healthRes.engineCapabilities);
      setCreators(creatorsRes.creators);
      setPresets(presetsRes.presets);
      setMediaSources(mediaRes.mediaSources);
      setClipRequests(requestsRes.clipRequests);
      setSelectedCreatorId((prev) => prev ?? creatorsRes.creators[0]?.id ?? null);
      setHasSnapshot(true);
      setLoadError(null);
    } catch (err) {
      setLoadError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  function navigateTo(next: NavKey) {
    if (activeNav === "studio" && next !== "studio" && studioDirty) {
      setPendingNav(next);
      return;
    }
    setPendingNav(null);
    setActiveNav(next);
  }

  function handleOpenClipInStudio(clipId: string) {
    setActiveClipId(clipId);
    setActiveNav("studio");
  }

  function handleUsePresetInStudio(presetId: string) {
    setActiveClipId(null);
    setActivePresetId(presetId);
    setActiveNav("studio");
  }

  const isStudio = activeNav === "studio";

  return (
    <div className={`app-shell ${isStudio ? "studio-fullscreen" : ""}`}>
      <aside className="sidebar">
        <div className="brand-header" title="Cliporyx">
          <div className="brand-badge">
            <Clapperboard size={16} />
          </div>
          {!isStudio && (
            <div>
              <div className="brand-title">Cliporyx</div>
              <div className="brand-subtitle">Creator workspace</div>
            </div>
          )}
        </div>

        <nav className="nav-list" aria-label="Primary Navigation">
          {NAV_ITEMS.map(({ key, label, Icon }) => (
            <button
              key={key}
              type="button"
              title={label}
              className={`nav-item ${activeNav === key ? "active" : ""}`}
              onClick={() => navigateTo(key)}
            >
              <Icon size={16} />
              <span>{label}</span>
            </button>
          ))}
        </nav>

        {!isStudio && (
          <div style={{ marginTop: "auto" }} className="card-elevated stack-xs">
            <div style={{ fontSize: 11.5, fontWeight: 600 }}>Engine Status</div>
            <div className="muted mono" style={{ fontSize: 11 }}>
              {capabilities ? `Encoder: ${capabilities.preferredEncoder}` : loading ? "Connecting to API..." : loadError ? "API unavailable" : "Python engine unavailable"}
            </div>
          </div>
        )}
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <span className="muted" style={{ fontSize: 11.5 }}>Active Creator:</span>
            <select
              aria-label="Active Creator Workspace"
              className="select"
              style={{ width: 210 }}
              value={selectedCreatorId ?? ""}
              onChange={(e) => setSelectedCreatorId(e.target.value)}
            >
              {creators.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.handle})
                </option>
              ))}
            </select>
          </div>
          <div className="topbar-right">
            <span className="badge badge-info">Local-First • MIT</span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => navigateTo("autoclip")}
            >
              <Wand2 size={13} />
              Auto Clip
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => {
                setActiveClipId(null);
                setActiveNav("studio");
              }}
            >
              + New Studio Clip
            </button>
          </div>
        </header>

        {pendingNav && (
          <div className="banner-error row-between" style={{ margin: "8px 16px 0" }}>
            <span>You have unsaved edits in Video Studio. Leave without saving?</span>
            <div className="row">
              <button type="button" className="btn btn-sm" onClick={() => setPendingNav(null)}>
                Stay in Studio
              </button>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => {
                  const target = pendingNav;
                  setPendingNav(null);
                  setStudioDirty(false);
                  setActiveNav(target);
                }}
              >
                Discard &amp; Leave
              </button>
            </div>
          </div>
        )}

        <main className={`page-content ${isStudio ? "studio-page" : ""}`}>
          {loadError && (
            <div className="banner-error" style={{ margin: isStudio ? "8px 14px" : "0 0 14px" }}>
              API connection error: {loadError} {hasSnapshot && "Showing the last successful refresh."} <button type="button" className="btn btn-sm" onClick={() => void refreshAll()}>Retry connection</button>
            </div>
          )}

          {hasSnapshot && !capabilities && !loadError && (
            <div className="banner-error">Python engine unavailable. Check the local engine environment and FFmpeg.
              <button className="btn btn-sm" onClick={() => void refreshAll()}>Retry engine</button>
            </div>
          )}
          {loadError && !hasSnapshot ? null : loading ? (
            <div className="card muted" style={{ margin: isStudio ? 16 : 0 }}>
              Loading Cliporyx Studio...
            </div>
          ) : (
            <>
              {activeNav === "dashboard" && (
                <DashboardView
                  creators={creators}
                  presets={presets}
                  mediaSources={mediaSources}
                  clipRequests={clipRequests}
                  capabilities={capabilities}
                  onNavigate={(tab) => navigateTo(tab)}
                  onOpenClipInStudio={handleOpenClipInStudio}
                  onNewProject={() => {
                    setActiveClipId(null);
                    setActiveNav("studio");
                  }}
                  onUsePresetInStudio={handleUsePresetInStudio}
                  onRefresh={refreshAll}
                />
              )}
              {(activeNav === "autoclip" || activeNav === "projects") && (
                <AutoClipView
                  projectsOnly={activeNav === "projects"}
                  clipRequests={clipRequests}
                  onAnalyze={() => navigateTo("autoclip")}
                  creators={creators}
                  presets={presets}
                  mediaSources={mediaSources}
                  selectedCreatorId={selectedCreatorId}
                  onRefresh={refreshAll}
                  onOpenClipInStudio={handleOpenClipInStudio}
                />
              )}
              {activeNav === "inbox" && (
                <ClipInboxView
                  creators={creators}
                  presets={presets}
                  mediaSources={mediaSources}
                  clipRequests={clipRequests}
                  onRefresh={refreshAll}
                  onOpenClipInStudio={handleOpenClipInStudio}
                />
              )}
              {activeNav === "creators" && (
                <CreatorsView
                  creators={creators}
                  presets={presets}
                  selectedCreatorId={selectedCreatorId}
                  onSelectCreator={setSelectedCreatorId}
                  onRefresh={refreshAll}
                  onOpenClipInStudio={handleOpenClipInStudio}
                />
              )}
              {activeNav === "presets" && (
                <PresetsView
                  presets={presets}
                  creators={creators}
                  onRefresh={refreshAll}
                  onUsePresetInStudio={handleUsePresetInStudio}
                />
              )}
              {activeNav === "studio" && (
                <VideoStudioView
                  creators={creators}
                  presets={presets}
                  mediaSources={mediaSources}
                  clipRequests={clipRequests}
                  activeClipId={activeClipId}
                  activePresetId={activePresetId}
                  selectedCreatorId={selectedCreatorId}
                  onSelectClip={setActiveClipId}
                  onRefresh={refreshAll}
                  onDirtyChange={setStudioDirty}
                />
              )}
              {activeNav === "exports" && (
                <ExportsView
                  onOpenClipInStudio={handleOpenClipInStudio}
                  onRefreshParent={refreshAll}
                />
              )}
              {activeNav === "settings" && <SettingsView />}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
export default App;
