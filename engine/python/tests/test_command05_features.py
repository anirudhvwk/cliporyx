"""Command 05 tests: HUD protection, per-word styling & keyframes, anchors, ASR review flags, AI provider qualification."""

from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from osc_contracts import (
    CaptionCue,
    CaptionKeyframe,
    CaptionOverlaySpec,
    CaptionWord,
    NormalizedRect,
    ZoomEvent,
)
from osc_engine.ai_director import qualify_ai_provider
from osc_engine.captions import apply_caption_preset, needs_advanced_caption_renderer, resolve_caption_vertical_pos
from osc_engine.captions_advanced import compile_advanced_caption_overlays, render_caption_strip_png
from osc_engine.captions_asr import RawSegmentInfo, TranscriptWord, build_transcript_from_segments
from osc_engine.hud_protection import detect_gameplay_hud_regions, protect_zoom_events_against_hud


def test_hud_protection_detects_static_lower_hud_and_protects_zooms(tmp_path: Path) -> None:
    vid_path = tmp_path / "hud_test.mp4"
    fourcc = cv2.VideoWriter_fourcc(*"mp4v")
    writer = cv2.VideoWriter(str(vid_path), fourcc, 10.0, (640, 360))
    rng = np.random.default_rng(42)
    try:
        for i in range(20):
            frame = rng.integers(30, 90, size=(360, 640, 3), dtype=np.uint8)
            # Moving bright square in center gameplay
            cx = 220 + i * 6
            cv2.rectangle(frame, (cx, 120), (cx + 70, 190), (200, 160, 60), -1)
            # Static high-contrast lower gameplay HUD bar (y ~ 0.84..0.96)
            cv2.rectangle(frame, (110, 302), (530, 346), (18, 22, 28), -1)
            cv2.rectangle(frame, (114, 306), (526, 342), (245, 245, 255), 2)
            cv2.putText(frame, "HP 100  AMMO 30/90", (180, 332), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (255, 255, 255), 2)
            # Top-right facecam box (should be excluded from HUD list when facecam_box passed)
            cv2.rectangle(frame, (470, 10), (630, 100), (240, 180, 140), -1)
            writer.write(frame)
    finally:
        writer.release()

    fc_box = NormalizedRect(x=0.72, y=0.02, width=0.26, height=0.26)
    huds = detect_gameplay_hud_regions(vid_path, 0.0, 2.0, facecam_box=fc_box, sample_count=5)
    assert any(h.y >= 0.70 for h in huds), f"Expected lower HUD region in {huds}"
    assert not any(h.x >= 0.70 and h.y <= 0.15 for h in huds), "Top-right facecam must not be flagged as HUD"

    # Center-anchored zoom (1.28x at y=0.45) clips lower HUD (y=0.82..0.98) -> protect_zoom_events_against_hud must adjust or reject
    unsafe_zoom = ZoomEvent(
        start_seconds=0.3,
        end_seconds=1.6,
        target="gameplay",
        scale=1.28,
        anchor_x=0.5,
        anchor_y=0.45,
        easing="ease-in-out",
        reason="test_zoom",
    )
    decision = protect_zoom_events_against_hud([unsafe_zoom], huds)
    assert decision.adjusted_count + decision.rejected_count == 1
    if decision.kept_zooms:
        kz = decision.kept_zooms[0]
        assert kz.anchor_y > 0.45 or kz.scale < 1.28

    # Opposite HUDs (top + bottom simultaneously) at high zoom -> conservative rejection
    both_huds = [
        NormalizedRect(x=0.1, y=0.02, width=0.8, height=0.14),
        NormalizedRect(x=0.1, y=0.84, width=0.8, height=0.14),
    ]
    decision_both = protect_zoom_events_against_hud([unsafe_zoom], both_huds)
    assert decision_both.rejected_count == 1
    assert decision_both.kept_zooms == []


def test_per_word_styling_keyframes_and_region_anchors(tmp_path: Path) -> None:
    cue = CaptionCue(
        start_seconds=0.0,
        end_seconds=1.2,
        text="Clutch triple kill",
        words=[
            CaptionWord(
                start_seconds=0.0,
                end_seconds=0.4,
                word="Clutch",
                color="#38BDF8",
                font_size_scale=1.25,
                opacity=0.95,
                emphasis=True,
                underline=True,
                motion_effect="pop",
                keyframes=[
                    CaptionKeyframe(time_norm=0.0, opacity=0.4, scale=0.85, offset_y=10.0),
                    CaptionKeyframe(time_norm=1.0, opacity=1.0, scale=1.05, offset_y=0.0),
                ],
            ),
            CaptionWord(start_seconds=0.4, end_seconds=0.8, word="triple", opacity=0.7),
            CaptionWord(start_seconds=0.8, end_seconds=1.2, word="kill", color="#F472B6"),
        ],
    )
    clean_style = apply_caption_preset("clean")
    assert needs_advanced_caption_renderer(clean_style, [cue]) is True

    out_png = tmp_path / "word_styled.png"
    render_caption_strip_png(
        out_png,
        1080,
        360,
        [["Clutch", "triple", "kill"]],
        set(),
        clean_style,
        word_overrides=cue.words,
        word_local_phases=[0.5, 1.0, 1.0],
    )
    im = Image.open(out_png).convert("RGBA")
    arr = np.asarray(im)
    # Verify non-empty cyan (#38BDF8 -> high B, high G, low R) and pink (#F472B6 -> high R, high B) pixels
    assert np.any((arr[:, :, 3] > 200) & (arr[:, :, 2] > 210) & (arr[:, :, 0] < 90))
    assert np.any((arr[:, :, 3] > 200) & (arr[:, :, 0] > 210) & (arr[:, :, 2] > 150))

    plan = compile_advanced_caption_overlays([cue], clean_style, 1080, 1920, 0.0, 1.5, "clip", tmp_path, fps=30)
    assert plan is not None

    # Layout-relative anchors
    base = CaptionOverlaySpec(region_anchor="gameplay", region_offset_y=0.0)
    y_gp = resolve_caption_vertical_pos(base, gameplay_dst_y_norm=0.23, gameplay_dst_h_norm=0.54)
    assert 0.60 <= y_gp <= 0.72
    matte = CaptionOverlaySpec(region_anchor="lower-matte", region_offset_y=0.0)
    y_matte = resolve_caption_vertical_pos(matte, gameplay_dst_y_norm=0.23, gameplay_dst_h_norm=0.54)
    assert y_matte > 0.80


def test_asr_noisy_audio_review_flags_and_overlap_sanitization() -> None:
    # Overlapping word timestamps ("We" 2.62-2.66, "make" 2.62-2.78) + borderline confidence
    segs = [
        RawSegmentInfo(
            start=0.7,
            end=3.3,
            text="We make our own.",
            no_speech_prob=0.45,
            avg_logprob=-0.65,
            compression_ratio=1.1,
            words=[
                TranscriptWord(start_seconds=2.62, end_seconds=2.66, word="We", probability=0.45),
                TranscriptWord(start_seconds=2.62, end_seconds=2.78, word="make", probability=0.50),
                TranscriptWord(start_seconds=2.78, end_seconds=3.08, word="our", probability=0.40),
                TranscriptWord(start_seconds=3.08, end_seconds=3.30, word="own.", probability=0.55),
            ],
        )
    ]
    tx = build_transcript_from_segments(segs, "en", 0.92, 5.0)
    assert len(tx.cues) == 1
    assert tx.cues[0].needs_review is True
    assert tx.cues[0].review_reason is not None
    # Non-overlapping words guaranteed
    for i in range(1, len(tx.words)):
        assert tx.words[i].start_seconds >= tx.words[i - 1].end_seconds


def test_ai_provider_qualification_safety() -> None:
    local_q = qualify_ai_provider("local-deterministic")
    assert local_q["status"] == "PASS"
    assert local_q["capabilityMode"] == "local-deterministic-av"
    assert local_q["supportsVideoUnderstanding"] is False

    gem_blocked = qualify_ai_provider("gemini-api", allow_external_transfer=False)
    assert gem_blocked["status"] == "BLOCKED"
    assert gem_blocked["capabilityMode"] == "text-and-metadata-only"

    remote_blocked = qualify_ai_provider(
        "openai-compatible",
        allow_external_transfer=False,
        base_url="https://api.example.com/v1",
    )
    assert remote_blocked["status"] == "BLOCKED"
