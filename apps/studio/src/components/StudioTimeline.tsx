import { useRef, useState } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Music,
  Pause,
  Play,
  Plus,
  Redo2,
  Scissors,
  Sparkles,
  Undo2,
  Volume2,
} from "lucide-react";
import type { CaptionCue, EditPlan, SfxEvent, ZoomEvent } from "@open-stream-clipper/contracts";
import { rebaseCueTiming, validateCueTiming } from "../utils/captionTiming";

interface StudioTimelineProps {
  clipDuration: number;
  fps: number;
  clipTime: number;
  playing: boolean;
  hasSource: boolean;
  captionCues: CaptionCue[];
  editPlan: EditPlan | null;
  simulateEditPlan: boolean;
  selectedCue: number | null;
  selectedZoomIndex: number | null;
  canUndoCaptions: boolean;
  canRedoCaptions: boolean;
  canUndoEditPlan?: boolean;
  canRedoEditPlan?: boolean;
  thumbnails: string[];
  waveform: number[];
  onTogglePlay: () => void;
  onStepFrame: (direction: -1 | 1) => void;
  onScrub: (timeSeconds: number) => void;
  onSelectCue: (index: number | null) => void;
  onSelectZoom: (index: number | null) => void;
  onChangeCues: (cues: CaptionCue[]) => void;
  onChangeEditPlan: (plan: EditPlan) => void;
  onSplitAtPlayhead?: (timeSeconds: number) => void;
  onTrimClip?: (edge: "start" | "end", clipTimeSeconds: number) => void;
  onToggleSimulateEditPlan: (enabled: boolean) => void;
  onUndoCaptions: () => void;
  onRedoCaptions: () => void;
  onUndoEditPlan?: () => void;
  onRedoEditPlan?: () => void;
  onError: (msg: string | null) => void;
}

export function StudioTimeline({
  clipDuration,
  fps,
  clipTime,
  playing,
  hasSource,
  captionCues,
  editPlan,
  simulateEditPlan,
  selectedCue,
  selectedZoomIndex,
  canUndoCaptions,
  canRedoCaptions,
  canUndoEditPlan = false,
  canRedoEditPlan = false,
  thumbnails,
  waveform,
  onTogglePlay,
  onStepFrame,
  onScrub,
  onSelectCue,
  onSelectZoom,
  onChangeCues,
  onChangeEditPlan,
  onSplitAtPlayhead,
  onTrimClip,
  onToggleSimulateEditPlan,
  onUndoCaptions,
  onRedoCaptions,
  onUndoEditPlan,
  onRedoEditPlan,
  onError,
}: StudioTimelineProps) {
  const [timelineZoom, setTimelineZoom] = useState(1);
  const [collapsed, setCollapsed] = useState(false);

  const dragRef = useRef<{
    kind: "caption" | "zoom" | "sfx";
    index: number;
    clientX: number;
    width: number;
    mode: "move" | "start" | "end";
  } | null>(null);

  const safeDur = Math.max(0.2, clipDuration);
  const playheadPct = Math.max(0, Math.min(100, (clipTime / safeDur) * 100));

  function handleTimelineBarClick(e: React.MouseEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onScrub(Number((ratio * safeDur).toFixed(3)));
  }

  function startCaptionDrag(
    e: React.PointerEvent<HTMLButtonElement>,
    index: number,
    mode: "move" | "start" | "end",
  ) {
    e.stopPropagation();
    const track = e.currentTarget.parentElement?.parentElement;
    if (!track) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragRef.current = { kind: "caption", index, clientX: e.clientX, width: track.clientWidth, mode };
    onSelectCue(index);
  }

  function finishCaptionDrag(e: React.PointerEvent<HTMLButtonElement>, index: number) {
    e.stopPropagation();
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag || drag.kind !== "caption" || drag.index !== index || drag.width <= 0 || Math.abs(e.clientX - drag.clientX) < 3) {
      return;
    }
    const cue = captionCues[index];
    if (!cue) return;
    const delta =
      Math.round((((e.clientX - drag.clientX) / drag.width) * safeDur) * fps) / fps;
    const start = drag.mode !== "end" ? Math.max(0, cue.startSeconds + delta) : cue.startSeconds;
    const end = drag.mode !== "start" ? Math.min(safeDur, cue.endSeconds + delta) : cue.endSeconds;
    const nextCue =
      drag.mode === "move"
        ? {
            ...cue,
            startSeconds: Number(start.toFixed(3)),
            endSeconds: Number(end.toFixed(3)),
            words: cue.words?.map((w) => ({
              ...w,
              startSeconds: Number(Math.max(0, w.startSeconds + delta).toFixed(3)),
              endSeconds: Number(Math.min(safeDur, w.endSeconds + delta).toFixed(3)),
            })),
          }
        : rebaseCueTiming(cue, Number(start.toFixed(3)), Number(end.toFixed(3)));
    const next = captionCues.map((c, i) => (i === index ? nextCue : c));
    const err = validateCueTiming(next, safeDur);
    if (err) {
      onError(err);
      return;
    }
    onError(null);
    onChangeCues(next);
    onScrub(start);
  }

  function finishZoomDrag(e: React.PointerEvent<HTMLButtonElement>, index: number) {
    e.stopPropagation();
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag || drag.kind !== "zoom" || drag.index !== index || drag.width <= 0 || !editPlan || Math.abs(e.clientX - drag.clientX) < 3) {
      return;
    }
    const ze = editPlan.zoomEvents[index];
    if (!ze) return;
    const delta = (((e.clientX - drag.clientX) / drag.width) * safeDur);
    const nextStart = drag.mode !== "end" ? Math.max(0, Math.min(safeDur - 0.4, ze.startSeconds + delta)) : ze.startSeconds;
    const nextEnd = drag.mode !== "start" ? Math.max(nextStart + 0.4, Math.min(safeDur, ze.endSeconds + delta)) : ze.endSeconds;
    const nextZooms: ZoomEvent[] = editPlan.zoomEvents.map((item, i) =>
      i === index
        ? { ...item, startSeconds: Number(nextStart.toFixed(2)), endSeconds: Number(nextEnd.toFixed(2)) }
        : item,
    );
    onChangeEditPlan({ ...editPlan, zoomEvents: nextZooms });
    onScrub(nextStart);
  }

  function finishSfxDrag(e: React.PointerEvent<HTMLButtonElement>, index: number) {
    e.stopPropagation();
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag || drag.kind !== "sfx" || drag.index !== index || drag.width <= 0 || !editPlan?.sfxEvents || Math.abs(e.clientX - drag.clientX) < 3) {
      return;
    }
    const sfx = editPlan.sfxEvents[index];
    if (!sfx) return;
    const delta = ((e.clientX - drag.clientX) / drag.width) * safeDur;
    const nextT = Math.max(0, Math.min(safeDur - 0.1, sfx.timeSeconds + delta));
    const nextSfx: SfxEvent[] = editPlan.sfxEvents.map((item, i) =>
      i === index ? { ...item, timeSeconds: Number(nextT.toFixed(2)) } : item,
    );
    onChangeEditPlan({ ...editPlan, sfxEvents: nextSfx });
    onScrub(nextT);
  }

  return (
    <section className="studio-timeline-dock" aria-label="Source timeline">
      {/* Transport & Timeline Controls */}
      <div
        className="row-between"
        style={{
          padding: "6px 12px",
          borderBottom: collapsed ? "none" : "1px solid var(--border-subtle)",
          background: "#131722",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={!hasSource}
            onClick={onTogglePlay}
            title="Play / Pause (Space)"
          >
            {playing ? <Pause size={12} /> : <Play size={12} />}
            {playing ? "Pause" : "Play source"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onStepFrame(-1)}
            title="Previous frame (ArrowLeft)"
          >
            <ChevronLeft size={12} />
            Previous frame
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onStepFrame(1)}
            title="Next frame (ArrowRight)"
          >
            Next frame
            <ChevronRight size={12} />
          </button>
          <span className="mono" style={{ fontSize: 11.5, color: "#cbd5e1", padding: "0 6px" }}>
            {clipTime.toFixed(2)}s / {safeDur.toFixed(2)}s
          </span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!canUndoCaptions}
            onClick={onUndoCaptions}
          >
            <Undo2 size={12} />
            Undo captions
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!canRedoCaptions}
            onClick={onRedoCaptions}
          >
            <Redo2 size={12} />
            Redo captions
          </button>
          {onSplitAtPlayhead && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={!hasSource && safeDur <= 0.6}
              onClick={() => onSplitAtPlayhead(clipTime)}
              title="Split segment at playhead"
            >
              <Scissors size={12} />
              Split Clip
            </button>
          )}
          {onTrimClip && (
            <>
              <button
                type="button"
                className="btn btn-sm"
                disabled={clipTime <= 0.05 || clipTime >= safeDur - 0.3}
                onClick={() => onTrimClip("start", clipTime)}
                title="Trim clip start to playhead"
              >
                Trim In
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={clipTime <= 0.3 || clipTime >= safeDur - 0.05}
                onClick={() => onTrimClip("end", clipTime)}
                title="Trim clip end to playhead"
              >
                Trim Out
              </button>
            </>
          )}
          {onUndoEditPlan && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={!canUndoEditPlan}
              onClick={onUndoEditPlan}
            >
              <Undo2 size={12} />
              Undo edit
            </button>
          )}
          {onRedoEditPlan && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={!canRedoEditPlan}
              onClick={onRedoEditPlan}
            >
              <Redo2 size={12} />
              Redo edit
            </button>
          )}
        </div>

        <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
          {editPlan && (
            <label className="row muted" style={{ fontSize: 11.5, cursor: "pointer", gap: 5 }}>
              <input
                type="checkbox"
                checked={simulateEditPlan}
                onChange={(e) => onToggleSimulateEditPlan(e.target.checked)}
              />
              Simulate cuts &amp; speed
            </label>
          )}
          <label className="row muted" style={{ fontSize: 11.5, gap: 6 }}>
            Timeline zoom
            <input
              type="range"
              min={1}
              max={6}
              step={1}
              value={timelineZoom}
              onChange={(e) => setTimelineZoom(Number(e.target.value))}
              style={{ width: 78 }}
            />
            <span className="mono">{timelineZoom}×</span>
          </label>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setCollapsed((v) => !v)}
            aria-label={collapsed ? "Expand timeline" : "Collapse timeline"}
          >
            {collapsed ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>
        </div>
      </div>

      {/* Multi-Track Scrollable Timeline */}
      {!collapsed && (
        <div style={{ overflowX: "auto", overflowY: "auto", maxHeight: 205, padding: "8px 12px" }}>
          <div style={{ width: `${timelineZoom * 100}%`, minWidth: "100%", position: "relative" }}>
            {/* Time Ruler & Scrubber */}
            <div
              data-testid="timeline-ruler"
              onClick={handleTimelineBarClick}
              style={{
                height: 18,
                position: "relative",
                borderBottom: "1px solid var(--border-subtle)",
                cursor: "pointer",
                marginBottom: 4,
              }}
            >
              {Array.from({ length: 6 }).map((_, idx) => {
                const t = (safeDur * idx) / 5;
                return (
                  <span
                    key={idx}
                    className="mono muted"
                    style={{
                      position: "absolute",
                      left: `${(idx / 5) * 100}%`,
                      transform: idx === 5 ? "translateX(-100%)" : idx > 0 ? "translateX(-50%)" : undefined,
                      fontSize: 10,
                    }}
                  >
                    {t.toFixed(1)}s
                  </span>
                );
              })}
            </div>

            {/* Playhead vertical line across all tracks */}
            <div
              style={{
                position: "absolute",
                top: 16,
                bottom: 0,
                left: `${playheadPct}%`,
                width: 2,
                background: "#f59e0b",
                pointerEvents: "none",
                zIndex: 12,
              }}
            />

            <div className="stack-xs" style={{ gap: 5 }}>
              {/* Track 1: Video Filmstrip */}
              <div className="row" style={{ gap: 8 }}>
                <div className="muted" style={{ width: 82, fontSize: 11, flexShrink: 0 }}>
                  Video
                </div>
                <div
                  onClick={handleTimelineBarClick}
                  style={{
                    flex: 1,
                    height: 30,
                    borderRadius: 5,
                    overflow: "hidden",
                    background: "#131b2c",
                    border: "1px solid #24324d",
                    display: "flex",
                    cursor: "pointer",
                    position: "relative",
                  }}
                >
                  {thumbnails.length > 0 ? (
                    thumbnails.map((src, i) => (
                      <img
                        key={i}
                        src={src}
                        alt=""
                        style={{ flex: 1, height: "100%", objectFit: "cover", minWidth: 0, opacity: 0.85 }}
                      />
                    ))
                  ) : (
                    <div
                      style={{
                        flex: 1,
                        background: "repeating-linear-gradient(90deg, #1b2840 0 28px, #162035 28px 56px)",
                        display: "flex",
                        alignItems: "center",
                        paddingLeft: 8,
                        fontSize: 10.5,
                        color: "var(--text-muted)",
                      }}
                    >
                      Source interval ({safeDur.toFixed(1)}s)
                    </div>
                  )}
                  {/* Show EditPlan cut gaps visually */}
                  {editPlan &&
                    editPlan.keepSegments.length > 0 &&
                    editPlan.keepSegments.map((seg, idx) => (
                      <div
                        key={idx}
                        title={`Keep: ${seg.startSeconds.toFixed(2)}s - ${seg.endSeconds.toFixed(2)}s`}
                        style={{
                          position: "absolute",
                          left: `${(seg.startSeconds / safeDur) * 100}%`,
                          width: `${((seg.endSeconds - seg.startSeconds) / safeDur) * 100}%`,
                          top: 0,
                          bottom: 0,
                          borderTop: "2px solid rgba(16, 185, 129, 0.7)",
                          pointerEvents: "none",
                        }}
                      />
                    ))}
                </div>
              </div>

              {/* Track 2: Original Audio Waveform */}
              <div className="row" style={{ gap: 8 }}>
                <div className="muted row" style={{ width: 82, fontSize: 11, flexShrink: 0, gap: 4 }}>
                  <Volume2 size={11} />
                  Audio
                </div>
                <div
                  onClick={handleTimelineBarClick}
                  style={{
                    flex: 1,
                    height: 26,
                    borderRadius: 5,
                    background: "#0f1e1a",
                    border: "1px solid #1e3a31",
                    display: "flex",
                    alignItems: "center",
                    padding: "0 2px",
                    gap: 1,
                    cursor: "pointer",
                  }}
                >
                  {(waveform.length > 0 ? waveform : Array.from({ length: 64 }, (_, i) => 0.2 + 0.15 * Math.sin(i * 0.6))).map(
                    (amp, idx) => (
                      <div
                        key={idx}
                        style={{
                          flex: 1,
                          height: `${Math.max(12, Math.min(95, amp * 100))}%`,
                          background: waveform.length > 0 ? "#10b981" : "#244d40",
                          borderRadius: 1,
                        }}
                      />
                    ),
                  )}
                </div>
              </div>

              {/* Track 3: Captions */}
              <div className="row" style={{ gap: 8 }}>
                <div className="muted" style={{ width: 82, fontSize: 11, flexShrink: 0 }}>
                  Captions
                </div>
                <div
                  style={{
                    flex: 1,
                    height: 32,
                    borderRadius: 5,
                    background: "#131722",
                    border: "1px solid var(--border-subtle)",
                    position: "relative",
                  }}
                >
                  {captionCues.map((cue, i) => {
                    const leftPct = (cue.startSeconds / safeDur) * 100;
                    const widthPct = Math.max(2, ((cue.endSeconds - cue.startSeconds) / safeDur) * 100);
                    const isSel = i === selectedCue;
                    return (
                      <div
                        key={i}
                        className="row"
                        style={{
                          position: "absolute",
                          top: 2,
                          left: `${leftPct}%`,
                          width: `${widthPct}%`,
                          height: 26,
                          gap: 0,
                          borderRadius: 4,
                          border: isSel ? "1px solid #a78bfa" : "1px solid #35476b",
                          background: isSel ? "#4c1d95" : "#233252",
                          overflow: "hidden",
                        }}
                      >
                        <button
                          type="button"
                          aria-label={`Resize start of caption ${i + 1}`}
                          onPointerDown={(e) => startCaptionDrag(e, i, "start")}
                          onPointerUp={(e) => finishCaptionDrag(e, i)}
                          style={{
                            width: 10,
                            height: "100%",
                            border: "none",
                            background: "rgba(0,0,0,0.28)",
                            cursor: "ew-resize",
                            padding: 0,
                            fontSize: 10,
                          }}
                        >
                          ‹
                        </button>
                        <button
                          type="button"
                          title={cue.text}
                          onPointerDown={(e) => startCaptionDrag(e, i, "move")}
                          onPointerUp={(e) => finishCaptionDrag(e, i)}
                          onClick={() => {
                            onSelectCue(i);
                            onScrub(cue.startSeconds);
                          }}
                          style={{
                            flex: 1,
                            minWidth: 0,
                            height: "100%",
                            border: "none",
                            background: "transparent",
                            fontSize: 11,
                            padding: "0 4px",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            cursor: "grab",
                            textAlign: "left",
                          }}
                        >
                          {cue.needsReview ? "⚠ " : ""}
                          {cue.text}
                        </button>
                        <button
                          type="button"
                          aria-label={`Resize end of caption ${i + 1}`}
                          onPointerDown={(e) => startCaptionDrag(e, i, "end")}
                          onPointerUp={(e) => finishCaptionDrag(e, i)}
                          style={{
                            width: 10,
                            height: "100%",
                            border: "none",
                            background: "rgba(0,0,0,0.28)",
                            cursor: "ew-resize",
                            padding: 0,
                            fontSize: 10,
                          }}
                        >
                          ›
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Track 4: Effects (Zooms & Speeds) */}
              <div className="row" style={{ gap: 8 }}>
                <div className="muted row" style={{ width: 82, fontSize: 11, flexShrink: 0, gap: 4 }}>
                  <Sparkles size={11} />
                  Effects
                </div>
                <div
                  aria-label="Editing effects track"
                  style={{
                    flex: 1,
                    height: 28,
                    borderRadius: 5,
                    background: "#131722",
                    border: "1px solid var(--border-subtle)",
                    position: "relative",
                  }}
                >
                  {editPlan?.zoomEvents.map((ev, i) => {
                    const leftPct = (ev.startSeconds / safeDur) * 100;
                    const widthPct = Math.max(3, ((ev.endSeconds - ev.startSeconds) / safeDur) * 100);
                    const isSel = selectedZoomIndex === i;
                    return (
                      <div
                        key={`z-${i}`}
                        className="row"
                        style={{
                          position: "absolute",
                          top: 2,
                          left: `${leftPct}%`,
                          width: `${widthPct}%`,
                          height: 22,
                          gap: 0,
                          borderRadius: 4,
                          border: isSel ? "1px solid #38bdf8" : "1px solid #2b4c6e",
                          background: isSel ? "#0369a1" : "#163554",
                          overflow: "hidden",
                        }}
                      >
                        <button
                          type="button"
                          aria-label={`Resize start of zoom ${i + 1}`}
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            const track = e.currentTarget.parentElement?.parentElement;
                            if (!track) return;
                            e.currentTarget.setPointerCapture?.(e.pointerId);
                            dragRef.current = { kind: "zoom", index: i, clientX: e.clientX, width: track.clientWidth, mode: "start" };
                          }}
                          onPointerUp={(e) => finishZoomDrag(e, i)}
                          style={{ width: 8, height: "100%", border: "none", background: "rgba(0,0,0,0.25)", cursor: "ew-resize", padding: 0, fontSize: 9 }}
                        >
                          ‹
                        </button>
                        <button
                          type="button"
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            const track = e.currentTarget.parentElement?.parentElement;
                            if (!track) return;
                            e.currentTarget.setPointerCapture?.(e.pointerId);
                            dragRef.current = { kind: "zoom", index: i, clientX: e.clientX, width: track.clientWidth, mode: "move" };
                          }}
                          onPointerUp={(e) => finishZoomDrag(e, i)}
                          onClick={() => {
                            onSelectZoom(i);
                            onScrub(ev.startSeconds);
                          }}
                          style={{
                            flex: 1,
                            minWidth: 0,
                            border: "none",
                            background: "transparent",
                            fontSize: 10.5,
                            padding: "0 4px",
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            cursor: "grab",
                          }}
                        >
                          {ev.target} zoom · {ev.scale.toFixed(2)}× ({ev.startSeconds.toFixed(2)}s)
                        </button>
                        <button
                          type="button"
                          aria-label={`Resize end of zoom ${i + 1}`}
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            const track = e.currentTarget.parentElement?.parentElement;
                            if (!track) return;
                            e.currentTarget.setPointerCapture?.(e.pointerId);
                            dragRef.current = { kind: "zoom", index: i, clientX: e.clientX, width: track.clientWidth, mode: "end" };
                          }}
                          onPointerUp={(e) => finishZoomDrag(e, i)}
                          style={{ width: 8, height: "100%", border: "none", background: "rgba(0,0,0,0.25)", cursor: "ew-resize", padding: 0, fontSize: 9 }}
                        >
                          ›
                        </button>
                      </div>
                    );
                  })}
                  {editPlan?.speedSegments.map((sp, i) => (
                    <div
                      key={`sp-${i}`}
                      title={`Speed ${sp.rate}x (${sp.startSeconds.toFixed(1)}s–${sp.endSeconds.toFixed(1)}s)`}
                      style={{
                        position: "absolute",
                        top: 2,
                        left: `${(sp.startSeconds / safeDur) * 100}%`,
                        width: `${Math.max(3, ((sp.endSeconds - sp.startSeconds) / safeDur) * 100)}%`,
                        height: 22,
                        borderRadius: 4,
                        background: "#4a2c11",
                        border: "1px solid #b45309",
                        fontSize: 10,
                        display: "flex",
                        alignItems: "center",
                        padding: "0 5px",
                      }}
                    >
                      <Scissors size={10} style={{ marginRight: 3 }} />
                      {sp.rate.toFixed(2)}×
                    </div>
                  ))}
                  {!editPlan && (
                    <span className="muted" style={{ fontSize: 10.5, paddingLeft: 8, lineHeight: "26px" }}>
                      Run AI Edit or add zoom events
                    </span>
                  )}
                </div>
              </div>

              {/* Track 5: Optional Music & SFX */}
              <div className="row" style={{ gap: 8 }}>
                <div className="muted row" style={{ width: 82, fontSize: 11, flexShrink: 0, gap: 4 }}>
                  <Music size={11} />
                  Music/SFX
                </div>
                <div
                  style={{
                    flex: 1,
                    height: 24,
                    borderRadius: 5,
                    background: "#131722",
                    border: "1px solid var(--border-subtle)",
                    position: "relative",
                    display: "flex",
                    alignItems: "center",
                  }}
                >
                  {editPlan?.audio.musicTrackPath && (
                    <div
                      style={{
                        position: "absolute",
                        inset: "2px 0",
                        borderRadius: 3,
                        background: "rgba(139, 92, 246, 0.25)",
                        border: "1px solid rgba(139, 92, 246, 0.45)",
                        fontSize: 10,
                        paddingLeft: 6,
                        lineHeight: "18px",
                      }}
                    >
                      Music Bed ({editPlan.audio.musicVolumeDb} dB)
                    </div>
                  )}
                  {editPlan?.sfxEvents?.map((sfx, i) => (
                    <div
                      key={`sfx-${i}`}
                      className="row"
                      style={{
                        position: "absolute",
                        left: `${(sfx.timeSeconds / safeDur) * 100}%`,
                        height: 18,
                        gap: 2,
                        borderRadius: 3,
                        border: "1px solid #a855f7",
                        background: "#3b1f5e",
                        padding: "0 4px",
                      }}
                    >
                      <button
                        type="button"
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          const track = e.currentTarget.parentElement?.parentElement;
                          if (!track) return;
                          e.currentTarget.setPointerCapture?.(e.pointerId);
                          dragRef.current = { kind: "sfx", index: i, clientX: e.clientX, width: track.clientWidth, mode: "move" };
                        }}
                        onPointerUp={(e) => finishSfxDrag(e, i)}
                        onClick={() => onScrub(sfx.timeSeconds)}
                        title={`${sfx.label} @ ${sfx.timeSeconds.toFixed(2)}s (${sfx.volumeDb} dB)`}
                        style={{
                          border: "none",
                          background: "transparent",
                          padding: 0,
                          fontSize: 10,
                          cursor: "grab",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {sfx.kind} · {sfx.timeSeconds.toFixed(1)}s
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove SFX ${i + 1}`}
                        title="Remove SFX marker"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (!editPlan) return;
                          onChangeEditPlan({
                            ...editPlan,
                            sfxEvents: (editPlan.sfxEvents ?? []).filter((_, idx) => idx !== i),
                          });
                        }}
                        style={{
                          border: "none",
                          background: "transparent",
                          color: "#fca5a5",
                          fontSize: 11,
                          lineHeight: 1,
                          padding: "0 2px",
                          cursor: "pointer",
                        }}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                  {!editPlan?.audio.musicTrackPath && !(editPlan?.sfxEvents?.length) && (
                    <span className="muted" style={{ fontSize: 10.5, paddingLeft: 8 }}>
                      Optional music/SFX markers appear here
                    </span>
                  )}
                  {editPlan && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ position: "absolute", right: 4, padding: "1px 6px", fontSize: 10 }}
                      onClick={() => {
                        const nextSfx: SfxEvent[] = [
                          ...(editPlan.sfxEvents ?? []),
                          {
                            timeSeconds: Number(clipTime.toFixed(2)),
                            kind: "whoosh",
                            label: "Transition Whoosh",
                            volumeDb: -18,
                            reason: "Manual timeline marker",
                          },
                        ];
                        onChangeEditPlan({ ...editPlan, sfxEvents: nextSfx });
                      }}
                    >
                      <Plus size={10} /> SFX
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
