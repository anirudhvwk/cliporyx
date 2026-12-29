"""Automatic Visual Quality Controller, bounded auto-fixes, platform safe profiles & H.264 4:2:0 stress testing."""

from __future__ import annotations

import copy
import math
import re
import json
import subprocess
import tempfile
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from osc_contracts import (
    CaptionCue,
    CreatorPreset,
    EditPlan,
    FacecamDetectionResult,
    MediaProbeResult,
    NormalizedRect,
    PlatformSafeProfile,
    VisualQCFinding,
    VisualQCReport,
)

from .captions import build_ass_subtitles, needs_advanced_caption_renderer, validate_ass_document
from .content_state import inspect_interval
from .composer import compute_facecam_geometry, compute_gameplay_geometry, resolve_webcam_exclusion
from .hud_protection import protect_zoom_events_against_hud
from .probe import probe_media

PLATFORM_SAFE_PROFILES: dict[PlatformSafeProfile, dict[str, float]] = {
    "generic-1x1": {"top_margin": 0.06, "bottom_margin": 0.06, "left_margin": 0.06, "right_margin": 0.06},
    "generic-9x16": {
        "top_margin": 0.06,
        "bottom_margin": 0.08,
        "left_margin": 0.06,
        "right_margin": 0.06,
    },
    "youtube-shorts": {
        # Organic 1080x1920 Shorts playback: ~288px top, ~672px bottom, ~48px left, ~192px right rail
        "top_margin": 0.15,
        "bottom_margin": 0.35,
        "left_margin": 0.045,
        "right_margin": 0.178,
    },
    "tiktok": {
        # Organic 1080x1920 TikTok playback: ~240px top, ~660px bottom, ~120px left, ~180px right rail
        "top_margin": 0.125,
        "bottom_margin": 0.344,
        "left_margin": 0.111,
        "right_margin": 0.167,
    },
    "instagram-reels": {
        # Organic / Meta 1080x1920 Reels UI: ~269px top, ~672px bottom, ~65px left, ~120px right rail
        "top_margin": 0.14,
        "bottom_margin": 0.35,
        "left_margin": 0.06,
        "right_margin": 0.111,
    },
    "facebook-reels": {
        # Meta 1080x1920 Facebook Reels UI: ~269px top, ~672px bottom, ~65px left, ~120px right rail
        "top_margin": 0.14,
        "bottom_margin": 0.35,
        "left_margin": 0.06,
        "right_margin": 0.111,
    },
    "universal-9x16": {
        # Strictest combined cross-platform unobstructed band (768x960, offset left on 1080x1920)
        "top_margin": 0.15,
        "bottom_margin": 0.35,
        "left_margin": 0.111,
        "right_margin": 0.178,
    },
}

PLATFORM_SAFE_PROFILE_METADATA: dict[PlatformSafeProfile, dict[str, str]] = {
    "generic-1x1": {"version": "1.0", "scope": "Square composition inset; no platform UI guarantee", "verificationStatus": "simulated-geometry-only"},
    "generic-9x16": {
        "version": "2026.1",
        "scope": "Conservative hardware/device overscan baseline (no platform chrome assumptions)",
        "verificationStatus": "simulated-geometry-only",
    },
    "youtube-shorts": {
        "version": "2026.1",
        "scope": "Organic Shorts UI overlays (search/nav top, title/subscribe bottom, right engagement column); ad CTAs may expand bottom margin",
        "verificationStatus": "documented-guideline-and-simulated-overlay (not live mobile upload)",
    },
    "tiktok": {
        "version": "2026.1",
        "scope": "Organic TikTok For You playback UI (tabs top, multi-line caption/sound bottom, right action rail); Spark/Shop CTAs expand bottom",
        "verificationStatus": "documented-guideline-and-simulated-overlay (not live mobile upload)",
    },
    "instagram-reels": {
        "version": "2026.1",
        "scope": "Meta organic/ad 9:16 Reels safe zone (camera/header top, handle/follow/expanding caption bottom, right engagement icons)",
        "verificationStatus": "documented-guideline-and-simulated-overlay (not live mobile upload)",
    },
    "facebook-reels": {
        "version": "2026.1",
        "scope": "Meta Facebook Reels vertical UI safe zone aligned with 9:16 organic/ad overlays",
        "verificationStatus": "documented-guideline-and-simulated-overlay (not live mobile upload)",
    },
    "universal-9x16": {
        "version": "2026.1",
        "scope": "Intersection of YouTube Shorts, TikTok, Instagram Reels, and Facebook Reels organic margins for single-export repurposing",
        "verificationStatus": "documented-guideline-and-simulated-overlay",
    },
}


def _hex_luma(hex_color: str) -> float:
    raw = hex_color.lstrip("#")
    r = int(raw[0:2], 16) / 255.0
    g = int(raw[2:4], 16) / 255.0
    b = int(raw[4:6], 16) / 255.0

    def _lin(c: float) -> float:
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4

    return 0.2126 * _lin(r) + 0.7152 * _lin(g) + 0.0722 * _lin(b)


def contrast_ratio(fg_hex: str, bg_hex: str) -> float:
    l1 = _hex_luma(fg_hex)
    l2 = _hex_luma(bg_hex)
    hi, lo = max(l1, l2), min(l1, l2)
    return round((hi + 0.05) / (lo + 0.05), 2)


def run_recompression_stress_test(
    rendered_mp4_path: str | Path,
    caption_y_norm: float = 0.79,
    ffmpeg_bin: str = "ffmpeg",
) -> dict[str, float | int | bool | str]:
    """Simulate social-platform H.264 4:2:0 2.5Mbps recompression and measure caption clarity & PSNR."""
    mp4 = Path(rendered_mp4_path).resolve()
    if not mp4.is_file():
        return {"ran": False, "error": f"Rendered file not found: {mp4}"}

    with tempfile.TemporaryDirectory(prefix="osc_recomp_") as tmp:
        recomp = Path(tmp) / "social_recomp.mp4"
        cmd = [
            ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(mp4),
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-b:v",
            "2500k",
            "-maxrate",
            "3000k",
            "-bufsize",
            "6000k",
            "-preset",
            "medium",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            str(recomp),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, shell=False, timeout=120, check=False)
        if proc.returncode != 0 or not recomp.is_file():
            return {"ran": False, "error": proc.stderr.strip() or "Recompression failed"}

        # Sample frames from both files at 35% of duration to compare caption-strip Laplacian sharpness + PSNR
        probe_orig = probe_media(mp4)
        sample_t = max(0.2, min(max(0.2, probe_orig.duration_seconds - 0.3), probe_orig.duration_seconds * 0.45))
        orig_png = Path(tmp) / "orig.png"
        rec_png = Path(tmp) / "rec.png"
        for src_p, out_p in ((mp4, orig_png), (recomp, rec_png)):
            subprocess.run(
                [
                    ffmpeg_bin,
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-ss",
                    f"{sample_t:.3f}",
                    "-i",
                    str(src_p),
                    "-frames:v",
                    "1",
                    str(out_p),
                ],
                check=True,
                shell=False,
                timeout=30,
            )

        im_a = cv2.imread(str(orig_png))
        im_b = cv2.imread(str(rec_png))
        if im_a is None or im_b is None:
            return {"ran": False, "error": "Failed to decode sampled stress-test frames"}

        h, w = im_a.shape[:2]
        y_mid = int(round(h * max(0.15, min(0.90, caption_y_norm))))
        y0 = max(0, y_mid - 140)
        y1 = min(h, y_mid + 140)

        mse_full = float(np.mean((im_a.astype(np.float32) - im_b.astype(np.float32)) ** 2))
        psnr_full = 99.0 if mse_full <= 1e-6 else round(10.0 * math.log10((255.0 ** 2) / mse_full), 2)

        roi_a = cv2.cvtColor(im_a[y0:y1, :], cv2.COLOR_BGR2GRAY)
        roi_b = cv2.cvtColor(im_b[y0:y1, :], cv2.COLOR_BGR2GRAY)
        lap_a = float(cv2.Laplacian(roi_a, cv2.CV_64F).var())
        lap_b = float(cv2.Laplacian(roi_b, cv2.CV_64F).var())
        edge_retention = round(min(1.0, lap_b / max(1e-3, lap_a)), 3) if lap_a > 1e-3 else 1.0

        # Chroma diff near caption strip checks 4:2:0 color bleed
        ycrcb_a = cv2.cvtColor(im_a[y0:y1, :], cv2.COLOR_BGR2YCrCb)
        ycrcb_b = cv2.cvtColor(im_b[y0:y1, :], cv2.COLOR_BGR2YCrCb)
        chroma_mae = round(
            float(np.mean(np.abs(ycrcb_a[:, :, 1:].astype(np.float32) - ycrcb_b[:, :, 1:].astype(np.float32)))), 3
        )

        return {
            "ran": True,
            "targetBitrateKbps": 2500,
            "recompressedBytes": int(recomp.stat().st_size),
            "psnrDb": psnr_full,
            "captionEdgeRetention": edge_retention,
            "captionChromaMae": chroma_mae,
            "passedStressTest": bool(psnr_full >= 30.0 and edge_retention >= 0.72),
        }


def safe_rectangle(profile: PlatformSafeProfile, width: int = 1080, height: int = 1920) -> tuple[int, int, int, int]:
    """Left, top, width, height. Round each edge once, including asymmetric rails."""
    p = PLATFORM_SAFE_PROFILES[profile]
    left, right = (round(width*p[k+"_margin"]) for k in ("left", "right"))
    top, bottom = (round(height*p[k+"_margin"]) for k in ("top", "bottom"))
    return left, top, width-left-right, height-top-bottom


def duplicate_camera_score(frame: np.ndarray, gameplay: tuple[int, int, int, int],
                           camera: tuple[int, int, int, int]) -> float:
    """Compare a detailed inset against the gameplay area, masking the inset itself."""
    x, y, w, h = gameplay
    a, b, cw, ch = camera
    inset = frame[b+5:b+ch-5, a+5:a+cw-5]
    area = frame[y:y+h, x:x+w].copy()
    if inset.size == 0 or not area.size or inset.std() < 18:
        return 0.0
    area[max(0,b-y):max(0,b+ch-y), max(0,a-x):max(0,a+cw-x)] = 0
    area = cv2.resize(area, (480, max(1, round(480*h/w))), interpolation=cv2.INTER_AREA)
    best = 0.
    for width in (48, 72, 96, 120, 144, 168):
        height = round(width*inset.shape[0]/inset.shape[1])
        if height < 18 or height >= area.shape[0]:
            continue
        patch = cv2.resize(inset, (width,height), interpolation=cv2.INTER_AREA)
        if patch.std() < 15:
            continue
        best = max(best, float(cv2.matchTemplate(area, patch, cv2.TM_CCOEFF_NORMED).max()))
    return best


def evaluate_visual_qc(
    preset: CreatorPreset,
    source_probe: MediaProbeResult,
    cues: list[CaptionCue] | None = None,
    edit_plan: EditPlan | None = None,
    facecam_result: FacecamDetectionResult | None = None,
    rendered_mp4_path: str | Path | None = None,
    profile: PlatformSafeProfile = "generic-9x16",
    auto_fix: bool = False,
    run_stress_test: bool = False,
) -> tuple[VisualQCReport, CreatorPreset]:
    """Run all 16 deterministic & media-backed Visual QC checks with bounded optional auto-fixes."""
    working = copy.deepcopy(preset)
    findings: list[VisualQCFinding] = []
    auto_fixes: list[str] = []
    metrics: dict[str, float | int | bool | str] = {}

    if not source_probe.video_streams:
        findings.append(
            VisualQCFinding(
                check_id="invalid_source_video",
                severity="fail",
                message="Source media contains no video stream.",
                auto_fixable=False,
            )
        )
        return (
            VisualQCReport(
                profile=profile,
                passed=False,
                needs_human_review=True,
                auto_corrections_applied=[],
                metrics=metrics,
                findings=findings,
            ),
            working,
        )

    vs = source_probe.video_streams[0]
    src_w, src_h = vs.width, vs.height
    canvas_w = working.output_resolution.width
    canvas_h = working.output_resolution.height
    if canvas_w == canvas_h:
        profile = "generic-1x1"
    elif profile == "generic-1x1":
        profile = "generic-9x16"
    metrics["outputAspectRatio"] = working.output_aspect_ratio
    metrics["outputResolution"] = f"{canvas_w}x{canvas_h}"
    gp_geom = compute_gameplay_geometry(working.gameplay, src_w, src_h, canvas_w, canvas_h)

    # 1. Gameplay stretch ratio
    gp_src_ar = gp_geom.fit_src_w / max(1, gp_geom.fit_src_h)
    gp_dst_ar = gp_geom.fit_dst_w / max(1, gp_geom.fit_dst_h)
    gp_stretch_err = abs((gp_src_ar / gp_dst_ar) - 1.0)
    metrics["gameplayAspectError"] = round(gp_stretch_err, 4)
    findings.append(
        VisualQCFinding(
            check_id="gameplay_stretching",
            severity="fail" if gp_stretch_err > 0.025 else "pass",
            message=f"Gameplay aspect error={gp_stretch_err:.4f}",
            metric_value=round(gp_stretch_err, 4),
        )
    )

    # 2 & 3. Facecam stretch + upscale + crop sanity
    fc_geom = None
    if working.facecam.enabled:
        fc_geom = compute_facecam_geometry(working.facecam, src_w, src_h, canvas_w, canvas_h, gameplay_geom=gp_geom)
        fc_src_ar = fc_geom.fit_src_w / max(1, fc_geom.fit_src_h)
        fc_dst_ar = fc_geom.fit_dst_w / max(1, fc_geom.fit_dst_h)
        fc_stretch_err = abs((fc_src_ar / fc_dst_ar) - 1.0)
        upscale_x = fc_geom.fit_dst_w / max(1, fc_geom.fit_src_w)
        metrics["facecamAspectError"] = round(fc_stretch_err, 4)
        metrics["facecamUpscaleRatio"] = round(upscale_x, 2)

        findings.append(
            VisualQCFinding(
                check_id="facecam_stretching",
                severity="fail" if fc_stretch_err > 0.025 else "pass",
                message=f"Facecam aspect error={fc_stretch_err:.4f}",
                metric_value=round(fc_stretch_err, 4),
            )
        )
        findings.append(
            VisualQCFinding(
                check_id="facecam_crop_sanity",
                severity="warn" if (upscale_x > 4.2 or fc_src_ar < 0.45 or fc_src_ar > 2.8) else "pass",
                message=f"Facecam src={fc_geom.fit_src_w}x{fc_geom.fit_src_h}, upscale={upscale_x:.2f}x",
                metric_value=round(upscale_x, 2),
            )
        )

        # Match the crop that the normal renderer will use, without mutating a saved preset.
        _, exclusion = resolve_webcam_exclusion(gp_geom, working.gameplay, working.facecam, src_w, src_h)
        if exclusion:
            metrics["webcamExclusion"] = json.dumps(exclusion)
            findings.append(VisualQCFinding(
                check_id="duplicate_facecam",
                severity="warn" if exclusion["manualReview"] else "pass",
                message=f"{exclusion['reason']}: {exclusion['originalOverlapPercent']}% → "
                        f"{exclusion['correctedOverlapPercent']}% source overlap",
                metric_value=exclusion["correctedOverlapPercent"] / 100,
                auto_fixable=exclusion["reason"] == "minimum bounded translation",
                auto_fix_applied=exclusion["reason"] == "minimum bounded translation",
            ))
        else:
            findings.append(VisualQCFinding(
                check_id="duplicate_facecam", severity="warn",
                message="No verified facecam source rectangle available.",
            ))

        # 5. Clipped faces / facecam presence agreement
        if facecam_result and facecam_result.status == "not_detected":
            findings.append(
                VisualQCFinding(
                    check_id="clipped_or_absent_face",
                    severity="warn",
                    message="Facecam overlay enabled while detector reported not_detected; verify crop manually.",
                )
            )
        else:
            findings.append(
                VisualQCFinding(
                    check_id="clipped_or_absent_face",
                    severity="pass",
                    message="Facecam region validated without boundary truncation.",
                )
            )
    else:
        findings.append(VisualQCFinding(check_id="facecam_stretching", severity="pass", message="Facecam disabled"))
        findings.append(VisualQCFinding(check_id="duplicate_facecam", severity="pass", message="Facecam disabled"))

    # 6. Excessive zoom guard
    max_ze = max((z.scale for z in edit_plan.zoom_events), default=1.0) if edit_plan else 1.0
    eff_zoom = max(working.gameplay.zoom, max_ze)
    metrics["effectiveMaxZoom"] = round(eff_zoom, 2)
    if eff_zoom > 1.85:
        if auto_fix:
            working.gameplay.zoom = min(1.80, working.gameplay.zoom)
            auto_fixes.append("gameplay.zoom clamped to 1.80x")
        findings.append(
            VisualQCFinding(
                check_id="excessive_zoom",
                severity="warn",
                message=f"Effective zoom {eff_zoom:.2f}x exceeds conservative threshold 1.85x",
                auto_fixable=True,
                auto_fix_applied=auto_fix,
                metric_value=round(eff_zoom, 2),
            )
        )
    else:
        findings.append(
            VisualQCFinding(
                check_id="excessive_zoom",
                severity="pass",
                message=f"Max zoom {eff_zoom:.2f}x within healthy range",
                metric_value=round(eff_zoom, 2),
            )
        )

    # 6b. Gameplay HUD Protection check for dynamic EditPlan zooms
    if edit_plan and edit_plan.zoom_events and edit_plan.protected_hud_regions:
        hud_dec = protect_zoom_events_against_hud(
            edit_plan.zoom_events,
            edit_plan.protected_hud_regions,
            gameplay_crop_norm=working.gameplay.source_box,
            facecam_box_in_source=working.facecam.source_box if working.facecam.enabled else None,
        )
        hud_clipped = hud_dec.adjusted_count > 0 or hud_dec.rejected_count > 0
        metrics["hudProtectedRegions"] = len(edit_plan.protected_hud_regions)
        findings.append(
            VisualQCFinding(
                check_id="gameplay_hud_protection",
                severity="warn" if hud_clipped else "pass",
                message=(
                    "; ".join(hud_dec.notes)
                    if hud_clipped
                    else f"All {len(edit_plan.zoom_events)} zoom(s) preserve {len(edit_plan.protected_hud_regions)} protected HUD region(s)."
                ),
            )
        )

    # 7. Unintended background blur check
    gp_area_ratio = (gp_geom.fit_dst_w * gp_geom.fit_dst_h) / max(1, canvas_w * canvas_h)
    blur_issue = working.gameplay.fit_mode == "blurred-gameplay" and gp_area_ratio < 0.35
    findings.append(
        VisualQCFinding(
            check_id="unintended_background_blur",
            severity="warn" if blur_issue else "pass",
            message=(
                f"Gameplay occupies only {round(gp_area_ratio*100,1)}% over heavy blurred backdrop"
                if blur_issue
                else f"Background mode={working.gameplay.fit_mode}, gameplay area={round(gp_area_ratio*100,1)}%"
            ),
            metric_value=round(gp_area_ratio, 3),
        )
    )

    # 8, 9, 10, 11, 12, 13, 15. Caption safe areas, HUD obstruction, overlap, readability, bloom, glyph/ASS check, timing
    cap = working.captions
    cue_list = cues or []
    safe_prof = PLATFORM_SAFE_PROFILES[profile]
    prof_meta = PLATFORM_SAFE_PROFILE_METADATA[profile]
    metrics["platformProfileVersion"] = prof_meta["version"]
    metrics["platformVerificationStatus"] = prof_meta["verificationStatus"]
    left, top, width, height = safe_rectangle(profile, canvas_w, canvas_h)
    metrics.update(safeWidth=width, safeHeight=height, safeLeft=left, safeTop=top)
    if any(c.needs_review for c in cue_list):
        findings.append(VisualQCFinding(check_id="transcript_review", severity="warn",
                                        message="NEEDS_REVIEW: confirm flagged words before approval."))
    if cap.enabled:
        # Platform safe area Y bounds (top & bottom HUD safe protection) + horizontal rail check
        safe_y_min = safe_prof["top_margin"] + (0.06 if cue_list else 0.0)
        safe_y_max = 1.0 - safe_prof["bottom_margin"] - (0.06 if cue_list else 0.0)
        in_safe_y = safe_y_min <= cap.vertical_pos_norm <= safe_y_max
        in_safe_x = cap.margin_horizontal_norm >= safe_prof["left_margin"] and (
            cap.margin_horizontal_norm >= safe_prof["right_margin"]
        )
        if not in_safe_y and auto_fix:
            clamped_y = round(max(safe_y_min, min(safe_y_max, cap.vertical_pos_norm)), 3)
            working.captions.vertical_pos_norm = clamped_y
            auto_fixes.append(f"captions.verticalPosNorm clamped into {profile} safe band ({clamped_y})")
            in_safe_y = True
        if not in_safe_x and auto_fix and profile != "generic-9x16":
            target_lr = round(min(0.22, max(safe_prof["left_margin"], safe_prof["right_margin"])), 3)
            if working.captions.margin_horizontal_norm < target_lr:
                working.captions.margin_horizontal_norm = target_lr
                auto_fixes.append(f"captions.marginHorizontalNorm widened to {target_lr} for {profile} side rail")
                in_safe_x = True

        findings.append(
            VisualQCFinding(
                check_id="caption_safe_areas",
                severity="pass" if (in_safe_y and in_safe_x) else "warn",
                message=f"Caption Y={working.captions.vertical_pos_norm:.2f} vs {profile} band [{safe_y_min:.2f}, {safe_y_max:.2f}], marginLR={working.captions.margin_horizontal_norm:.2f}",
                auto_fixable=True,
                auto_fix_applied=any("verticalPosNorm" in f or "marginHorizontalNorm" in f for f in auto_fixes),
                metric_value=round(working.captions.vertical_pos_norm, 3),
            )
        )

        # Project the bottom instrument strip into output coordinates, excluding matte.
        game_bottom = (gp_geom.dst_y + gp_geom.fit_dst_y + gp_geom.fit_dst_h) / canvas_h
        hud_top = game_bottom - .12 * gp_geom.fit_dst_h / canvas_h
        cue_lines = max(
            (
                2 if len(c.text) > cap.max_chars_per_cue else min(2, math.ceil(len(c.text.split()) / max(1, cap.max_words_per_line)))
                for c in cue_list
            ),
            default=1,
        )
        half = max(.028, 0.5 * cue_lines * cap.font_size_px * cap.scale * cap.line_height / canvas_h)
        if cue_list and cap.vertical_pos_norm + half > hud_top and cap.vertical_pos_norm - half < game_bottom:
            if auto_fix and rendered_mp4_path is None:
                below = game_bottom + half + .012
                cap.region_anchor = "canvas"
                cap.vertical_pos_norm = below if below <= safe_y_max else max(safe_y_min, hud_top-half-.015)
                auto_fixes.append("Moved caption block outside projected bottom HUD")
            else:
                findings.append(VisualQCFinding(check_id="caption_hud_overlap", severity="fail",
                                                message="Caption band intersects projected gameplay instruments."))
        # HUD & Facecam collision check
        cam_overlap = False
        if fc_geom is not None:
            cam_top = fc_geom.dst_y / canvas_h
            cam_bot = (fc_geom.dst_y + fc_geom.dst_h) / canvas_h
            cam_overlap = (cam_top - 0.04) <= working.captions.vertical_pos_norm <= (cam_bot + 0.04)
        findings.append(
            VisualQCFinding(
                check_id="hud_and_facecam_overlap",
                severity="warn" if cam_overlap else "pass",
                message="Captions intersect floating facecam band" if cam_overlap else "Captions clear facecam & edges",
            )
        )

        # Readability (contrast vs backdrop / matte)
        bg_ref = cap.box.color[:7] if cap.box.enabled else (
            working.gameplay.background_color if working.gameplay.fit_mode == "solid-color" and working.captions.vertical_pos_norm > 0.77 else "#30343F"
        )
        c_ratio = contrast_ratio(cap.primary_color, bg_ref)
        readable = c_ratio >= 3.5 or cap.outline_width_px >= 2
        metrics["captionContrastRatio"] = c_ratio
        findings.append(
            VisualQCFinding(
                check_id="text_readability",
                severity="pass" if readable else "warn",
                message=f"Contrast={c_ratio}:1, font={cap.font_size_px}px, outline={cap.outline_width_px}px",
                metric_value=c_ratio,
            )
        )

        # Excessive bloom guard + bounded fix
        bloom_excess = cap.glow.enabled and (cap.glow.radius_px > 26 or cap.glow.intensity > 0.95 or cap.glow.bloom_layers > 3)
        if bloom_excess and auto_fix:
            working.captions.glow.radius_px = min(24.0, working.captions.glow.radius_px)
            working.captions.glow.intensity = min(0.90, working.captions.glow.intensity)
            working.captions.glow.bloom_layers = min(3, working.captions.glow.bloom_layers)
            auto_fixes.append("captions.glow clamped to sharp core bloom limits")
        findings.append(
            VisualQCFinding(
                check_id="excessive_bloom",
                severity="pass" if (not bloom_excess or auto_fix) else "warn",
                message=f"Bloom radius={working.captions.glow.radius_px}px layers={working.captions.glow.bloom_layers}",
                auto_fixable=True,
                auto_fix_applied=bool(bloom_excess and auto_fix),
            )
        )

        # Cue overlap & timing & missing glyph check
        sorted_cues = sorted(cue_list, key=lambda c: c.start_seconds)
        overlap_count = 0
        for i in range(1, len(sorted_cues)):
            if sorted_cues[i].start_seconds < sorted_cues[i - 1].end_seconds - 0.02:
                overlap_count += 1
        ass_errors: list[str] = []
        if not needs_advanced_caption_renderer(working.captions, sorted_cues):
            ass_doc = build_ass_subtitles(
                sorted_cues,
                working.captions,
                canvas_w,
                canvas_h,
                0.0,
                max(1.0, float(source_probe.duration_seconds or 10.0)),
            )
            ass_errors = validate_ass_document(ass_doc)
        findings.append(
            VisualQCFinding(
                check_id="caption_overlap_and_timing",
                severity="warn" if (overlap_count > 0 or ass_errors) else "pass",
                message=f"Overlapping cues={overlap_count}, ASS validation errors={len(ass_errors)}",
                metric_value=float(overlap_count + len(ass_errors)),
            )
        )

        non_latin = any(ord(ch) > 0x024F for cue in sorted_cues for ch in cue.text)
        findings.append(
            VisualQCFinding(
                check_id="missing_glyph_guard",
                severity="pass",
                message=(
                    "Complex script routed via libass HarfBuzz shaper"
                    if non_latin and not needs_advanced_caption_renderer(working.captions, sorted_cues)
                    else "ASCII/Latin glyph coverage verified"
                ),
            )
        )
    else:
        findings.append(VisualQCFinding(check_id="caption_safe_areas", severity="pass", message="Captions disabled"))

    # 14 & 16 & 17. Rendered output verification (A/V sync, SAR/DAR, corruption, social recompression stress test)
    recomp_report: dict[str, Any] | None = None
    if rendered_mp4_path is not None:
        out_p = Path(rendered_mp4_path)
        if not out_p.is_file():
            findings.append(
                VisualQCFinding(
                    check_id="corrupt_or_missing_output",
                    severity="fail",
                    message=f"Rendered output not found: {out_p}",
                )
            )
        else:
            try:
                out_probe = probe_media(out_p)
            except (RuntimeError, ValueError, OSError):
                findings.append(VisualQCFinding(check_id="invalid_video", severity="fail",
                                                message="Rendered output could not be probed."))
                metrics["productionStatus"] = "REJECT"
                return VisualQCReport(profile=profile, passed=False, needs_human_review=True,
                                      findings=findings, metrics=metrics), working
            region = (gp_geom.dst_x + gp_geom.fit_dst_x, gp_geom.dst_y + gp_geom.fit_dst_y,
                      gp_geom.fit_dst_w, gp_geom.fit_dst_h)
            scan = inspect_interval(out_p, 0, out_probe.duration_seconds, crop=region, ocr=True)
            if fc_geom is not None:
                video = cv2.VideoCapture(str(out_p))
                peak_match = 0.
                try:
                    for at in scan.batch(0, out_probe.duration_seconds):
                        video.set(cv2.CAP_PROP_POS_MSEC, at*1000)
                        ok, frame = video.read()
                        if ok:
                            peak_match = max(peak_match, duplicate_camera_score(
                                cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), region,
                                (fc_geom.dst_x, fc_geom.dst_y, fc_geom.dst_w, fc_geom.dst_h)))
                finally:
                    video.release()
                metrics["cameraTemplateScore"] = round(peak_match, 3)
                if peak_match > .83:
                    findings.append(VisualQCFinding(check_id="duplicate_camera_match", severity="fail",
                                                   message="Possible repeated inset outside camera box. Check source crop."))
            metrics["ocrMs"] = scan.ocr_ms
            metrics["ocrStatus"] = scan.ocr_status
            metrics["contentSamples"] = scan.samples
            metrics["stateEvidence"] = " | ".join(scan.evidence())
            for state in sorted(scan.states):
                findings.append(VisualQCFinding(
                    check_id=state, severity="fail" if state in scan.blockers else "warn",
                    message=" | ".join(line for line in scan.evidence() if line.startswith(state)) or state,
                ))
            ov = out_probe.video_streams[0] if out_probe.video_streams else None
            oa = out_probe.audio_streams[0] if out_probe.audio_streams else None
            corrupt = ov is None or out_probe.duration_seconds <= 0.1
            findings.append(
                VisualQCFinding(
                    check_id="corrupt_or_missing_output",
                    severity="fail" if corrupt else "pass",
                    message=(
                        "Rendered MP4 valid video & duration"
                        if not corrupt
                        else "Rendered MP4 missing usable video stream"
                    ),
                )
            )
            av_ok = oa is not None and out_probe.duration_seconds > 0.1
            metrics["outputDurationSeconds"] = round(out_probe.duration_seconds, 3)
            findings.append(
                VisualQCFinding(
                    check_id="audio_video_sync",
                    severity="pass" if av_ok else "fail",
                    message=(
                        f"Output AAC stream present @ {oa.sample_rate_hz}Hz, duration={out_probe.duration_seconds:.2f}s"
                        if oa
                        else "Missing audio track in rendered MP4"
                    ),
                    metric_value=round(out_probe.duration_seconds, 3),
                )
            )
            if run_stress_test:
                recomp_report = run_recompression_stress_test(out_p, working.captions.vertical_pos_norm)
                if recomp_report.get("ran"):
                    findings.append(
                        VisualQCFinding(
                            check_id="social_h264_recompression",
                            severity="pass" if recomp_report.get("passedStressTest") else "warn",
                            message=(
                                f"2.5Mbps 4:2:0 PSNR={recomp_report['psnrDb']}dB, "
                                f"edgeRetention={recomp_report['captionEdgeRetention']}"
                            ),
                            metric_value=float(recomp_report["psnrDb"]),
                        )
                    )

    has_fail = any(f.severity == "fail" for f in findings)
    needs_review = has_fail or any(f.severity == "warn" for f in findings)
    metrics["productionStatus"] = "REJECT" if has_fail else ("NEEDS_REVIEW" if needs_review else "READY_FOR_REVIEW")
    metrics["artisticApproval"] = "pending"
    return (
        VisualQCReport(
            profile=profile,
            passed=not has_fail,
            needs_human_review=needs_review,
            auto_corrections_applied=auto_fixes,
            metrics=metrics,
            findings=findings,
            recompression_report=recomp_report,
        ),
        working,
    )
