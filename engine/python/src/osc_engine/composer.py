"""Deterministic FFmpeg filtergraph builder for proportion-preserving vertical compositions."""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, Literal

from osc_contracts import (
    ClipJobSpec,
    ContentFitMode,
    FacecamSpec,
    GameplaySpec,
    MediaProbeResult,
    NormalizedRect,
    Resolution,
)

from .captions import (
    build_ass_subtitles,
    escape_ffmpeg_filter_path,
    needs_advanced_caption_renderer,
    resolve_caption_vertical_pos,
)
from .captions_advanced import compile_advanced_caption_overlays
from .edit_plan import (
    apply_emphasis_to_cues,
    build_atempo_chain,
    build_zoom_crop_expression,
    color_grade_filter,
    sanitize_edit_plan,
)
from .overlays import (
    create_credit_panel_png,
    create_card_shadow,
    create_rounded_border_png,
    create_rounded_rect_mask_png,
    even_int,
    round_half_to_even,
)


@dataclass(frozen=True)
class FacecamGeometry:
    src_x: int
    src_y: int
    src_w: int
    src_h: int
    fit_src_x: int
    fit_src_y: int
    fit_src_w: int
    fit_src_h: int
    dst_x: int
    dst_y: int
    dst_w: int
    dst_h: int
    fit_dst_x: int
    fit_dst_y: int
    fit_dst_w: int
    fit_dst_h: int


@dataclass(frozen=True)
class GameplayGeometry:
    src_x: int
    src_y: int
    src_w: int
    src_h: int
    fit_src_x: int
    fit_src_y: int
    fit_src_w: int
    fit_src_h: int
    dst_x: int
    dst_y: int
    dst_w: int
    dst_h: int
    fit_dst_x: int
    fit_dst_y: int
    fit_dst_w: int
    fit_dst_h: int
    fit_mode_used: ContentFitMode


@dataclass(frozen=True)
class FilterGraphPlan:
    input_args: list[str]
    filter_complex: str
    video_map: str
    audio_map: str
    clip_duration_seconds: float
    target_fps: int
    expected_width: int
    expected_height: int
    temp_files: list[Path]
    layout_plan: dict[str, Any] = field(default_factory=dict)


def _resolve_rect_pixels(
    rect: NormalizedRect,
    ref_w: int,
    ref_h: int,
) -> tuple[int, int, int, int]:
    safe_ref_w = max(4, round_half_to_even(ref_w))
    safe_ref_h = max(4, round_half_to_even(ref_h))
    x = max(0, min(safe_ref_w - 2, round_half_to_even(rect.x * safe_ref_w)))
    y = max(0, min(safe_ref_h - 2, round_half_to_even(rect.y * safe_ref_h)))
    w = even_int(rect.width * safe_ref_w)
    h = even_int(rect.height * safe_ref_h)
    w = min(w, safe_ref_w - x if (safe_ref_w - x) % 2 == 0 else safe_ref_w - x - 1)
    h = min(h, safe_ref_h - y if (safe_ref_h - y) % 2 == 0 else safe_ref_h - y - 1)
    return x, y, max(2, w), max(2, h)


def _resolve_aspect_preserving_fit(
    src_x: int,
    src_y: int,
    src_w: int,
    src_h: int,
    dst_w: int,
    dst_h: int,
    content_fit: ContentFitMode,
    focus_x: float = 0.5,
    focus_y: float = 0.5,
) -> tuple[int, int, int, int, int, int, int, int]:
    """Compute (fit_src_x/y/w/h, fit_dst_x/y/w/h) preserving source aspect ratio without stretching."""
    safe_sw = max(2, src_w)
    safe_sh = max(2, src_h)
    safe_dw = max(2, dst_w)
    safe_dh = max(2, dst_h)
    src_ratio = safe_sw / safe_sh
    dst_ratio = safe_dw / safe_dh

    if content_fit == "contain":
        if src_ratio > dst_ratio:
            fit_dw = safe_dw
            fit_dh = min(safe_dh, even_int(safe_dw / src_ratio))
        else:
            fit_dh = safe_dh
            fit_dw = min(safe_dw, even_int(safe_dh * src_ratio))
        fit_dx = max(0, (safe_dw - fit_dw) // 2)
        fit_dy = max(0, (safe_dh - fit_dh) // 2)
        return src_x, src_y, safe_sw, safe_sh, fit_dx, fit_dy, fit_dw, fit_dh

    # "cover": center/focus crop source rectangle to target aspect ratio before scaling
    fit_sw = safe_sw
    fit_sh = safe_sh
    fit_sx = src_x
    fit_sy = src_y
    if abs(src_ratio - dst_ratio) > 1e-3:
        if src_ratio > dst_ratio:
            fit_sw = min(safe_sw, even_int(safe_sh * dst_ratio))
            slack_x = max(0, safe_sw - fit_sw)
            fit_sx = src_x + round_half_to_even(slack_x * max(0.0, min(1.0, focus_x)))
        else:
            fit_sh = min(safe_sh, even_int(safe_sw / dst_ratio))
            slack_y = max(0, safe_sh - fit_sh)
            fit_sy = src_y + round_half_to_even(slack_y * max(0.0, min(1.0, focus_y)))

    return fit_sx, fit_sy, max(2, fit_sw), max(2, fit_sh), 0, 0, safe_dw, safe_dh


def compute_facecam_geometry(
    facecam: FacecamSpec,
    src_w: int,
    src_h: int,
    canvas_w: int,
    canvas_h: int,
    gameplay_geom: GameplayGeometry | None = None,
) -> FacecamGeometry:
    """Resolve normalized source/target facecam boxes into proportion-preserving even pixels."""
    safe_src_w = max(4, round_half_to_even(src_w))
    safe_src_h = max(4, round_half_to_even(src_h))
    safe_cw = even_int(canvas_w or 1080, minimum=128)
    safe_ch = even_int(canvas_h or 1920, minimum=128)

    src_rect = facecam.source_box or NormalizedRect(x=0.72, y=0.04, width=0.24, height=0.24)
    sx, sy, sw, sh = _resolve_rect_pixels(src_rect, safe_src_w, safe_src_h)

    dst_w = even_int(min(facecam.target_box.width * safe_cw, safe_cw))
    if facecam.aspect_ratio == "16:9":
        raw_h = dst_w * 9.0 / 16.0
    elif facecam.aspect_ratio == "4:3":
        raw_h = dst_w * 3.0 / 4.0
    elif facecam.aspect_ratio == "1:1":
        raw_h = float(dst_w)
    elif facecam.aspect_ratio == "source":
        raw_h = dst_w * (sh / max(1, sw))
    else:
        raw_h = facecam.target_box.height * safe_ch
    dst_h = even_int(min(raw_h, safe_ch - 2))

    if facecam.anchor_to_gameplay and gameplay_geom is not None:
        gx0 = gameplay_geom.dst_x + gameplay_geom.fit_dst_x
        gy0 = gameplay_geom.dst_y + gameplay_geom.fit_dst_y
        gw = gameplay_geom.fit_dst_w
        mr = 24 if facecam.margin_right_px is None else max(0, int(facecam.margin_right_px))
        mt = 22 if facecam.margin_top_px is None else max(0, int(facecam.margin_top_px))
        dst_x = max(0, min(safe_cw - dst_w, gx0 + gw - mr - dst_w))
        dst_y = max(0, min(safe_ch - dst_h, gy0 + mt))
    else:
        dst_x = max(0, min(safe_cw - 2, round_half_to_even(facecam.target_box.x * safe_cw)))
        dst_y = max(0, min(safe_ch - 2, round_half_to_even(facecam.target_box.y * safe_ch)))
        dst_w = even_int(min(facecam.target_box.width * safe_cw, safe_cw - dst_x))
        dst_h = even_int(min(raw_h, safe_ch - dst_y))

    fsx, fsy, fsw, fsh, fdx, fdy, fdw, fdh = _resolve_aspect_preserving_fit(
        sx, sy, sw, sh, dst_w, dst_h, facecam.content_fit, 0.5, 0.5
    )

    return FacecamGeometry(
        src_x=sx,
        src_y=sy,
        src_w=sw,
        src_h=sh,
        fit_src_x=fsx,
        fit_src_y=fsy,
        fit_src_w=fsw,
        fit_src_h=fsh,
        dst_x=dst_x,
        dst_y=dst_y,
        dst_w=dst_w,
        dst_h=dst_h,
        fit_dst_x=fdx,
        fit_dst_y=fdy,
        fit_dst_w=fdw,
        fit_dst_h=fdh,
    )


def compute_gameplay_geometry(
    gameplay: GameplaySpec,
    src_w: int,
    src_h: int,
    canvas_w: int,
    canvas_h: int,
) -> GameplayGeometry:
    """Resolve gameplay source/target boxes into proportion-preserving even pixel coordinates."""
    safe_src_w = max(4, round_half_to_even(src_w))
    safe_src_h = max(4, round_half_to_even(src_h))
    safe_cw = even_int(canvas_w or 1080, minimum=128)
    safe_ch = even_int(canvas_h or 1920, minimum=128)

    gp_src_rect = gameplay.source_box or NormalizedRect(x=0.0, y=0.0, width=1.0, height=1.0)
    sx, sy, sw, sh = _resolve_rect_pixels(gp_src_rect, safe_src_w, safe_src_h)

    gp_dst_rect = gameplay.target_box or NormalizedRect(x=0.0, y=0.0, width=1.0, height=1.0)
    dx, dy, dw, dh = _resolve_rect_pixels(gp_dst_rect, safe_cw, safe_ch)

    fit_used: ContentFitMode = (
        gameplay.content_fit
        if gameplay.content_fit is not None
        else ("cover" if gameplay.fit_mode == "fill-crop" else "contain")
    )
    fsx, fsy, fsw, fsh, fdx, fdy, fdw, fdh = _resolve_aspect_preserving_fit(
        sx, sy, sw, sh, dw, dh, fit_used, gameplay.focus_x, gameplay.focus_y
    )
    zoom = max(1.0, min(2.5, float(getattr(gameplay, "zoom", 1.0) or 1.0)))
    if zoom > 1.001:
        zw = even_int(max(16, fsw / zoom), minimum=16)
        zh = even_int(max(16, fsh / zoom), minimum=16)
        fsx = fsx + round_half_to_even(max(0, fsw - zw) * max(0.0, min(1.0, gameplay.focus_x)))
        fsy = fsy + round_half_to_even(max(0, fsh - zh) * max(0.0, min(1.0, gameplay.focus_y)))
        fsw, fsh = zw, zh

    return GameplayGeometry(
        src_x=sx,
        src_y=sy,
        src_w=sw,
        src_h=sh,
        fit_src_x=fsx,
        fit_src_y=fsy,
        fit_src_w=fsw,
        fit_src_h=fsh,
        dst_x=dx,
        dst_y=dy,
        dst_w=dw,
        dst_h=dh,
        fit_dst_x=fdx,
        fit_dst_y=fdy,
        fit_dst_w=fdw,
        fit_dst_h=fdh,
        fit_mode_used=fit_used,
    )


def resolve_webcam_exclusion(
    geometry: GameplayGeometry,
    gameplay: GameplaySpec,
    facecam: FacecamSpec,
    src_w: int,
    src_h: int,
) -> tuple[GameplayGeometry, dict[str, Any] | None]:
    """Keep a stable shot crop and reserve a small guard around the confirmed camera box."""
    if not facecam.enabled or facecam.source_box is None:
        return geometry, None
    x, y, w, h = geometry.fit_src_x, geometry.fit_src_y, geometry.fit_src_w, geometry.fit_src_h
    cx, cy, cw, ch = _resolve_rect_pixels(facecam.source_box, src_w, src_h)
    guard = even_int(src_w * 0.004, minimum=4)
    left, top = max(0, cx - guard), max(0, cy - guard)
    right, bottom = min(src_w, cx + cw + guard), min(src_h, cy + ch + guard)

    def intersection(px: int, py: int, box: tuple[int, int, int, int]) -> int:
        l, t, r, b = box
        return max(0, min(px + w, r) - max(px, l)) * max(0, min(py + h, b) - max(py, t))

    camera = (cx, cy, cx + cw, cy + ch)
    padded = (left, top, right, bottom)
    ox, oy = x, y
    reason = "clear"
    if intersection(x, y, padded):
        reason = "manual gameplay crop" if gameplay.source_box is not None else "no safe translation"
        if gameplay.fit_mode == "blurred-gameplay":
            reason = "background can retain webcam"
        elif gameplay.source_box is None and not gameplay.erase_source_webcam:
            candidates = [
                ((left - w) // 2 * 2, y), ((right + 1) // 2 * 2, y),
                (x, (top - h) // 2 * 2), (x, (bottom + 1) // 2 * 2),
            ]
            # Keep the original central action region and bound the framing change.
            safe = [
                (px, py) for px, py in candidates
                if 0 <= px <= src_w - w and 0 <= py <= src_h - h
                and abs(px - x) <= min(src_w * 0.08, w * 0.15)
                and abs(py - y) <= min(src_h * 0.08, h * 0.15)
                and not intersection(px, py, padded)
            ]
            if safe:
                x, y = min(safe, key=lambda p: (abs(p[0] - ox) + abs(p[1] - oy), p[1], p[0]))
                reason = "minimum bounded translation"
    if gameplay.fit_mode == "blurred-gameplay":
        reason = "background can retain webcam"
    report = {
        "originalCrop": [ox, oy, w, h],
        "cameraRect": [cx, cy, cw, ch],
        "guardPx": guard,
        "originalOverlapPx": intersection(ox, oy, camera),
        "originalOverlapPercent": round(100 * intersection(ox, oy, camera) / (cw * ch), 3),
        "correctedCrop": [x, y, w, h],
        "correctedOverlapPx": intersection(x, y, camera),
        "correctedOverlapPercent": round(100 * intersection(x, y, camera) / (cw * ch), 3),
        "correctedGuardOverlapPx": intersection(x, y, padded),
        "dimensionChange": [0, 0],
        "hudEvidence": "bounded translation retains central region; HUD needs visual review",
        "reason": reason,
        "manualReview": bool(intersection(x, y, padded)) or gameplay.fit_mode == "blurred-gameplay",
    }
    return replace(geometry, fit_src_x=x, fit_src_y=y), report


def _ff_color(hex_color: str) -> str:
    raw = hex_color.lstrip("#")
    return "0x" + raw[:6]


def _compute_delogo_rect(
    facecam: FacecamSpec,
    src_w: int,
    src_h: int,
    margin_px: int,
) -> tuple[int, int, int, int] | None:
    """Compute border-aware FFmpeg delogo rectangle clamped >= 1 px inside source bounds."""
    if not facecam.enabled or src_w < 16 or src_h < 16:
        return None
    src_rect = facecam.source_box or NormalizedRect(x=0.72, y=0.04, width=0.24, height=0.24)
    rx, ry, rw, rh = _resolve_rect_pixels(src_rect, src_w, src_h)
    pad = max(2, int(margin_px))
    x0 = max(1, rx - pad)
    y0 = max(1, ry - pad)
    x1 = min(src_w - 1, rx + rw + pad)
    y1 = min(src_h - 1, ry + rh + pad)
    if x1 - x0 < 8 or y1 - y0 < 8:
        return None
    return x0, y0, x1 - x0, y1 - y0


def build_render_plan(
    spec: ClipJobSpec,
    probe: MediaProbeResult,
    work_dir: Path,
    fast_blur_downscale: bool = True,
) -> FilterGraphPlan:
    """Compile ClipJobSpec + probed media info into a complete FFmpeg FilterGraphPlan."""
    work_dir.mkdir(parents=True, exist_ok=True)
    if not probe.has_video or not probe.video_streams:
        raise ValueError(f"Input file '{spec.input_path}' contains no usable video stream")

    primary_v = probe.video_streams[0]
    src_w = primary_v.width
    src_h = primary_v.height

    start = spec.start_seconds
    if start >= probe.duration_seconds and probe.duration_seconds > 0:
        raise ValueError(
            f"startSeconds ({start}) must be less than input duration ({probe.duration_seconds})"
        )

    raw_end = spec.end_seconds if spec.end_seconds is not None else probe.duration_seconds
    if probe.duration_seconds > 0:
        raw_end = min(raw_end, probe.duration_seconds)
    clip_duration = raw_end - start
    if clip_duration <= 0.05:
        raise ValueError(f"Clip duration must be positive (got {clip_duration:.3f}s)")

    canvas_w = even_int(spec.preset.output_resolution.width, minimum=128)
    canvas_h = even_int(spec.preset.output_resolution.height, minimum=128)
    fps = spec.preset.target_fps

    # Two-stage seeking: fast pre-seek before input, frame-accurate filter trim after.
    pre_seek = max(0.0, start - 2.0) if start > 2.0 else 0.0
    trim_start = round(start - pre_seek, 4)
    trim_end = round(trim_start + clip_duration, 4)

    input_args: list[str] = []
    if pre_seek > 0.0:
        input_args.extend(["-ss", f"{pre_seek:.4f}"])
    input_args.extend(["-i", str(Path(spec.input_path).resolve())])
    next_input_idx = 1

    filters: list[str] = []
    temp_files: list[Path] = []

    # Pre-normalize timeline (supports EditPlan jump cuts, silence removal, keyframe fades & synchronized speed shifts).
    sanitized_plan = (
        sanitize_edit_plan(spec.edit_plan, clip_duration_seconds=clip_duration, preset=spec.preset)
        if spec.edit_plan is not None
        else None
    )
    gp_zoom_expr = (
        build_zoom_crop_expression(
            0, 0, []  # computed below once gp_geom dimensions are known
        )
        if False
        else None
    )

    sample_rate = spec.encoding.audio_sample_rate_hz
    effective_cues = (
        apply_emphasis_to_cues(spec.caption_cues, sanitized_plan.recommendation.emphasis_word_indices_by_cue)
        if sanitized_plan is not None and sanitized_plan.recommendation.emphasis_word_indices_by_cue
        else spec.caption_cues
    )

    has_multi_segments = bool(
        sanitized_plan is not None
        and (
            len(sanitized_plan.keep_segments) > 1
            or (
                len(sanitized_plan.keep_segments) == 1
                and (
                    sanitized_plan.keep_segments[0].start_seconds > 0.05
                    or sanitized_plan.keep_segments[0].end_seconds < clip_duration - 0.05
                )
            )
            or len(sanitized_plan.speed_segments) > 0
        )
    )

    out_clip_duration = clip_duration
    audio_ready_label = "[a_base]"

    if not has_multi_segments:
        base_split = ",split=2[v_src][v_cam_src]" if spec.preset.facecam.enabled else "[v_src]"
        filters.append(
            f"[0:v]trim=start={trim_start}:end={trim_end},setpts=PTS-STARTPTS,"
            f"fps={fps},setsar=1,format=rgba{base_split}"
        )
        if probe.has_audio:
            filters.append(
                f"[0:a]atrim=start={trim_start}:end={trim_end},asetpts=PTS-STARTPTS,"
                f"aresample={sample_rate},aformat=channel_layouts=stereo{audio_ready_label}"
            )
        else:
            filters.append(
                f"anullsrc=channel_layout=stereo:sample_rate={sample_rate},"
                f"atrim=duration={clip_duration:.4f}{audio_ready_label}"
            )
    else:
        assert sanitized_plan is not None
        # Build piecewise video+audio timeline segments honoring keep_segments & speed_segments with A/V sync
        raw_keeps = sanitized_plan.keep_segments
        speed_map = { (sp.start_seconds, sp.end_seconds): sp.rate for sp in sanitized_plan.speed_segments }
        filters.append(
            f"[0:v]trim=start={trim_start}:end={trim_end},setpts=PTS-STARTPTS,"
            f"fps={fps},setsar=1,format=rgba[v_full]"
        )
        if probe.has_audio:
            filters.append(
                f"[0:a]atrim=start={trim_start}:end={trim_end},asetpts=PTS-STARTPTS,"
                f"aresample={sample_rate},aformat=channel_layouts=stereo[a_full]"
            )
        else:
            filters.append(
                f"anullsrc=channel_layout=stereo:sample_rate={sample_rate},"
                f"atrim=duration={clip_duration:.4f}[a_full]"
            )

        # Build fine piecewise cuts splitting keep_segments at any overlapping speed_segment boundaries
        pieces: list[tuple[float, float, float, str, float]] = []
        for seg in raw_keeps:
            cuts = {seg.start_seconds, seg.end_seconds}
            for sp in sanitized_plan.speed_segments:
                if seg.start_seconds < sp.start_seconds < seg.end_seconds:
                    cuts.add(sp.start_seconds)
                if seg.start_seconds < sp.end_seconds < seg.end_seconds:
                    cuts.add(sp.end_seconds)
            ordered = sorted(cuts)
            for idx_p in range(len(ordered) - 1):
                ps, pe = ordered[idx_p], ordered[idx_p + 1]
                if pe - ps < 0.08:
                    continue
                mid = (ps + pe) * 0.5
                rate = 1.0
                for sp in sanitized_plan.speed_segments:
                    if sp.start_seconds <= mid <= sp.end_seconds:
                        rate = sp.rate
                        break
                t_out = seg.transition_out if idx_p == len(ordered) - 2 else "none"
                t_dur = seg.transition_duration_seconds if t_out != "none" else 0.0
                pieces.append((ps, pe, rate, t_out, t_dur))

        n_p = len(pieces)
        v_split_labels = "".join(f"[v_p_in_{i}]" for i in range(n_p))
        a_split_labels = "".join(f"[a_p_in_{i}]" for i in range(n_p))
        if n_p > 1:
            filters.append(f"[v_full]split={n_p}{v_split_labels}")
            filters.append(f"[a_full]asplit={n_p}{a_split_labels}")
        else:
            filters.append("[v_full]null[v_p_in_0]")
            filters.append("[a_full]anull[a_p_in_0]")

        concat_inputs: list[str] = []
        total_edited_dur = 0.0
        for i, (ps, pe, rate, t_out, t_dur) in enumerate(pieces):
            seg_dur = (pe - ps) / rate
            total_edited_dur += seg_dur
            vf_ops = [f"trim=start={ps:.4f}:end={pe:.4f}", "setpts=PTS-STARTPTS"]
            af_ops = [f"atrim=start={ps:.4f}:end={pe:.4f}", "asetpts=PTS-STARTPTS"]
            if abs(rate - 1.0) >= 0.02:
                vf_ops.append(f"setpts=PTS/{rate:.4f}")
                af_ops.append(build_atempo_chain(rate))
            if t_out in ("fade", "crossfade") and t_dur > 0.04 and seg_dur > t_dur * 1.5:
                fade_start = max(0.0, seg_dur - t_dur)
                vf_ops.append(f"fade=t=out:st={fade_start:.3f}:d={t_dur:.3f}")
                af_ops.append(f"afade=t=out:st={fade_start:.3f}:d={t_dur:.3f}")
            filters.append(f"[v_p_in_{i}]" + ",".join(vf_ops) + f"[v_p_out_{i}]")
            filters.append(f"[a_p_in_{i}]" + ",".join(af_ops) + f"[a_p_out_{i}]")
            concat_inputs.extend([f"[v_p_out_{i}]", f"[a_p_out_{i}]"])

        base_split = ",split=2[v_src][v_cam_src]" if spec.preset.facecam.enabled else "[v_src]"
        filters.append(
            f"{''.join(concat_inputs)}concat=n={n_p}:v=1:a=1[v_concat]{audio_ready_label}"
        )
        out_clip_duration = max(0.1, round(total_edited_dur, 4))
        filters.append(f"[v_concat]fps={fps},setsar=1,format=rgba{base_split}")

    clip_duration = out_clip_duration

    # 2. Gameplay crop + optional opt-in delogo + proportion-preserving placement.
    gp = spec.preset.gameplay
    gp_geom = compute_gameplay_geometry(gp, src_w, src_h, canvas_w, canvas_h)
    gp_geom, exclusion = resolve_webcam_exclusion(gp_geom, gp, spec.preset.facecam, src_w, src_h)
    layout_warnings: list[str] = []
    if exclusion and exclusion["manualReview"]:
        layout_warnings.append(f"Review embedded webcam: {exclusion['reason']}.")
    delogo_rect: tuple[int, int, int, int] | None = None

    facecam_zooms = [
        event for event in (sanitized_plan.zoom_events if sanitized_plan else [])
        if event.target == "facecam" and spec.preset.facecam.enabled
        and event.start_seconds < out_clip_duration
    ]
    reaction_enable = "+".join(
        f"gte(t,{event.start_seconds:.6f})*lt(t,{min(out_clip_duration, event.end_seconds):.6f})"
        for event in facecam_zooms
    )

    gp_pre_chain: list[str] = []
    if gp.erase_source_webcam and spec.preset.facecam.enabled:
        margin = max(int(gp.erase_margin_px), int(spec.preset.facecam.border_width_px) + 4)
        delogo_rect = _compute_delogo_rect(spec.preset.facecam, src_w, src_h, margin)
        if delogo_rect is not None:
            dx_l, dy_l, dw_l, dh_l = delogo_rect
            gp_pre_chain.append(f"delogo=x={dx_l}:y={dy_l}:w={dw_l}:h={dh_l}")
            if gp_geom.src_x <= 1 or gp_geom.src_y <= 1:
                layout_warnings.append(
                    "Experimental delogo enabled on edge-anchored webcam; check footage for border smearing."
                )

    if reaction_enable and delogo_rect is None and spec.preset.facecam.source_box is not None:
        reaction_rect = _compute_delogo_rect(spec.preset.facecam, src_w, src_h, 2)
        if reaction_rect is not None:
            x, y, w, h = reaction_rect
            gp_pre_chain.append(f"delogo=x={x}:y={y}:w={w}:h={h}:show=0:enable='{reaction_enable}'")

    if gp.source_box is not None:
        gp_pre_chain.append(
            f"crop={gp_geom.src_w}:{gp_geom.src_h}:{gp_geom.src_x}:{gp_geom.src_y}"
        )

    if gp_pre_chain:
        filters.append("[v_src]" + ",".join(gp_pre_chain) + "[v_gp_raw]")
        gp_label = "[v_gp_raw]"
    else:
        gp_label = "[v_src]"

    rel_fx = max(0, gp_geom.fit_src_x - gp_geom.src_x)
    rel_fy = max(0, gp_geom.fit_src_y - gp_geom.src_y)
    fg_alpha = f",colorchannelmixer=aa={gp.opacity:.3f}" if gp.opacity < 1.0 else ""
    gp_zooms = (
        [z for z in sanitized_plan.zoom_events if z.target == "gameplay"]
        if sanitized_plan is not None
        else []
    )
    gp_zoom_expr = build_zoom_crop_expression(gp_geom.fit_dst_w, gp_geom.fit_dst_h, gp_zooms)
    grade_op = color_grade_filter(sanitized_plan.color_grade) if sanitized_plan is not None else None
    fg_ops = [
        f"crop={gp_geom.fit_src_w}:{gp_geom.fit_src_h}:{rel_fx}:{rel_fy}",
        f"scale={gp_geom.fit_dst_w}:{gp_geom.fit_dst_h}:flags=lanczos",
        "setsar=1",
    ]
    if gp_zoom_expr:
        fg_ops.append(gp_zoom_expr)

    if grade_op:
        fg_ops.append(grade_op)
    if fg_alpha:
        fg_ops.append(fg_alpha.lstrip(","))
    fg_chain = ",".join(fg_ops)

    stage_pos_x = gp_geom.dst_x + gp_geom.fit_dst_x
    stage_pos_y = gp_geom.dst_y + gp_geom.fit_dst_y
    fills_entire_canvas = (
        stage_pos_x == 0
        and stage_pos_y == 0
        and gp_geom.fit_dst_w == canvas_w
        and gp_geom.fit_dst_h == canvas_h
    )

    if gp.fit_mode == "blurred-gameplay" and not fills_entire_canvas:
        filters.append(f"{gp_label}split=2[v_gp_bg_in][v_gp_fg_in]")
        # Ensure blurred background also preserves aspect via cover crop to canvas dimensions.
        bg_fx, bg_fy, bg_fw, bg_fh, _, _, _, _ = _resolve_aspect_preserving_fit(
            0, 0, gp_geom.src_w, gp_geom.src_h, canvas_w, canvas_h, "cover", 0.5, 0.5
        )
        if fast_blur_downscale:
            blur_w = even_int(canvas_w / 4.0, minimum=128)
            blur_h = even_int(canvas_h / 4.0, minimum=128)
            blur_sig = max(1.5, gp.blur_sigma / 4.0)
            filters.append(
                f"[v_gp_bg_in]crop={bg_fw}:{bg_fh}:{bg_fx}:{bg_fy},"
                f"scale={blur_w}:{blur_h}:flags=bilinear,gblur=sigma={blur_sig:.2f},"
                f"scale={canvas_w}:{canvas_h}:flags=bilinear,setsar=1[v_bg]"
            )
        else:
            filters.append(
                f"[v_gp_bg_in]crop={bg_fw}:{bg_fh}:{bg_fx}:{bg_fy},"
                f"scale={canvas_w}:{canvas_h}:flags=lanczos,setsar=1,gblur=sigma={gp.blur_sigma:.1f}[v_bg]"
            )
        filters.append(f"[v_gp_fg_in]{fg_chain}[v_fg]")
        filters.append(f"[v_bg][v_fg]overlay={stage_pos_x}:{stage_pos_y}[v_stage]")
    elif gp.fit_mode == "fill-crop" and fills_entire_canvas and gp.opacity >= 1.0:
        filters.append(f"{gp_label}{fg_chain}[v_stage]")
    else:
        filters.append(
            f"color=c={_ff_color(gp.background_color)}:s={canvas_w}x{canvas_h}:r={fps}:d={clip_duration:.4f},"
            f"setsar=1,format=rgba[v_bg]"
        )
        filters.append(f"{gp_label}{fg_chain}[v_fg]")
        filters.append(
            f"[v_bg][v_fg]overlay={stage_pos_x}:{stage_pos_y}:shortest=1[v_stage]"
        )

    # Shared caption attachment helper (honors layout-relative anchor, layerDepth & ASS/advanced-RGBA routing)
    caption_renderer_used = "none"
    resolved_cap_y = resolve_caption_vertical_pos(
        spec.preset.captions,
        gameplay_dst_y_norm=stage_pos_y / max(1, canvas_h),
        gameplay_dst_h_norm=gp_geom.fit_dst_h / max(1, canvas_h),
    )
    effective_caption_style = (
        spec.preset.captions.model_copy(update={"vertical_pos_norm": resolved_cap_y})
        if abs(resolved_cap_y - spec.preset.captions.vertical_pos_norm) > 1e-4
        else spec.preset.captions
    )

    def _attach_captions(cur_stage: str, st_idx: int, in_idx: int) -> tuple[str, int, int]:
        nonlocal caption_renderer_used
        if not (effective_caption_style.enabled and effective_cues):
            return cur_stage, st_idx, in_idx
        use_adv = needs_advanced_caption_renderer(effective_caption_style, effective_cues)
        if use_adv:
            adv_plan = compile_advanced_caption_overlays(
                cues=effective_cues,
                style=effective_caption_style,
                canvas_w=canvas_w,
                canvas_h=canvas_h,
                clip_start_seconds=start,
                clip_duration_seconds=clip_duration,
                cue_time_base=spec.cue_time_base,
                work_dir=work_dir,
                fps=fps,
            )
            if adv_plan is not None:
                temp_files.extend(adv_plan.temp_files)
                input_args.extend(["-f", "concat", "-safe", "0", "-i", str(adv_plan.concat_manifest_path)])
                cap_in = in_idx
                in_idx += 1
                st_idx += 1
                nxt = f"[v_stage_{st_idx}]"
                filters.append(f"[{cap_in}:v]fps={fps},format=rgba,trim=duration={clip_duration:.4f}[v_cap_rgba]")
                filters.append(f"{cur_stage}[v_cap_rgba]overlay=0:{adv_plan.overlay_y}:eof_action=pass{nxt}")
                caption_renderer_used = "advanced-rgba"
                return nxt, st_idx, in_idx

        ass_text = build_ass_subtitles(
            cues=effective_cues,
            style=effective_caption_style,
            canvas_width=canvas_w,
            canvas_height=canvas_h,
            clip_start_seconds=start,
            clip_duration_seconds=clip_duration,
            cue_time_base=spec.cue_time_base,
        )
        ass_path = work_dir / "captions.ass"
        ass_path.write_text(ass_text, encoding="utf-8")
        temp_files.append(ass_path)
        escaped_ass = escape_ffmpeg_filter_path(ass_path)
        st_idx += 1
        nxt = f"[v_stage_{st_idx}]"
        filters.append(f"{cur_stage}ass='{escaped_ass}'{nxt}")
        caption_renderer_used = "ass"
        return nxt, st_idx, in_idx

    # Split trimmed source video if facecam overlay is active.
    current_stage = "[v_stage]"
    stage_idx = 0
    if spec.preset.captions.layer_depth == "below-facecam":
        current_stage, stage_idx, next_input_idx = _attach_captions(current_stage, stage_idx, next_input_idx)
    facecam_geom_summary: dict[str, Any] | None = None

    if spec.preset.facecam.enabled:
        cam = spec.preset.facecam
        geom = compute_facecam_geometry(cam, src_w, src_h, canvas_w, canvas_h, gameplay_geom=gp_geom)
        upscale_ratio = round(geom.fit_dst_w / max(1, geom.fit_src_w), 2)
        if upscale_ratio > 4.2:
            layout_warnings.append(
                f"Low-resolution facecam upscaled {upscale_ratio:.1f}x ({geom.fit_src_w}px -> {geom.fit_dst_w}px); soften border or use smaller panel."
            )
        facecam_geom_summary = {
            "src": [geom.fit_src_x, geom.fit_src_y, geom.fit_src_w, geom.fit_src_h],
            "dst": [geom.dst_x, geom.dst_y, geom.dst_w, geom.dst_h],
            "fitDst": [geom.dst_x + geom.fit_dst_x, geom.dst_y + geom.fit_dst_y, geom.fit_dst_w, geom.fit_dst_h],
            "upscaleRatio": upscale_ratio,
        }

        cam_zooms = facecam_zooms
        cam_overlay_enable = f"not({reaction_enable})" if reaction_enable else None
        cam_input = "[v_cam_src]"
        if cam_zooms:
            filters.append("[v_cam_src]split=2[v_cam_normal_src][v_cam_reaction_src]")
            cam_input = "[v_cam_normal_src]"
        cam_steps = [
            f"{cam_input}crop={geom.fit_src_w}:{geom.fit_src_h}:{geom.fit_src_x}:{geom.fit_src_y}",
            f"scale={geom.fit_dst_w}:{geom.fit_dst_h}:flags=lanczos",
            "setsar=1",
        ]
        if geom.fit_dst_w < geom.dst_w or geom.fit_dst_h < geom.dst_h:
            cam_steps.append(
                f"pad={geom.dst_w}:{geom.dst_h}:{geom.fit_dst_x}:{geom.fit_dst_y}:color=0x0A0A0E"
            )
        cam_chain = ",".join(cam_steps)

        if cam.border_radius_px > 0:
            mask_path = work_dir / "facecam_mask.png"
            create_rounded_rect_mask_png(mask_path, geom.dst_w, geom.dst_h, cam.border_radius_px)
            temp_files.append(mask_path)
            input_args.extend(["-loop", "1", "-i", str(mask_path)])
            mask_idx = next_input_idx
            next_input_idx += 1

            filters.append(f"{cam_chain},format=rgba[v_cam_rgb]")
            filters.append(f"[{mask_idx}:v]format=gray[v_cam_mask]")
            alpha_op = f",colorchannelmixer=aa={cam.opacity:.3f}" if cam.opacity < 1.0 else ""
            filters.append(f"[v_cam_rgb][v_cam_mask]alphamerge=shortest=1{alpha_op}[v_cam_ready]")
        else:
            alpha_op = f",colorchannelmixer=aa={cam.opacity:.3f}" if cam.opacity < 1.0 else ""
            filters.append(f"{cam_chain},format=rgba{alpha_op}[v_cam_ready]")

        stage_idx += 1
        next_stage = f"[v_stage_{stage_idx}]"
        cam_enable_suffix = f":enable='{cam_overlay_enable}'" if cam_overlay_enable else ""
        if geom.dst_w < canvas_w * 0.95 and geom.dst_h < canvas_h * 0.95:
            norm_shadow = work_dir / "facecam_shadow.png"
            norm_blur = max(2, round(26 * canvas_w / 1080))
            norm_margin = create_card_shadow(norm_shadow, geom.dst_w, geom.dst_h, norm_blur)
            norm_offset = max(1, round(6 * canvas_w / 1080))
            temp_files.append(norm_shadow)
            input_args.extend(["-i", str(norm_shadow)])
            norm_shadow_idx = next_input_idx
            next_input_idx += 1
            filters.append(
                f"{current_stage}[{norm_shadow_idx}:v]overlay={geom.dst_x - norm_margin}:{geom.dst_y - norm_margin + norm_offset}{cam_enable_suffix}{next_stage}"
            )
            current_stage = next_stage
            stage_idx += 1
            next_stage = f"[v_stage_{stage_idx}]"
        filters.append(
            f"{current_stage}[v_cam_ready]overlay={geom.dst_x}:{geom.dst_y}:shortest=1{cam_enable_suffix}{next_stage}"
        )
        current_stage = next_stage

        if cam.border_width_px > 0:
            border_path = work_dir / "facecam_border.png"
            create_rounded_border_png(
                output_path=border_path,
                width=geom.dst_w,
                height=geom.dst_h,
                border_width_px=cam.border_width_px,
                radius_px=cam.border_radius_px,
                border_hex_color=cam.border_color,
                opacity=cam.opacity,
            )
            temp_files.append(border_path)
            input_args.extend(["-i", str(border_path)])
            border_idx = next_input_idx
            next_input_idx += 1
            stage_idx += 1
            next_stage = f"[v_stage_{stage_idx}]"
            border_enable_suffix = f":enable='{cam_overlay_enable}'" if cam_overlay_enable else ""
            filters.append(
                f"{current_stage}[{border_idx}:v]overlay={geom.dst_x}:{geom.dst_y}{border_enable_suffix}{next_stage}"
            )
            current_stage = next_stage

        if cam_zooms:
            target_fraction = 0.63 if geom.src_w / geom.src_h <= 1.45 else 0.73
            blurred_camera = sanitized_plan.reaction_background == "blurred-camera"
            if blurred_camera:
                target_fraction *= 0.82
            zoom_scale = min(2.0, canvas_w * target_fraction / geom.src_w, canvas_h * 0.78 / geom.src_h)
            zoom_w = even_int(geom.src_w * zoom_scale)
            zoom_h = even_int(geom.src_h * zoom_scale)
            zoom_x = (canvas_w - zoom_w) // 2
            zoom_y = even_int(canvas_h * 0.47 - zoom_h / 2)
            facecam_geom_summary["reaction"] = {
                "src": [geom.src_x, geom.src_y, geom.src_w, geom.src_h],
                "dst": [zoom_x, zoom_y, zoom_w, zoom_h],
            }
            filters.append(
                f"[v_cam_reaction_src]crop={geom.src_w}:{geom.src_h}:{geom.src_x}:{geom.src_y},"
                f"scale={zoom_w}:{zoom_h}:flags=lanczos,setsar=1[v_cam_zoom_ready]"
            )
            if blurred_camera:
                blur_bg_w = even_int(180 * canvas_w / 1080, minimum=90)
                blur_bg_h = even_int(180 * canvas_h / 1080, minimum=90)
                filters.append("[v_cam_zoom_ready]split=2[v_card_sharp][v_camera_back]")
                filters.append(
                    f"[v_camera_back]scale={blur_bg_w}:{blur_bg_h}:force_original_aspect_ratio=increase,"
                    f"crop={blur_bg_w}:{blur_bg_h},gblur=sigma=14,eq=contrast=0.48:brightness=-0.26,"
                    f"scale={canvas_w}:{canvas_h},setsar=1[v_camera_matte]"
                )
            card_label = "[v_card_sharp]" if blurred_camera else "[v_cam_zoom_ready]"
            shadow = work_dir / "reaction_shadow.png"
            blur = max(1, round(44 * canvas_w / 1080))
            margin = create_card_shadow(shadow, zoom_w, zoom_h, blur)
            temp_files.append(shadow)
            input_args.extend(["-loop", "1", "-framerate", str(fps), "-i", str(shadow)])
            shadow_input = next_input_idx
            next_input_idx += 1
            stage_idx += 1
            next_stage = f"[v_stage_{stage_idx}]"
            # Output-relative progress drives both axes and the scale for every camera event.
            ramps = []
            for event in cam_zooms:
                begin, end = event.start_seconds, min(out_clip_duration, event.end_seconds)
                ramp = min(0.32, (end - begin) / 2)
                if ramp <= 0:
                    continue
                into = "1" if begin == 0 else f"clip((t-{begin:.6f})/{ramp:.6f},0,1)"
                out = f"clip(({end:.6f}-t)/{ramp:.6f},0,1)"
                ramps.append(f"(1-pow(1-min({into},{out}),3))")
            progress = ramps[0]
            for other in ramps[1:]:
                progress = f"max({progress},{other})"
            start_width = min(geom.fit_dst_w, zoom_w)
            normal_x = geom.dst_x + (geom.dst_w - start_width) / 2
            normal_y = geom.dst_y + (geom.dst_h - start_width * zoom_h / zoom_w) / 2
            card_w = zoom_w + 2 * margin
            factor = f"({start_width / zoom_w:.6f}+(1-{start_width / zoom_w:.6f})*{progress})"
            if any(event.start_seconds == 0 for event in cam_zooms):
                # At native 2x there is no quality headroom for an impact enlargement.
                overshoot = max(0, min(0.2, 2.0 * geom.src_w / zoom_w - 1))
                factor = f"({factor}*(1+{overshoot:.6f}*exp(-7*t/0.62)*lt(t,0.62)))"
            offset = max(1, round(7 * canvas_w / 1080))
            filters.append(
                f"[{shadow_input}:v]format=rgba[v_shadow_base]"
            )
            filters.append(
                f"[v_shadow_base]{card_label}overlay={margin}:{margin-offset}:format=auto:shortest=1,"
                f"scale=w='max(2,2*round({card_w}*{factor}/2))':h=-2:eval=frame[v_card_motion]"
            )
            filters.append(
                f"{current_stage}gblur=sigma={15 * canvas_w / 1080:.2f}:enable='{reaction_enable}',"
                f"eq=contrast=0.58:brightness=-0.21:enable='{reaction_enable}'[v_card_bg]"
            )
            backdrop = "[v_card_bg]"
            if blurred_camera:
                filters.append(f"{backdrop}[v_camera_matte]overlay=0:0:shortest=1:enable='{reaction_enable}'[v_alt_bg]")
                backdrop = "[v_alt_bg]"
            x = f"{normal_x:.2f}+({zoom_x}-{normal_x:.2f})*{progress}-{margin}*{factor}"
            y = f"{normal_y:.2f}+({zoom_y}-{normal_y:.2f})*{progress}-{margin-offset}*{factor}"
            filters.append(
                f"{backdrop}[v_card_motion]overlay=x='{x}':y='{y}':shortest=1:enable='{reaction_enable}'{next_stage}"
            )
            current_stage = next_stage

    # 3. Optional Creator Credit Panel overlay.
    credit = spec.preset.credit_panel
    if credit.enabled and credit.text.strip():
        cx, cy, cw, ch = _resolve_rect_pixels(credit.box, canvas_w, canvas_h)
        credit_path = work_dir / "credit_panel.png"
        create_credit_panel_png(credit_path, cw, ch, credit)
        temp_files.append(credit_path)
        input_args.extend(["-i", str(credit_path)])
        credit_idx = next_input_idx
        next_input_idx += 1
        stage_idx += 1
        next_stage = f"[v_stage_{stage_idx}]"
        filters.append(f"{current_stage}[{credit_idx}:v]overlay={cx}:{cy}{next_stage}")
        current_stage = next_stage

    # 4. Optional Custom Logo overlay.
    logo = spec.preset.logo
    if logo.enabled and logo.asset_path:
        logo_path = Path(logo.asset_path)
        if not logo_path.exists() or not logo_path.is_file():
            raise FileNotFoundError(f"Logo asset not found: {logo_path}")
        input_args.extend(["-i", str(logo_path.resolve())])
        logo_idx = next_input_idx
        next_input_idx += 1
        lw = even_int(canvas_w * logo.width_norm)
        lx = max(0, min(canvas_w - lw, round_half_to_even(logo.position.x * canvas_w)))
        ly = max(0, min(canvas_h - 2, round_half_to_even(logo.position.y * canvas_h)))
        alpha_op = f",colorchannelmixer=aa={logo.opacity:.3f}" if logo.opacity < 1.0 else ""
        filters.append(f"[{logo_idx}:v]scale={lw}:-2,setsar=1,format=rgba{alpha_op}[v_logo]")
        stage_idx += 1
        next_stage = f"[v_stage_{stage_idx}]"
        filters.append(f"{current_stage}[v_logo]overlay={lx}:{ly}{next_stage}")
        current_stage = next_stage

    # 5. Optional Captions (above facecam when layerDepth == "above-facecam").
    if spec.preset.captions.layer_depth != "below-facecam":
        current_stage, stage_idx, next_input_idx = _attach_captions(current_stage, stage_idx, next_input_idx)

    # 6. Final square-pixel & H.264 YUV420p guarantee.
    filters.append(f"{current_stage}setsar=1,format=yuv420p[vout]")

    # 7. Audio post-processing: optional EBU R128 loudness normalization & owner-music sidechain ducking.
    cur_audio = audio_ready_label
    if sanitized_plan is not None and sanitized_plan.audio.normalize_loudness and probe.has_audio:
        target_lufs = sanitized_plan.audio.target_lufs
        filters.append(f"{cur_audio}loudnorm=I={target_lufs:.1f}:TP=-1.5:LRA=11[a_norm]")
        cur_audio = "[a_norm]"

    if (
        sanitized_plan is not None
        and sanitized_plan.audio.music_track_path
        and Path(sanitized_plan.audio.music_track_path).is_file()
    ):
        music_p = Path(sanitized_plan.audio.music_track_path).resolve()
        input_args.extend(["-stream_loop", "-1", "-i", str(music_p)])
        music_in = next_input_idx
        next_input_idx += 1
        vol_db = sanitized_plan.audio.music_volume_db
        filters.append(
            f"[{music_in}:a]atrim=duration={clip_duration:.4f},asetpts=PTS-STARTPTS,"
            f"aresample={sample_rate},aformat=channel_layouts=stereo,volume={vol_db:.1f}dB[a_music]"
        )
        if sanitized_plan.audio.duck_music_under_speech and probe.has_audio:
            filters.append(f"{cur_audio}asplit=2[a_voice_main][a_voice_sc]")
            filters.append(
                "[a_music][a_voice_sc]sidechaincompress=threshold=0.03:ratio=4:attack=25:release=250[a_music_duck]"
            )
            filters.append(
                "[a_voice_main][a_music_duck]amix=inputs=2:duration=first:dropout_transition=2:normalize=0[aout]"
            )
        else:
            filters.append(
                f"{cur_audio}[a_music]amix=inputs=2:duration=first:dropout_transition=2:normalize=0[aout]"
            )
    else:
        filters.append(f"{cur_audio}anull[aout]")

    layout_plan = {
        "templateId": spec.preset.template_id,
        "canvas": [canvas_w, canvas_h],
        "source": [src_w, src_h],
        "gameplay": {
            "src": [gp_geom.fit_src_x, gp_geom.fit_src_y, gp_geom.fit_src_w, gp_geom.fit_src_h],
            "dst": [stage_pos_x, stage_pos_y, gp_geom.fit_dst_w, gp_geom.fit_dst_h],
            "fitMode": gp.fit_mode,
            "contentFit": gp_geom.fit_mode_used,
            "fastBlurDownscale": fast_blur_downscale and gp.fit_mode == "blurred-gameplay" and not fills_entire_canvas,
        },
        "facecam": facecam_geom_summary,
        "webcamExclusion": exclusion,
        "delogoRect": list(delogo_rect) if delogo_rect else None,
        "captionRenderer": caption_renderer_used,
        "captionLayerDepth": effective_caption_style.layer_depth,
        "captionSafeAnchorY": round(canvas_h * effective_caption_style.vertical_pos_norm),
        "warnings": layout_warnings,
    }

    return FilterGraphPlan(
        input_args=input_args,
        filter_complex=";".join(filters),
        video_map="[vout]",
        audio_map="[aout]",
        clip_duration_seconds=round(clip_duration, 4),
        target_fps=fps,
        expected_width=canvas_w,
        expected_height=canvas_h,
        temp_files=temp_files,
        layout_plan=layout_plan,
    )



def adapt_preset_for_aspect(
    preset: CreatorPreset,
    target_aspect: Literal["9:16", "1:1"],
) -> CreatorPreset:
    """Return a clean native 9:16 or 1:1 composition preset without distorting gameplay or facecam."""
    out = preset.model_copy(deep=True)
    if target_aspect == "1:1":
        out.output_aspect_ratio = "1:1"
        out.output_resolution = Resolution(width=1080, height=1080)
        from .editing_dna import load_editing_dna_policy
        recipe = load_editing_dna_policy().layout_recipes["square"]
        out.gameplay.fit_mode = "blurred-gameplay"
        out.gameplay.target_box = NormalizedRect(**recipe["gameplay"])
        out.gameplay.content_fit = "contain"
        out.gameplay.zoom = 1.0
        if out.facecam.enabled:
            out.facecam.anchor_to_gameplay = False
            out.facecam.target_box = NormalizedRect(**recipe["facecam"])
            out.facecam.aspect_ratio = "source"
            out.facecam.content_fit = "contain"
        out.captions.region_anchor = "canvas"
        out.captions.alignment = "center"
        half_height = out.captions.font_size_px * 0.65 / out.output_resolution.height
        below_gameplay = out.gameplay.target_box.y + out.gameplay.target_box.height + half_height + recipe["caption_gap"]
        out.captions.vertical_pos_norm = min(1 - recipe["safe_inset"] - half_height, max(recipe["caption_center"], below_gameplay))
        return out

    out.output_aspect_ratio = "9:16"
    out.output_resolution = Resolution(width=1080, height=1920)
    if out.gameplay.target_box is not None and out.gameplay.target_box.height in (0.68, 0.5625) and out.gameplay.target_box.y in (0.14, 0.22):
        out.gameplay.target_box = NormalizedRect(x=0.0, y=0.23, width=1.0, height=0.54)
    if out.facecam.enabled and out.facecam.target_box.width in (0.31, 0.33) and out.facecam.target_box.y in (0.03, 0.02):
        out.facecam.target_box = NormalizedRect(x=0.6074, y=0.2417, width=0.37, height=0.1167)
    return out
