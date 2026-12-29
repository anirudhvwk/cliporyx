"""Structured EditPlan validator, limiter, timeline splicer, and FFmpeg effects compiler."""

from __future__ import annotations

import math
from dataclasses import dataclass
from pathlib import Path

from osc_contracts import (
    AudioTreatmentSpec,
    CaptionCue,
    ColorGradeSpec,
    CreatorPreset,
    EditPlan,
    EditingIntensity,
    KeepSegment,
    NormalizedRect,
    SfxEvent,
    SpeedSegment,
    ZoomEvent,
)

from .hud_protection import protect_zoom_events_against_hud

INTENSITY_RULES: dict[EditingIntensity, dict[str, float | int]] = {
    "restrained": {
        "max_zooms": 2,
        "min_cooldown_s": 8.0,
        "max_scale": 1.12,
        "max_speed_segments": 1,
        "silence_cut_min_s": 1.6,
    },
    "balanced": {
        "max_zooms": 4,
        "min_cooldown_s": 5.0,
        "max_scale": 1.22,
        "max_speed_segments": 2,
        "silence_cut_min_s": 1.1,
    },
    "energetic": {
        "max_zooms": 7,
        "min_cooldown_s": 3.0,
        "max_scale": 1.32,
        "max_speed_segments": 4,
        "silence_cut_min_s": 0.75,
    },
}


def clamp_anchor_away_from_edges(x: float, y: float, min_bound: float = 0.15, max_bound: float = 0.85) -> tuple[float, float]:
    """Keep zoom anchors inside safe gameplay action bounds away from extreme edges."""
    return (round(max(min_bound, min(max_bound, float(x))), 4), round(max(min_bound, min(max_bound, float(y))), 4))


def sanitize_edit_plan(
    plan: EditPlan,
    clip_duration_seconds: float,
    preset: CreatorPreset | None = None,
) -> EditPlan:
    """Enforce intensity density limits, cooldowns, valid bounds, and timeline ordering."""
    rules = INTENSITY_RULES[plan.intensity]
    max_zooms = int(rules["max_zooms"])
    cooldown = float(rules["min_cooldown_s"])
    max_scale = float(rules["max_scale"])
    max_speeds = int(rules["max_speed_segments"])

    dur = max(0.1, float(clip_duration_seconds))

    # 1. Keep segments: clamp to [0, dur], sort, drop tiny slivers (<0.35s) & overlaps
    cleaned_keeps: list[KeepSegment] = []
    for seg in sorted(plan.keep_segments, key=lambda s: (s.start_seconds, s.end_seconds)):
        s0 = max(0.0, min(dur - 0.1, float(seg.start_seconds)))
        e0 = max(s0 + 0.1, min(dur, float(seg.end_seconds)))
        if cleaned_keeps and s0 < cleaned_keeps[-1].end_seconds:
            s0 = cleaned_keeps[-1].end_seconds
        if e0 - s0 >= 0.35:
            cleaned_keeps.append(
                KeepSegment(
                    start_seconds=round(s0, 3),
                    end_seconds=round(e0, 3),
                    reason=seg.reason,
                    transition_out=seg.transition_out,
                    transition_duration_seconds=min(0.45, max(0.0, seg.transition_duration_seconds)),
                    confidence=seg.confidence,
                )
            )
    if not cleaned_keeps:
        cleaned_keeps = [KeepSegment(start_seconds=0.0, end_seconds=round(dur, 3), reason="full_interval")]

    # Compute effective output timeline duration after keep_segments cuts
    out_dur = sum(seg.end_seconds - seg.start_seconds for seg in cleaned_keeps)

    # 2. Zoom events: enforce cooldowns, HUD-safe anchor bounds, and facecam availability
    facecam_enabled = preset.facecam.enabled if preset is not None else True
    has_hud_regions = bool(plan.protected_hud_regions)
    cleaned_zooms: list[ZoomEvent] = []
    last_end_by_target: dict[str, float] = {}
    for ze in sorted(plan.zoom_events, key=lambda z: z.start_seconds):
        if len(cleaned_zooms) >= max_zooms:
            break
        target = ze.target
        if target == "facecam" and not facecam_enabled:
            target = "gameplay"
        s0 = max(0.0, min(out_dur - 0.3, float(ze.start_seconds)))
        e0 = min(out_dur, max(s0 + 0.4, float(ze.end_seconds)))
        if e0 - s0 < 0.4:
            continue
        prev_end = last_end_by_target.get(target, -999.0)
        if s0 < prev_end + cooldown:
            continue
        ax, ay = clamp_anchor_away_from_edges(
            ze.anchor_x,
            ze.anchor_y,
            min_bound=0.10 if has_hud_regions else 0.20,
            max_bound=0.90 if has_hud_regions else 0.80,
        )
        sc = round(max(1.02, min(max_scale, float(ze.scale))), 3)
        cleaned_zooms.append(
            ZoomEvent(
                start_seconds=round(s0, 3),
                end_seconds=round(e0, 3),
                target=target,
                scale=sc,
                anchor_x=ax,
                anchor_y=ay,
                easing=ze.easing,
                reason=ze.reason,
                confidence=ze.confidence,
                evidence=ze.evidence,
            )
        )
        last_end_by_target[target] = e0

    # Apply dynamic gameplay HUD protection on cleaned gameplay zooms
    rec = plan.recommendation.model_copy(deep=True)
    if plan.protected_hud_regions and cleaned_zooms:
        gp_crop = preset.gameplay.source_box if preset is not None else None
        fc_box = preset.facecam.source_box if (preset is not None and preset.facecam.enabled) else None
        hud_decision = protect_zoom_events_against_hud(
            cleaned_zooms,
            plan.protected_hud_regions,
            gameplay_crop_norm=gp_crop,
            facecam_box_in_source=fc_box,
        )
        cleaned_zooms = hud_decision.kept_zooms
        if hud_decision.adjusted_count > 0 or hud_decision.rejected_count > 0:
            rec.hud_protection_applied = True
            rec.hud_protection_notes = "; ".join(hud_decision.notes)

    # 3. Speed segments: clamp rates, reject overlaps & keep synced
    cleaned_speeds: list[SpeedSegment] = []
    for sp in sorted(plan.speed_segments, key=lambda x: x.start_seconds):
        if len(cleaned_speeds) >= max_speeds:
            break
        s0 = max(0.0, min(out_dur - 0.2, float(sp.start_seconds)))
        e0 = min(out_dur, max(s0 + 0.4, float(sp.end_seconds)))
        if cleaned_speeds and s0 < cleaned_speeds[-1].end_seconds:
            continue
        if e0 - s0 < 0.4 or abs(sp.rate - 1.0) < 0.04:
            continue
        rate = round(max(0.75, min(1.35, float(sp.rate))), 3)
        cleaned_speeds.append(
            SpeedSegment(start_seconds=round(s0, 3), end_seconds=round(e0, 3), rate=rate, reason=sp.reason)
        )

    cleaned_sfx: list[SfxEvent] = []
    for sfx in sorted(plan.sfx_events, key=lambda x: x.time_seconds):
        if 0.0 <= sfx.time_seconds <= out_dur:
            cleaned_sfx.append(sfx)

    return EditPlan(
        policy_version=plan.policy_version,
        policy_evidence=list(plan.policy_evidence),
        source_attribution=plan.source_attribution,
        user_overrides=list(plan.user_overrides),
        intensity=plan.intensity,
        reaction_background=plan.reaction_background,
        remove_dead_space=plan.remove_dead_space,
        keep_segments=cleaned_keeps,
        zoom_events=cleaned_zooms,
        speed_segments=cleaned_speeds,
        protected_hud_regions=list(plan.protected_hud_regions),
        sfx_events=cleaned_sfx,
        color_grade=plan.color_grade,
        audio=plan.audio,
        recommendation=rec,
    )


def build_zoom_crop_expression(
    base_w: int,
    base_h: int,
    events: list[ZoomEvent],
) -> str | None:
    """Compile smooth animated FFmpeg scale(eval=frame)+crop zoom expression for ZoomEvents."""
    if not events:
        return None
    terms: list[str] = []
    ax_num_terms: list[str] = ["0.5"]
    ay_num_terms: list[str] = ["0.5"]
    for ev in events:
        dur = max(0.25, ev.end_seconds - ev.start_seconds)
        delta = ev.scale - 1.0
        env = f"between(t,{ev.start_seconds:.3f},{ev.end_seconds:.3f})*(0.5*(1-cos(2*PI*(t-{ev.start_seconds:.3f})/{dur:.3f})))"
        terms.append(f"{delta:.4f}*{env}")
        ax_num_terms.append(f"+({ev.anchor_x - 0.5:.4f})*between(t,{ev.start_seconds:.3f},{ev.end_seconds:.3f})")
        ay_num_terms.append(f"+({ev.anchor_y - 0.5:.4f})*between(t,{ev.start_seconds:.3f},{ev.end_seconds:.3f})")

    zoom_expr = "1+" + "+".join(terms)
    ax_expr = "min(0.85,max(0.15," + "".join(ax_num_terms) + "))"
    ay_expr = "min(0.85,max(0.15," + "".join(ay_num_terms) + "))"

    sw_expr = f"max({base_w},trunc(({base_w}*({zoom_expr}))/2)*2)"
    sh_expr = f"max({base_h},trunc(({base_h}*({zoom_expr}))/2)*2)"
    cx_expr = f"max(0,min(iw-{base_w},(iw-{base_w})*({ax_expr})))"
    cy_expr = f"max(0,min(ih-{base_h},(ih-{base_h})*({ay_expr})))"
    return (
        f"scale=w='{sw_expr}':h='{sh_expr}':eval=frame:flags=bilinear,"
        f"crop=w={base_w}:h={base_h}:x='{cx_expr}':y='{cy_expr}'"
    )


def build_atempo_chain(rate: float) -> str:
    """Return FFmpeg-safe chained atempo filters supporting [0.5, 2.0+] rates cleanly."""
    r = max(0.5, min(2.0, float(rate)))
    return f"atempo={r:.4f}"


def color_grade_filter(grade: ColorGradeSpec) -> str | None:
    if not grade.enabled:
        return None
    if (
        abs(grade.brightness) < 1e-4
        and abs(grade.contrast - 1.0) < 1e-4
        and abs(grade.saturation - 1.0) < 1e-4
        and abs(grade.gamma - 1.0) < 1e-4
    ):
        return None
    return (
        f"eq=brightness={grade.brightness:.3f}:contrast={grade.contrast:.3f}:"
        f"saturation={grade.saturation:.3f}:gamma={grade.gamma:.3f}"
    )


def apply_emphasis_to_cues(
    cues: list[CaptionCue],
    emphasis_by_cue: dict[str, list[int]],
) -> list[CaptionCue]:
    """Attach semantic emphasis word indices cleanly without altering underlying spoken text."""
    out: list[CaptionCue] = []
    for idx, cue in enumerate(cues):
        copy_cue = cue.model_copy(deep=True)
        indices = emphasis_by_cue.get(str(idx))
        if indices is not None and not copy_cue.emphasis_words:
            tok_len = len(copy_cue.text.split())
            copy_cue.emphasis_words = [i for i in indices if 0 <= i < tok_len]
        out.append(copy_cue)
    return out


def compute_silence_keep_segments(
    audio_rms_envelope: list[tuple[float, float]],
    clip_duration_seconds: float,
    min_silence_seconds: float = 1.1,
    cues: list[CaptionCue] | None = None,
) -> list[KeepSegment]:
    """Cut long dead-air spans from an audio RMS profile while never interrupting spoken cues."""
    if not audio_rms_envelope or clip_duration_seconds <= 1.5:
        return [KeepSegment(start_seconds=0.0, end_seconds=round(clip_duration_seconds, 3), reason="full_interval")]

    vals = [v for _, v in audio_rms_envelope]
    peak = max(vals) if vals else 0.0
    if peak <= 1e-6:
        return [KeepSegment(start_seconds=0.0, end_seconds=round(clip_duration_seconds, 3), reason="no_audio_energy")]

    thresh = max(peak * 0.14, sorted(vals)[max(0, int(len(vals) * 0.18))] * 0.85)
    silent_runs: list[tuple[float, float]] = []
    run_start: float | None = None
    cue_list = cues or []

    def _overlaps_speech(t_val: float) -> bool:
        return any((c.start_seconds - 0.12) <= t_val <= (c.end_seconds + 0.12) for c in cue_list)

    for t, rms in audio_rms_envelope:
        if rms <= thresh and not _overlaps_speech(t):
            if run_start is None:
                run_start = t
        else:
            if run_start is not None:
                if t - run_start >= min_silence_seconds:
                    silent_runs.append((run_start + 0.15, t - 0.15))
                run_start = None
    if run_start is not None and clip_duration_seconds - run_start >= min_silence_seconds:
        silent_runs.append((run_start + 0.15, clip_duration_seconds))

    if not silent_runs:
        return [KeepSegment(start_seconds=0.0, end_seconds=round(clip_duration_seconds, 3), reason="continuous_action")]

    keeps: list[KeepSegment] = []
    cursor = 0.0
    for s0, s1 in silent_runs:
        if s0 > cursor + 0.4:
            keeps.append(
                KeepSegment(
                    start_seconds=round(cursor, 3),
                    end_seconds=round(s0, 3),
                    reason="active_segment",
                    transition_out="fade" if s0 < clip_duration_seconds - 0.2 else "none",
                    transition_duration_seconds=0.18 if s0 < clip_duration_seconds - 0.2 else 0.0,
                )
            )
        cursor = max(cursor, s1)
    if clip_duration_seconds - cursor >= 0.4:
        keeps.append(KeepSegment(start_seconds=round(cursor, 3), end_seconds=round(clip_duration_seconds, 3), reason="active_segment"))

    return keeps or [KeepSegment(start_seconds=0.0, end_seconds=round(clip_duration_seconds, 3), reason="full_interval")]
