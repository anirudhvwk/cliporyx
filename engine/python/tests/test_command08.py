"""Command 08 regressions: non-overlapping ranking, hook/payoff evidence, caption band awareness, ASR degeneracy."""
from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np
from osc_contracts import TranscriptWord
from osc_engine.adaptive_captions import estimate_caption_band_stats, select_adaptive_caption_treatment
from osc_engine.captions_asr import RawSegmentInfo, build_transcript_from_segments, suspect_loops
from osc_engine.highlights import find_dynamic_boundaries, score_highlight_windows


def _spike_series() -> tuple[np.ndarray, np.ndarray, float]:
    dur = 180.0
    hop = 0.25
    db = np.full(int(dur / hop), -36.0, dtype=np.float32)
    scene = np.full(int(dur * 2), 2.0, dtype=np.float32)
    for center in (26.0, 58.0, 90.0, 122.0, 154.0):
        db[int((center - 2) / hop) : int((center + 2) / hop)] = -8.0
        scene[int((center - 2) * 2) : int((center + 2) * 2)] = 24.0
    return db, scene, dur


def test_ranked_windows_are_effectively_non_overlapping() -> None:
    db, scene, dur = _spike_series()
    # Deliberately permissive IoU: shared-seconds cap must still prevent duplicate events.
    res = score_highlight_windows(
        db_series=db, scene_series=scene, duration_seconds=dur,
        target_duration=24.0, min_duration=15.0, max_duration=34.0,
        max_candidates=5, dedupe_iou=0.75,
    )
    assert len(res.candidates) >= 3
    for i, a in enumerate(res.candidates):
        for b in res.candidates[i + 1 :]:
            overlap = max(0.0, min(a.end_seconds, b.end_seconds) - max(a.start_seconds, b.start_seconds))
            max_shared = min(2.5, max(0.75, 0.08 * min(a.duration_seconds, b.duration_seconds)))
            assert overlap <= max_shared + 0.02


def test_hook_and_payoff_evidence_is_surfaced() -> None:
    dur = 120.0
    hop = 0.25
    db = np.full(int(dur / hop), -38.0, dtype=np.float32)
    scene = np.full(int(dur * 2), 2.0, dtype=np.float32)
    # Sustained energetic region means the clip opens with energy and has audible tail.
    db[int(30 / hop) : int(55 / hop)] = -9.0
    scene[int(30 * 2) : int(55 * 2)] = 26.0
    res = score_highlight_windows(
        db_series=db, scene_series=scene, duration_seconds=dur,
        target_duration=22.0, min_duration=12.0, max_duration=32.0, max_candidates=1,
    )
    assert len(res.candidates) == 1
    c = res.candidates[0]
    assert "opening=" in c.hook_assessment
    assert "tail=" in c.payoff_assessment or "Payoff window" in c.payoff_assessment
    assert 0.0 < c.heuristic_score <= 1.0


def test_caption_band_stats_detect_busy_bright_texture(tmp_path: Path) -> None:
    rng = np.random.default_rng(7)
    img = np.zeros((360, 640, 3), dtype=np.uint8)
    checker = ((np.indices((360, 640)).sum(axis=0) // 16) % 2) * 150 + 45
    img[:] = checker[..., None]
    img = np.clip(img.astype(np.int16) + rng.integers(-35, 35, img.shape), 0, 255).astype(np.uint8)
    png = tmp_path / "busy.png"
    cv2.imwrite(str(png), img)
    video = tmp_path / "busy.mp4"
    import subprocess
    subprocess.run([
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-loop", "1", "-i", str(png),
        "-t", "2.0", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", "15", str(video),
    ], check=True)
    stats = estimate_caption_band_stats(video, 0.0, 2.0, y_norm=0.78, sample_count=4)
    assert stats.samples >= 2
    assert stats.contrast_span > 0.35
    assert stats.edge_density > 0.08
    calm = select_adaptive_caption_treatment(content_category="clutch", background_luma=0.32)
    busy = select_adaptive_caption_treatment(
        content_category="clutch", background_luma=0.32,
        background_contrast=stats.contrast_span, background_edge_density=stats.edge_density,
    )
    assert busy.outline_width_px > calm.outline_width_px
    assert busy.shadow_depth_px > calm.shadow_depth_px
    assert "bandEdges=" in busy.rationale


def test_asr_degenerate_repeat_and_impossible_rate_are_rejected() -> None:
    def word(text: str, s: float) -> TranscriptWord:
        return TranscriptWord(start_seconds=s, end_seconds=s + 0.18, word=text, probability=0.82)

    degenerate = RawSegmentInfo(
        start=0.0, end=1.2, text="no no no no no no",
        no_speech_prob=0.38, avg_logprob=-0.7, compression_ratio=1.98,
        words=[word("no", 0.15 * i) for i in range(6)],
    )
    rate = RawSegmentInfo(
        start=2.0, end=3.0, text="one two three four five six seven eight nine ten",
        no_speech_prob=0.34, avg_logprob=-0.55, compression_ratio=1.6,
        words=[word(w, 2.0 + 0.09 * i) for i, w in enumerate(
            ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"]
        )],
    )
    flagged = suspect_loops([degenerate, rate])
    assert 0 in flagged and 1 in flagged
    result = build_transcript_from_segments(
        [degenerate, rate], language="en", language_probability=0.8,
        duration_seconds=5.0, model_name="base",
    )
    assert result.cues == []
    assert result.words == []

def test_action_window_waits_for_visual_recovery_during_quiet_audio() -> None:
    audio = np.full(240, -45., dtype=np.float32)
    motion = np.zeros(120, dtype=np.float32)
    motion[40:80] = 20
    _, end = find_dynamic_boundaries([], audio, .25, 20., 60., min_len=15., motion_series=motion)
    assert 41.5 <= end <= 45
