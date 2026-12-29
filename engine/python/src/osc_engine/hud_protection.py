"""Dynamic gameplay HUD region detection and zoom/crop safety verification."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from osc_contracts import NormalizedRect, ZoomEvent


@dataclass(frozen=True)
class HudProtectionDecision:
    kept_zooms: list[ZoomEvent]
    rejected_count: int
    adjusted_count: int
    protected_regions: list[NormalizedRect]
    notes: list[str]


def _rect_intersection_area(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> float:
    ax0, ay0, ax1, ay1 = a
    bx0, by0, bx1, by1 = b
    ix = max(0.0, min(ax1, bx1) - max(ax0, bx0))
    iy = max(0.0, min(ay1, by1) - max(ay0, by0))
    return ix * iy


def _rect_overlap_ratio(inner: NormalizedRect, outer: tuple[float, float, float, float]) -> float:
    """Fraction of `inner` rect covered by `outer` (x0, y0, x1, y1)."""
    ir = (inner.x, inner.y, inner.x + inner.width, inner.y + inner.height)
    area = max(1e-6, inner.width * inner.height)
    return _rect_intersection_area(ir, outer) / area


def detect_gameplay_hud_regions(
    input_path: str | Path,
    start_seconds: float,
    end_seconds: float,
    facecam_box: NormalizedRect | None = None,
    sample_count: int = 5,
) -> list[NormalizedRect]:
    """Detect static high-contrast gameplay HUD bands (bottom bar, corner minimaps/killfeeds).

    Uses temporal stability + spatial edge density across sampled frames, excluding the
    confirmed facecam region so webcam borders are not misclassified as gameplay HUD.
    """
    cap = cv2.VideoCapture(str(Path(input_path).resolve()))
    if not cap.isOpened():
        return []

    try:
        span = max(0.5, end_seconds - start_seconds)
        n = max(3, min(8, sample_count))
        frames: list[np.ndarray] = []
        for i in range(n):
            t = start_seconds + span * (i + 0.5) / n
            cap.set(cv2.CAP_PROP_POS_MSEC, float(t) * 1000.0)
            ok, frm = cap.read()
            if ok and frm is not None:
                small = cv2.resize(cv2.cvtColor(frm, cv2.COLOR_BGR2GRAY), (320, 180), interpolation=cv2.INTER_AREA)
                frames.append(small.astype(np.float32))
        if len(frames) < 2:
            return []

        stack = np.stack(frames, axis=0)
        # Temporal stability: low std over time on static HUD widgets, plus strong local edges
        temporal_std = np.std(stack, axis=0)
        med_frame = np.median(stack, axis=0).astype(np.uint8)
        edges = cv2.Canny(med_frame, 55, 140).astype(np.float32) / 255.0
        static_hud_score = edges * np.clip(1.0 - temporal_std / 24.0, 0.0, 1.0)

        candidate_zones: list[tuple[str, NormalizedRect, float]] = [
            ("lower_hud", NormalizedRect(x=0.12, y=0.82, width=0.76, height=0.16), 0.016),
            ("bottom_left_hud", NormalizedRect(x=0.01, y=0.76, width=0.26, height=0.22), 0.022),
            ("bottom_right_hud", NormalizedRect(x=0.73, y=0.76, width=0.26, height=0.22), 0.022),
            ("top_left_hud", NormalizedRect(x=0.01, y=0.02, width=0.25, height=0.20), 0.032),
            ("top_right_hud", NormalizedRect(x=0.74, y=0.02, width=0.25, height=0.20), 0.032),
        ]

        fc_tuple = (
            (facecam_box.x, facecam_box.y, facecam_box.x + facecam_box.width, facecam_box.y + facecam_box.height)
            if facecam_box is not None
            else None
        )

        detected: list[NormalizedRect] = []
        h, w = med_frame.shape
        for _label, zone, thresh in candidate_zones:
            if fc_tuple is not None and _rect_overlap_ratio(zone, fc_tuple) > 0.35:
                continue
            x0 = max(0, int(zone.x * w))
            y0 = max(0, int(zone.y * h))
            x1 = min(w, int((zone.x + zone.width) * w))
            y1 = min(h, int((zone.y + zone.height) * h))
            if x1 <= x0 + 4 or y1 <= y0 + 4:
                continue
            patch_score = float(np.mean(static_hud_score[y0:y1, x0:x1]))
            patch_edge = float(np.mean(edges[y0:y1, x0:x1]))
            if patch_score >= thresh and patch_edge >= 0.025:
                detected.append(zone)

        return detected
    finally:
        cap.release()


def zoom_visible_window(scale: float, anchor_x: float, anchor_y: float) -> tuple[float, float, float, float]:
    """Return normalized visible crop window (x0, y0, x1, y1) inside gameplay target for a ZoomEvent."""
    s = max(1.0, float(scale))
    vis_w = 1.0 / s
    vis_h = 1.0 / s
    x0 = max(0.0, min(1.0 - vis_w, (1.0 - vis_w) * max(0.0, min(1.0, anchor_x))))
    y0 = max(0.0, min(1.0 - vis_h, (1.0 - vis_h) * max(0.0, min(1.0, anchor_y))))
    return (x0, y0, x0 + vis_w, y0 + vis_h)


def protect_zoom_events_against_hud(
    zoom_events: list[ZoomEvent],
    protected_hud_regions: list[NormalizedRect],
    gameplay_crop_norm: NormalizedRect | None = None,
    facecam_box_in_source: NormalizedRect | None = None,
    min_hud_visibility: float = 0.90,
) -> HudProtectionDecision:
    """Validate, clamp, reduce, or conservatively reject gameplay zooms that clip protected HUD regions."""
    if not zoom_events:
        return HudProtectionDecision(
            kept_zooms=[],
            rejected_count=0,
            adjusted_count=0,
            protected_regions=list(protected_hud_regions),
            notes=[],
        )

    # Map source-space HUD boxes into the active gameplay crop normalized coordinates [0,1]x[0,1]
    gp = gameplay_crop_norm or NormalizedRect(x=0.0, y=0.0, width=1.0, height=1.0)
    mapped_huds: list[NormalizedRect] = []
    for hr in protected_hud_regions:
        ix0 = max(gp.x, hr.x)
        iy0 = max(gp.y, hr.y)
        ix1 = min(gp.x + gp.width, hr.x + hr.width)
        iy1 = min(gp.y + gp.height, hr.y + hr.height)
        if ix1 - ix0 > 0.02 and iy1 - iy0 > 0.02:
            mapped_huds.append(
                NormalizedRect(
                    x=round((ix0 - gp.x) / gp.width, 4),
                    y=round((iy0 - gp.y) / gp.height, 4),
                    width=round(min(1.0, (ix1 - ix0) / gp.width), 4),
                    height=round(min(1.0, (iy1 - iy0) / gp.height), 4),
                )
            )

    kept: list[ZoomEvent] = []
    rejected = 0
    adjusted = 0
    notes: list[str] = []

    for ze in zoom_events:
        if ze.target != "gameplay" or not mapped_huds:
            kept.append(ze)
            continue

        def _is_safe(scale_cand: float, ax_cand: float, ay_cand: float) -> bool:
            win = zoom_visible_window(scale_cand, ax_cand, ay_cand)
            if not all(_rect_overlap_ratio(h, win) >= min_hud_visibility for h in mapped_huds):
                return False
            # Also ensure zoom does not shift to reveal an excluded source facecam box if outside crop
            if facecam_box_in_source is not None and gp.width < 0.99:
                # Zoom happens inside already-cropped gameplay, so source facecam stays excluded
                pass
            return True

        if _is_safe(ze.scale, ze.anchor_x, ze.anchor_y):
            kept.append(ze)
            continue

        # Try shifting anchor toward protected HUD center and/or reducing scale step-by-step
        hud_cx = sum(h.x + h.width * 0.5 for h in mapped_huds) / len(mapped_huds)
        hud_cy = sum(h.y + h.height * 0.5 for h in mapped_huds) / len(mapped_huds)
        anchor_candidates = [
            (ze.anchor_x, hud_cy),
            (hud_cx, hud_cy),
            (ze.anchor_x, 0.85 if hud_cy > 0.6 else 0.15),
        ]
        scale_candidates = [ze.scale]
        s_step = ze.scale - 0.04
        while s_step >= 1.04:
            scale_candidates.append(round(s_step, 3))
            s_step -= 0.04

        found: ZoomEvent | None = None
        for sc in scale_candidates:
            for ax_c, ay_c in anchor_candidates:
                ax_clamped = round(max(0.10, min(0.90, ax_c)), 4)
                ay_clamped = round(max(0.10, min(0.90, ay_c)), 4)
                if _is_safe(sc, ax_clamped, ay_clamped):
                    found = ze.model_copy(
                        update={
                            "scale": sc,
                            "anchor_x": ax_clamped,
                            "anchor_y": ay_clamped,
                            "evidence": (
                                f"{ze.evidence}; hud_clamped(scale={sc:.2f},anchor={ax_clamped:.2f},{ay_clamped:.2f})"
                            ).lstrip("; "),
                        }
                    )
                    break
            if found is not None:
                break

        if found is not None:
            kept.append(found)
            adjusted += 1
            notes.append(
                f"Adjusted gameplay zoom {ze.start_seconds:.2f}-{ze.end_seconds:.2f}s to preserve {len(mapped_huds)} HUD region(s)."
            )
        else:
            rejected += 1
            notes.append(
                f"Rejected gameplay zoom {ze.start_seconds:.2f}-{ze.end_seconds:.2f}s (scale {ze.scale:.2f}x) to protect HUD visibility."
            )

    return HudProtectionDecision(
        kept_zooms=kept,
        rejected_count=rejected,
        adjusted_count=adjusted,
        protected_regions=list(protected_hud_regions),
        notes=notes,
    )
