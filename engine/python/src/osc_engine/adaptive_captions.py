"""Content-aware Adaptive Caption Director (luminance, contrast, safe zones, subject/HUD protection)."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from osc_contracts import (
    CaptionCue,
    CaptionOverlaySpec,
    CreatorPreset,
    NormalizedRect,
    PlatformSafeProfile,
)

from .captions import apply_caption_preset
from .visual_qc import PLATFORM_SAFE_PROFILES, contrast_ratio


@dataclass(frozen=True)
class AdaptiveCaptionDecision:
    preset_id: str
    vertical_pos_norm: float
    outline_width_px: int
    shadow_depth_px: int
    background_luma: float
    contrast_score: float
    content_category: str
    rationale: str


@dataclass(frozen=True)
class CaptionBandStats:
    luma: float = 0.25
    contrast_span: float = 0.0
    edge_density: float = 0.0
    samples: int = 0


def estimate_caption_band_stats(
    input_path: str | Path,
    start_seconds: float,
    end_seconds: float,
    y_norm: float = 0.78,
    sample_count: int = 4,
) -> CaptionBandStats:
    """Measure caption-band luminance, dynamic range, and edge clutter from actual frames."""
    cap = cv2.VideoCapture(str(Path(input_path).resolve()))
    if not cap.isOpened():
        return CaptionBandStats()
    lumas: list[float] = []
    spans: list[float] = []
    edges: list[float] = []
    try:
        span = max(0.4, end_seconds - start_seconds)
        n = max(2, sample_count)
        for i in range(n):
            t = start_seconds + span * (i + 0.5) / n
            cap.set(cv2.CAP_PROP_POS_MSEC, float(t) * 1000.0)
            ok, frm = cap.read()
            if not ok or frm is None:
                continue
            gray = cv2.cvtColor(frm, cv2.COLOR_BGR2GRAY)
            h, _w = gray.shape[:2]
            cy = int(round(max(0.1, min(0.9, y_norm)) * h))
            y0, y1 = max(0, cy - int(h * 0.08)), min(h, cy + int(h * 0.08))
            band = gray[y0:y1, :]
            if band.size == 0:
                continue
            lumas.append(float(np.median(band)) / 255.0)
            p10, p90 = np.percentile(band, [10, 90])
            spans.append(float(p90 - p10) / 255.0)
            band_small = cv2.resize(band, (160, max(8, band.shape[0] // 4)), interpolation=cv2.INTER_AREA)
            edges.append(float(np.mean(cv2.Canny(band_small, 55, 130) > 0)))
        if not lumas:
            return CaptionBandStats()
        return CaptionBandStats(
            luma=round(float(np.mean(lumas)), 3),
            contrast_span=round(float(np.mean(spans)), 3),
            edge_density=round(float(np.mean(edges)), 4),
            samples=len(lumas),
        )
    finally:
        cap.release()


def estimate_caption_band_luminance(
    input_path: str | Path,
    start_seconds: float,
    end_seconds: float,
    y_norm: float = 0.78,
    sample_count: int = 4,
) -> float:
    """Measure median normalized luminance [0..1] in the horizontal caption band."""
    return estimate_caption_band_stats(
        input_path, start_seconds, end_seconds, y_norm=y_norm, sample_count=sample_count
    ).luma


def select_adaptive_caption_treatment(
    *,
    content_category: str = "gameplay_highlight",
    preset: CreatorPreset | None = None,
    cues: list[CaptionCue] | None = None,
    background_luma: float = 0.22,
    platform_profile: PlatformSafeProfile = "generic-9x16",
    facecam_enabled: bool = True,
    protected_hud_regions: list[NormalizedRect] | None = None,
    ai_suggested_preset_id: str | None = None,
    background_contrast: float | None = None,
    background_edge_density: float | None = None,
) -> AdaptiveCaptionDecision:
    """Select consistent, readable, safe-zone-compliant caption typography without erratic color cycling."""
    category = (content_category or "gameplay_highlight").lower()

    default_by_category = {
        "clutch": "purple-active-word",
        "skillful_play": "purple-active-word",
        "funny_reaction": "streamer-reaction",
        "entertaining_failure": "streamer-reaction",
        "cinematic": "cinematic-gold",
        "storytelling": "clean-pro",
        "conversation": "clean-pro",
        "educational": "underline-emphasis",
        "podcast": "minimal-cinema",
        "suspense": "white-bloom",
    }

    chosen_id = (
        ai_suggested_preset_id
        if ai_suggested_preset_id and ai_suggested_preset_id in {
            "clean-pro", "purple-active-word", "single-word-bold", "streamer-reaction",
            "cinematic-gold", "cinematic-purple", "white-bloom", "neon-cyan",
            "minimal-cinema", "editorial-gradient", "underline-emphasis", "speech-bubble",
            "clean", "keyword-emphasis", "active-word", "bold-editorial",
            "soft-background", "minimal-subtitle", "karaoke",
        }
        else default_by_category.get(category, "purple-active-word")
    )

    trusted = [c for c in (cues or []) if not c.needs_review and c.words]
    rate = sum(len(c.words) for c in trusted) / max(.25, sum(c.end_seconds-c.start_seconds for c in trusted))
    if trusted and not ai_suggested_preset_id:
        if rate > 3.7:
            chosen_id = "purple-active-word"
        elif category == "conversation" and rate < 2.1:
            chosen_id = "minimal-subtitle"
        elif background_luma >= .68 and category in {"educational", "storytelling"}:
            chosen_id = "soft-background"
    spec: CaptionOverlaySpec = apply_caption_preset(chosen_id)

    # Determine safe vertical band considering platform profile + layout matte + facecam + HUD
    safe_prof = PLATFORM_SAFE_PROFILES.get(platform_profile, PLATFORM_SAFE_PROFILES["generic-9x16"])
    safe_top = float(safe_prof["top_margin"]) + 0.04
    safe_bot = 1.0 - float(safe_prof["bottom_margin"]) - 0.03

    base_y = 0.79
    if preset is not None and preset.template_id == "classic-streamer-pro":
        # Lower black matte starts around y=0.77 on Classic Streamer Pro
        base_y = 0.85 if platform_profile == "generic-9x16" else min(.54, safe_bot)
    elif not facecam_enabled:
        base_y = min(0.76, safe_bot)
    else:
        base_y = min(spec.vertical_pos_norm, safe_bot)

    if preset and preset.gameplay.content_fit == "contain" and preset.gameplay.target_box:
        box = preset.gameplay.target_box
        if box.y + box.height <= .54:
            base_y = min(.588, safe_bot)
    # Avoid bottom HUD bars if gameplay fills lower canvas
    if protected_hud_regions and (preset is None or preset.gameplay.fit_mode == "fill-crop"):
        lower_huds = [h for h in protected_hud_regions if h.y >= 0.70]
        if lower_huds and base_y >= 0.70:
            base_y = min(base_y, 0.66)

    # Avoid facecam band if facecam sits in lower half
    if preset is not None and preset.facecam.enabled:
        fc = preset.facecam.target_box
        if fc.y <= base_y <= fc.y + fc.height + 0.05:
            base_y = max(safe_top, fc.y - 0.07) if fc.y > 0.45 else min(safe_bot, fc.y + fc.height + 0.07)

    resolved_y = round(max(safe_top, min(safe_bot, base_y)), 3)

    # Contrast reinforcement over bright gameplay scenes (4:2:0 chroma resilience)
    is_solid_matte = bool(
        preset is not None
        and preset.gameplay.fit_mode == "solid-color"
        and preset.gameplay.target_box is not None
        and resolved_y > (preset.gameplay.target_box.y + preset.gameplay.target_box.height - 0.01)
    )
    eff_luma = 0.04 if is_solid_matte else background_luma
    outline_w = int(spec.outline_width_px)
    shadow_d = int(spec.shadow_depth_px)
    busy_band = (background_contrast or 0.0) >= 0.34 or (background_edge_density or 0.0) >= 0.16
    if eff_luma >= 0.55 and not spec.box.enabled:
        outline_w = max(outline_w, 6 if busy_band else 5)
        shadow_d = max(shadow_d, 3)
    elif busy_band and not spec.box.enabled:
        # Busy gameplay edges behind white/colored type need one extra separation step.
        outline_w = max(outline_w, int(spec.outline_width_px) + 1)
        shadow_d = max(shadow_d, int(spec.shadow_depth_px) + 1)

    bg_hex = "#0A0A0E" if eff_luma < 0.35 else ("#64748B" if eff_luma < 0.65 else "#CBD5E1")
    c_ratio = contrast_ratio(spec.primary_color, bg_hex)

    rationale = (
        f"Adaptive Caption Director chose '{chosen_id}' for category='{category}' at Y={resolved_y:.2f} "
        f"(profile={platform_profile}, wordsPerSecond={rate:.2f}, bandLuma={eff_luma:.2f}, "
        f"bandSpan={background_contrast if background_contrast is not None else 0:.2f}, "
        f"bandEdges={background_edge_density if background_edge_density is not None else 0:.2f}, "
        f"outline={outline_w}px, contrast={c_ratio}:1)."
    )
    return AdaptiveCaptionDecision(
        preset_id=chosen_id,
        vertical_pos_norm=resolved_y,
        outline_width_px=outline_w,
        shadow_depth_px=shadow_d,
        background_luma=eff_luma,
        contrast_score=c_ratio,
        content_category=category,
        rationale=rationale,
    )
