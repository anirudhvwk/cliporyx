import { Plus, Trash2 } from "lucide-react";
import type {
  CaptionCue,
  CaptionKeyframe,
  CaptionWord,
  CaptionWordMotionEffect,
  HexColor,
} from "@open-stream-clipper/contracts";
import { alignTimedWords, cueTokens, editCueText, validateCueTiming } from "../utils/captionTiming";
import { CAPTION_PRESET_LIBRARY } from "../utils/captionPresets";

interface WordStyleInspectorProps {
  cue: CaptionCue;
  cueIndex: number;
  totalCues: number;
  clipDuration: number;
  selectedWordIndex: number | null;
  onSelectWord: (idx: number | null) => void;
  onUpdateCue: (updated: CaptionCue) => void;
  onError: (msg: string | null) => void;
}

export function WordStyleInspector({
  cue,
  cueIndex,
  totalCues,
  clipDuration,
  selectedWordIndex,
  onSelectWord,
  onUpdateCue,
  onError,
}: WordStyleInspectorProps) {
  const tokens = cueTokens(cue.text);
  const aligned = alignTimedWords(cue);

  function ensureWordEntries(): CaptionWord[] {
    const dur = Math.max(0.1, cue.endSeconds - cue.startSeconds);
    const step = dur / Math.max(1, tokens.length);
    return tokens.map((tok, wi) => {
      const existing = aligned[wi];
      if (existing) return { ...existing };
      return {
        word: tok,
        startSeconds: Number((cue.startSeconds + wi * step).toFixed(3)),
        endSeconds: Number(Math.min(cue.endSeconds, cue.startSeconds + (wi + 1) * step).toFixed(3)),
      };
    });
  }

  function updateWordAt(wi: number, patch: Partial<CaptionWord>) {
    const words = ensureWordEntries();
    words[wi] = { ...words[wi], ...patch };
    const updated: CaptionCue = { ...cue, words };
    if (patch.emphasis !== undefined) {
      const nextEmph = new Set(cue.emphasisWords ?? []);
      if (patch.emphasis) nextEmph.add(wi);
      else nextEmph.delete(wi);
      updated.emphasisWords = Array.from(nextEmph).sort((a, b) => a - b);
    }
    onUpdateCue(updated);
  }

  const activeWi = selectedWordIndex !== null && selectedWordIndex < tokens.length ? selectedWordIndex : 0;
  const activeWord = aligned[activeWi] ?? cue.words?.[activeWi];

  return (
    <div className="card-elevated stack" style={{ gap: 8 }} data-testid="cue-word-inspector">
      <div className="row-between">
        <strong style={{ fontSize: 12.5 }}>
          Cue {cueIndex + 1} / {totalCues}
        </strong>
        {cue.needsReview && (
          <button
            type="button"
            className="btn btn-sm btn-warning"
            onClick={() => onUpdateCue({ ...cue, needsReview: false, reviewReason: null })}
            title={cue.reviewReason ?? "Confirm ASR transcript"}
          >
            Confirm Uncertain ASR
          </button>
        )}
      </div>

      {cue.needsReview && cue.reviewReason && (
        <div className="muted" style={{ fontSize: 11, color: "#fcd34d" }}>
          ⚠ {cue.reviewReason}
        </div>
      )}

      <label className="field">
        <span className="muted" style={{ fontSize: 11 }}>Cue Text</span>
        <input
          className="input"
          value={cue.text}
          onChange={(e) => onUpdateCue(editCueText(cue, e.target.value))}
        />
      </label>

      <div className="row">
        <label className="field" style={{ flex: 1 }}>
          <span className="muted" style={{ fontSize: 10.5 }}>Cue Preset Override</span>
          <select
            className="select"
            value={cue.presetId ?? ""}
            onChange={(e) => onUpdateCue({ ...cue, presetId: e.target.value || null })}
          >
            <option value="">Global Style</option>
            {CAPTION_PRESET_LIBRARY.filter((p) => p.group === "pro").map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field" style={{ flex: 0.6 }}>
          <span className="muted" style={{ fontSize: 10.5 }}>Cue Color</span>
          <input
            className="input"
            type="color"
            style={{ height: 30, padding: 2 }}
            value={cue.colorOverride ?? "#FFFFFF"}
            onChange={(e) => onUpdateCue({ ...cue, colorOverride: e.target.value as HexColor })}
          />
        </label>
      </div>

      {tokens.length > 0 && (
        <>
          <div className="field">
            <span className="muted" style={{ fontSize: 11 }}>
              Select Word for Independent Styling &amp; Keyframes
            </span>
            <div className="row" style={{ flexWrap: "wrap", gap: 4 }}>
              {tokens.map((tok, wi) => (
                <button
                  key={`${wi}-${tok}`}
                  type="button"
                  className={`btn btn-sm ${activeWi === wi ? "btn-primary" : ""}`}
                  style={{ padding: "2px 7px", fontSize: 11 }}
                  onClick={() => onSelectWord(wi)}
                >
                  {tok}
                </button>
              ))}
            </div>
          </div>

          <div
            className="stack-xs"
            data-testid="selected-word-style-panel"
            style={{
              padding: 8,
              borderRadius: 6,
              background: "rgba(10, 13, 20, 0.7)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div className="row-between">
              <strong style={{ fontSize: 11.5 }}>Word: “{tokens[activeWi]}”</strong>
              <button
                type="button"
                className="btn btn-sm"
                style={{ padding: "1px 6px", fontSize: 10.5 }}
                onClick={() =>
                  updateWordAt(activeWi, {
                    color: null,
                    fontSizeScale: null,
                    opacity: null,
                    emphasis: null,
                    underline: null,
                    motionEffect: null,
                    keyframes: [],
                  })
                }
              >
                Reset Word
              </button>
            </div>

            <div className="row">
              <label className="field" style={{ flex: 0.8 }}>
                <span className="muted" style={{ fontSize: 10 }}>Fill Color</span>
                <input
                  aria-label="Word Fill Color"
                  className="input"
                  type="color"
                  style={{ height: 28, padding: 2 }}
                  value={activeWord?.color ?? "#FFFFFF"}
                  onChange={(e) => updateWordAt(activeWi, { color: e.target.value as HexColor })}
                />
              </label>
              <label className="field" style={{ flex: 1 }}>
                <span className="muted" style={{ fontSize: 10 }}>
                  Size ({((activeWord?.fontSizeScale ?? 1) * 100).toFixed(0)}%)
                </span>
                <input
                  aria-label="Word Font Size Scale"
                  type="range"
                  min={0.6}
                  max={1.8}
                  step={0.05}
                  value={activeWord?.fontSizeScale ?? 1.0}
                  onChange={(e) => updateWordAt(activeWi, { fontSizeScale: Number(e.target.value) })}
                />
              </label>
              <label className="field" style={{ flex: 1 }}>
                <span className="muted" style={{ fontSize: 10 }}>
                  Opacity ({Math.round((activeWord?.opacity ?? 1) * 100)}%)
                </span>
                <input
                  aria-label="Word Opacity"
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={activeWord?.opacity ?? 1.0}
                  onChange={(e) => updateWordAt(activeWi, { opacity: Number(e.target.value) })}
                />
              </label>
            </div>

            <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
              <label className="row" style={{ cursor: "pointer", fontSize: 11.5 }}>
                <input
                  type="checkbox"
                  checked={Boolean(activeWord?.emphasis ?? cue.emphasisWords?.includes(activeWi))}
                  onChange={(e) => updateWordAt(activeWi, { emphasis: e.target.checked })}
                />
                Emphasis
              </label>
              <label className="row" style={{ cursor: "pointer", fontSize: 11.5 }}>
                <input
                  type="checkbox"
                  checked={Boolean(activeWord?.underline)}
                  onChange={(e) => updateWordAt(activeWi, { underline: e.target.checked })}
                />
                Underline
              </label>
              <label className="row" style={{ flex: 1, fontSize: 11 }}>
                <span className="muted">Motion</span>
                <select
                  aria-label="Word Motion Effect"
                  className="select"
                  style={{ padding: "2px 6px", fontSize: 11 }}
                  value={activeWord?.motionEffect ?? "none"}
                  onChange={(e) =>
                    updateWordAt(activeWi, {
                      motionEffect: e.target.value as CaptionWordMotionEffect,
                    })
                  }
                >
                  <option value="none">None</option>
                  <option value="pop">Pop</option>
                  <option value="fade">Fade</option>
                  <option value="slide">Slide</option>
                  <option value="bounce">Bounce</option>
                </select>
              </label>
            </div>

            {/* Keyframes editor for the selected word */}
            <div className="stack-xs" style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 6 }}>
              <div className="row-between">
                <span className="muted" style={{ fontSize: 10.5 }}>
                  Keyframes ({activeWord?.keyframes?.length ?? 0})
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ padding: "1px 6px", fontSize: 10.5 }}
                  onClick={() => {
                    const existingKfs = activeWord?.keyframes ?? [];
                    const nextT = existingKfs.length === 0 ? 0.0 : existingKfs.length === 1 ? 0.5 : 1.0;
                    const newKf: CaptionKeyframe = {
                      timeNorm: nextT,
                      opacity: existingKfs.length === 0 ? 0.4 : 1.0,
                      scale: existingKfs.length === 1 ? 1.15 : 1.0,
                      offsetY: existingKfs.length === 0 ? 12 : 0,
                    };
                    updateWordAt(activeWi, { keyframes: [...existingKfs, newKf] });
                  }}
                >
                  <Plus size={10} /> Keyframe
                </button>
              </div>
              {(activeWord?.keyframes ?? []).map((kf, ki) => (
                <div key={ki} className="row" style={{ gap: 4 }}>
                  <input
                    className="input"
                    type="number"
                    min={0}
                    max={1}
                    step={0.1}
                    title="Normalized time (0..1)"
                    style={{ width: 48, padding: "2px 4px", fontSize: 10.5 }}
                    value={kf.timeNorm}
                    onChange={(e) => {
                      const nextKfs = [...(activeWord?.keyframes ?? [])];
                      nextKfs[ki] = { ...kf, timeNorm: Math.max(0, Math.min(1, Number(e.target.value))) };
                      updateWordAt(activeWi, { keyframes: nextKfs });
                    }}
                  />
                  <input
                    className="input"
                    type="number"
                    min={0}
                    max={1}
                    step={0.1}
                    title="Opacity (0..1)"
                    style={{ width: 48, padding: "2px 4px", fontSize: 10.5 }}
                    value={kf.opacity ?? 1}
                    onChange={(e) => {
                      const nextKfs = [...(activeWord?.keyframes ?? [])];
                      nextKfs[ki] = { ...kf, opacity: Math.max(0, Math.min(1, Number(e.target.value))) };
                      updateWordAt(activeWi, { keyframes: nextKfs });
                    }}
                  />
                  <input
                    className="input"
                    type="number"
                    min={0.5}
                    max={2.0}
                    step={0.05}
                    title="Scale"
                    style={{ width: 52, padding: "2px 4px", fontSize: 10.5 }}
                    value={kf.scale ?? 1}
                    onChange={(e) => {
                      const nextKfs = [...(activeWord?.keyframes ?? [])];
                      nextKfs[ki] = { ...kf, scale: Math.max(0.5, Math.min(2, Number(e.target.value))) };
                      updateWordAt(activeWi, { keyframes: nextKfs });
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    style={{ padding: "2px 5px" }}
                    onClick={() => {
                      const nextKfs = (activeWord?.keyframes ?? []).filter((_, idx) => idx !== ki);
                      updateWordAt(activeWi, { keyframes: nextKfs });
                    }}
                  >
                    <Trash2 size={10} />
                  </button>
                </div>
              ))}
            </div>

            {/* Word timing */}
            <form
              className="row"
              style={{ gap: 4, borderTop: "1px solid var(--border-subtle)", paddingTop: 6 }}
              onSubmit={(ev) => {
                ev.preventDefault();
                const fd = new FormData(ev.currentTarget);
                const s = Number(fd.get("wStart"));
                const e = Number(fd.get("wEnd"));
                const words = ensureWordEntries();
                words[activeWi] = { ...words[activeWi], startSeconds: s, endSeconds: e };
                const nextCue = { ...cue, words };
                const err = validateCueTiming([nextCue], clipDuration);
                if (err) {
                  onError(err);
                  return;
                }
                onError(null);
                onUpdateCue(nextCue);
              }}
            >
              <input
                aria-label="Selected word start"
                name="wStart"
                className="input"
                type="number"
                step="0.01"
                min={cue.startSeconds}
                max={cue.endSeconds}
                defaultValue={activeWord?.startSeconds ?? cue.startSeconds}
                key={`ws-${cueIndex}-${activeWi}-${activeWord?.startSeconds}`}
                style={{ width: 64, padding: "2px 4px", fontSize: 11 }}
              />
              <input
                aria-label="Selected word end"
                name="wEnd"
                className="input"
                type="number"
                step="0.01"
                min={cue.startSeconds}
                max={cue.endSeconds}
                defaultValue={activeWord?.endSeconds ?? cue.endSeconds}
                key={`we-${cueIndex}-${activeWi}-${activeWord?.endSeconds}`}
                style={{ width: 64, padding: "2px 4px", fontSize: 11 }}
              />
              <button type="submit" className="btn btn-sm">
                Set Word Time
              </button>
            </form>
          </div>
        </>
      )}
    </div>
  );
}
