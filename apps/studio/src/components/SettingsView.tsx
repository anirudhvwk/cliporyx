import { useEffect, useState } from "react";
import { Save } from "lucide-react";
import type { EncoderChoice } from "@open-stream-clipper/contracts";
import { api, type EngineCapabilities } from "../api/client";

export function SettingsView() {
  const [outputDir, setOutputDir] = useState("");
  const [allowedDirsText, setAllowedDirsText] = useState("");
  const [preferredEncoder, setPreferredEncoder] = useState<EncoderChoice>("auto");
  const [defaultTargetFps, setDefaultTargetFps] = useState(30);
  const [capabilities, setCapabilities] = useState<EngineCapabilities | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api.getSettings().then((res) => {
      setOutputDir(res.settings.outputDir);
      setAllowedDirsText(res.settings.allowedSourceDirs.join("\n"));
      setPreferredEncoder(res.settings.preferredEncoder);
      setDefaultTargetFps(res.settings.defaultTargetFps);
      setCapabilities(res.capabilities);
    });
  }, []);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const allowedSourceDirs = allowedDirsText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);

      const res = await api.updateSettings({
        outputDir: outputDir.trim(),
        allowedSourceDirs,
        preferredEncoder,
        defaultTargetFps,
      });
      setOutputDir(res.settings.outputDir);
      setAllowedDirsText(res.settings.allowedSourceDirs.join("\n"));
      setMsg("Local application settings saved.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ gap: 16, maxWidth: 780 }}>
      <div>
        <h1 style={{ margin: 0, fontSize: 20 }}>Local Application Settings</h1>
        <p className="muted" style={{ margin: "3px 0 0" }}>
          Configure output folders, permitted local media directories, and hardware encoding defaults outside the source repository.
        </p>
      </div>

      {error && <div className="banner-error">{error}</div>}
      {msg && <div className="banner-success">{msg}</div>}

      <form onSubmit={handleSave} className="card stack">
        <label className="field">
          <span className="field-label">MP4 Export Output Directory</span>
          <input
            className="input mono"
            value={outputDir}
            onChange={(e) => setOutputDir(e.target.value)}
            required
          />
        </label>

        <label className="field">
          <span className="field-label">Allowed Local Recording Folders (one absolute path per line)</span>
          <textarea
            className="textarea mono"
            rows={4}
            value={allowedDirsText}
            onChange={(e) => setAllowedDirsText(e.target.value)}
          />
        </label>

        <div className="grid-2">
          <label className="field">
            <span className="field-label">Preferred Video Encoder</span>
            <select
              className="select"
              value={preferredEncoder}
              onChange={(e) => setPreferredEncoder(e.target.value as EncoderChoice)}
            >
              <option value="auto">Auto-detect (Recommended)</option>
              <option value="h264_nvenc">NVIDIA NVENC (h264_nvenc)</option>
              <option value="libx264">CPU Software (libx264)</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">Default Output FPS</span>
            <input
              className="input"
              type="number"
              min={15}
              max={120}
              value={defaultTargetFps}
              onChange={(e) => setDefaultTargetFps(Number(e.target.value))}
            />
          </label>
        </div>

        <div className="card-elevated row-between">
          <div className="muted" style={{ fontSize: 12.5 }}>
            Detected FFmpeg Encoders:{" "}
            <strong style={{ color: "#fff" }}>
              {capabilities
                ? `NVENC=${capabilities.hasH264Nvenc ? "Yes" : "No"}, libx264=${capabilities.hasLibx264 ? "Yes" : "No"} (preferred: ${capabilities.preferredEncoder})`
                : "Unavailable"}
            </strong>
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            <Save size={14} />
            Save Settings
          </button>
        </div>
      </form>
    </div>
  );
}
