"""Unit and E2E tests for local highlight suggestion scoring, boundaries, and overlap rules."""

from __future__ import annotations

from pathlib import Path

import numpy as np

from osc_engine.highlights import (
    analyze_frames_content_state,
    score_highlight_windows,
    score_reaction_tokens,
    suggest_highlights,
    temporal_iou,
)
from osc_engine.synthetic import generate_synthetic_stream_recording


def test_highlight_window_scoring_ranks_peaks_without_overlap() -> None:
    dur = 120.0
    hop = 0.25
    db = np.full(int(dur / hop), -35.0, dtype=np.float32)
    # Two strong audio spikes far apart (around 24s and 84s)
    db[int(22 / hop) : int(26 / hop)] = -8.0
    db[int(82 / hop) : int(86 / hop)] = -10.0

    scene = np.full(int(dur * 2), 2.0, dtype=np.float32)
    scene[int(22 * 2) : int(26 * 2)] = 28.0
    scene[int(82 * 2) : int(86 * 2)] = 22.0

    words = [
        (21.5, 22.1, "oh"),
        (22.1, 22.5, "my"),
        (22.5, 23.0, "god"),
        (23.0, 23.6, "insane"),
        (23.6, 24.2, "clutch!"),
    ]

    res = score_highlight_windows(
        db_series=db,
        scene_series=scene,
        duration_seconds=dur,
        words=words,
        target_duration=24.0,
        min_duration=15.0,
        max_duration=35.0,
        max_candidates=3,
    )
    assert len(res.candidates) >= 2
    assert res.candidates[0].rank == 1
    assert 0.0 <= res.candidates[0].heuristic_score <= 1.0
    assert "Heuristic" in res.candidates[0].disclaimer

    # Check bounds and non-overlap separation across every returned candidate
    for idx, c in enumerate(res.candidates):
        assert 0.0 <= c.start_seconds < c.end_seconds <= dur
        assert 15.0 <= c.duration_seconds <= 35.0 + 0.05
        for other in res.candidates[idx + 1 :]:
            overlap = max(0.0, min(c.end_seconds, other.end_seconds) - max(c.start_seconds, other.start_seconds))
            assert overlap <= 6.0


def test_reaction_scoring_ignores_filler_and_rewards_callouts() -> None:
    filler = [(0.0, 0.3, w) for w in "okay so basically yeah anyway".split()]
    callout = [(0.0, 0.3, w) for w in "oh my god what an insane clutch!".split()]
    assert score_reaction_tokens(filler) == 0.0
    assert score_reaction_tokens(callout) > 2.0


def test_suggest_highlights_handles_short_local_mp4_safely(tmp_path: Path) -> None:
    src = generate_synthetic_stream_recording(tmp_path / "short.mp4", duration_seconds=4.0, with_audio=False)
    res = suggest_highlights(src, target_duration_seconds=20.0, min_duration_seconds=10.0, candidate_count=2)
    assert len(res.candidates) == 1
    c = res.candidates[0]
    assert 0.0 <= c.start_seconds < c.end_seconds <= res.source_duration_seconds


def test_content_state_classifier_identifies_black_obs_afk_and_gameplay() -> None:
    import cv2

    # 1. Black screen / loading
    black = [np.zeros((180, 320, 3), dtype=np.uint8) for _ in range(4)]
    st_b, conf_b, flags_b, _, _ = analyze_frames_content_state(black)
    assert st_b == "loading_or_black"
    assert "loading_or_black" in flags_b
    assert conf_b >= 0.85

    # 2. OBS-like dark dock UI with full horizontal splitter and dark lower panel
    obs_frames = []
    for _ in range(4):
        f = np.full((180, 320, 3), 28, dtype=np.uint8)
        f[105:107, :] = 140  # horizontal splitter line
        f[106:, 90:92] = 135  # vertical dock divider
        f[106:, 180:182] = 135
        obs_frames.append(f)
    st_obs, conf_obs, flags_obs, _, _ = analyze_frames_content_state(obs_frames)
    assert st_obs in ("obs_interface", "desktop_ui")
    assert "obs_or_desktop_ui" in flags_obs
    assert conf_obs >= 0.78

    # 3. Active colorful gameplay frames (moving target across bright arena)
    game_frames = []
    for i in range(4):
        g = np.full((180, 320, 3), (75, 115, 95), dtype=np.uint8)
        cv2.circle(g, (60 + i * 45, 90), 22, (220, 180, 40), -1)
        cv2.rectangle(g, (110 + i * 20, 40), (190 + i * 20, 120), (45, 195, 225), 3)
        game_frames.append(g)
    st_g, _, flags_g, _, _ = analyze_frames_content_state(game_frames)
    assert st_g == "gameplay"
    assert flags_g == []


def test_highlight_iou_dedupe_density_and_conservative_flag_demotion() -> None:
    assert round(temporal_iou(0.0, 20.0, 10.0, 30.0), 3) == 0.333

    dur = 120.0
    hop = 0.25
    db = np.full(int(dur / hop), -35.0, dtype=np.float32)
    db[int(15 / hop) : int(20 / hop)] = -5.0  # OBS window near 17s has loudest audio!
    db[int(72 / hop) : int(76 / hop)] = -9.0  # Genuine gameplay spike near 74s
    scene = np.full(int(dur * 2), 3.0, dtype=np.float32)
    scene[int(15 * 2) : int(20 * 2)] = 20.0
    scene[int(72 * 2) : int(76 * 2)] = 24.0

    def fake_analyzer(s: float, e: float):
        hist = np.zeros(32, dtype=np.float32)
        hist[4] = 1.0
        if s < 35.0:
            return "obs_interface", 0.9, ["obs_or_desktop_ui"], ["Synthetic OBS window"], hist
        hist2 = np.zeros(32, dtype=np.float32)
        hist2[18] = 1.0
        return "gameplay", 0.88, [], [], hist2

    res = score_highlight_windows(
        db_series=db,
        scene_series=scene,
        duration_seconds=dur,
        target_duration=24.0,
        min_duration=15.0,
        max_duration=35.0,
        max_candidates=3,
        density="low",
        dedupe_iou=0.4,
        content_analyzer=fake_analyzer,
    )
    assert res.density == "low"
    assert res.flagged_count >= 1
    # Clean gameplay around 74s must outrank the demoted OBS interval!
    assert res.candidates[0].content_state == "gameplay"
    assert res.candidates[0].start_seconds > 45.0
    assert abs(sum(res.candidates[0].signal_contributions.values()) - 1.0) <= 0.02


def test_pubg_clutch_hinglish_reaction_and_continuity_boundaries() -> None:
    from osc_engine.highlights import find_dynamic_boundaries, score_highlight_windows, score_reaction_tokens

    words = [
        (10.0, 10.4, "Bhai"),
        (10.5, 10.9, "kya"),
        (11.0, 11.4, "baat"),
        (11.5, 11.9, "clutch"),
        (12.0, 12.6, "chicken"),
        (12.7, 13.2, "dinner!"),
        (23.5, 24.0, "Wait"),
        (24.1, 24.6, "push"),
        (24.7, 25.3, "now."),
    ]
    assert score_reaction_tokens(words) >= 1.5

    db = np.full(160, -34.0, dtype=np.float32)
    db[44:56] = -8.0  # 11s..14s spike
    scene = np.full(80, 1.5, dtype=np.float32)
    scene[20:28] = 14.0
    res = score_highlight_windows(db, scene, duration_seconds=40.0, words=words, max_candidates=2)
    assert len(res.candidates) >= 1
    assert res.candidates[0].category in ("clutch", "reaction_candidate", "funny_reaction")

    s, e = find_dynamic_boundaries(words, db, hop=0.25, peak_seconds=12.0, total_duration=40.0, min_len=12.0, max_len=24.0)
    assert s <= 10.5
    assert e >= 22.0  # respects min_len and clean word boundary without mid-word truncation
