"""Local highlight analysis combining audio energy, scene change rate, speech reactions, and pause boundaries.

Selectively adapts RMS dB spike scoring, reaction phrase heuristics, and dynamic
setup/payoff boundary trimming from MIT-licensed clip.py (Copyright (c) 2026
AnIntellectualBeing), upgraded with single-pass FFmpeg visual scene-change detection,
game-agnostic reaction vocabulary, overlap suppression, and honest heuristic labeling.
"""

from __future__ import annotations

import re
import subprocess
import time
from collections.abc import Callable
from pathlib import Path
from typing import Literal

import cv2
import numpy as np

from osc_contracts import (
    HighlightCandidate,
    HighlightSignalBreakdown,
    HighlightSuggestionResult,
)

from .editing_dna import load_editing_dna_policy
from .probe import probe_media

ContentState = Literal[
    "gameplay",
    "obs_interface",
    "desktop_ui",
    "menu_screen",
    "loading_or_black",
    "afk_static",
    "transition",
    "redundant",
    "mixed",
]
ReviewFlag = Literal[
    "obs_or_desktop_ui",
    "menu_or_static_screen",
    "loading_or_black",
    "low_activity_afk",
    "redundant_footage",
    "verify_boundary",
    "manual_override_available",
]

STRONG_REACTIONS = frozenset(
    {
        "wow", "crazy", "insane", "clutch", "ace", "impossible", "unbelievable", "ridiculous",
        "nuts", "wild", "sick", "amazing", "brilliant", "omg", "wtf", "bro", "dead", "nooo",
        "yooo", "huge", "massive", "win", "won", "reloading", "headshot", "knocked", "knock",
        "revive", "heal", "healing", "smoke", "nade", "zone", "push", "behind", "finish",
        "boom", "bhai", "arey", "maar", "banda", "1hp", "nice", "gg", "dinner",
    }
)
REACTION_PHRASES = {
    ("oh", "my", "god"): 1.5,
    ("no", "way"): 1.5,
    ("what", "just", "happened"): 1.4,
    ("look", "at", "that"): 1.3,
    ("look", "at", "this"): 1.3,
    ("let's", "go"): 1.5,
    ("lets", "go"): 1.5,
    ("are", "you", "kidding"): 1.4,
    ("holy", "crap"): 1.3,
    ("last", "player", "standing"): 1.2,
    ("kya", "baat"): 1.4,
    ("one", "hp"): 1.4,
    ("behind", "you"): 1.3,
    ("wait", "wait"): 1.2,
    ("hold", "on"): 1.2,
    ("chicken", "dinner"): 1.5,
}


def compute_audio_rms_series(samples_16k: np.ndarray, hop: float = 0.25) -> np.ndarray:
    """Compute dBFS energy series at fixed hop interval from 16 kHz mono float32 PCM."""
    n = max(1, int(16000 * hop))
    k = len(samples_16k) // n
    if k == 0:
        return np.zeros(1, dtype=np.float32)
    frames = samples_16k[: k * n].reshape(k, n)
    rms = np.sqrt(np.mean(frames**2, axis=1)) + 1e-6
    return (20.0 * np.log10(rms)).astype(np.float32)


def extract_scene_change_series(
    input_path: str | Path,
    duration_seconds: float,
    sample_fps: float = 2.0,
    ffmpeg_bin: str = "ffmpeg",
) -> tuple[np.ndarray, float]:
    """Fast single-pass downscaled luma frame-difference series via FFmpeg."""
    w, h = 160, 90
    eff_fps = sample_fps
    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-loglevel",
        "error",
    ]
    if duration_seconds > 120.0:
        # Cap long-recording scene sweep to ~450 samples using keyframe-only decode so 20-60m streams run in ~2-5s.
        eff_fps = round(min(sample_fps, max(0.25, 450.0 / duration_seconds)), 4)
        cmd.extend(["-skip_frame", "nokey"])

    cmd.extend([
        "-an",
        "-i",
        str(Path(input_path).resolve()),
        "-vf",
        f"fps={eff_fps},scale={w}:{h},format=gray",
        "-f",
        "rawvideo",
        "-",
    ])
    proc = subprocess.run(cmd, capture_output=True, shell=False, check=False)
    frame_bytes = w * h
    if proc.returncode != 0 or len(proc.stdout) < frame_bytes * 2:
        expected_bins = max(2, int(duration_seconds * eff_fps))
        return np.zeros(expected_bins, dtype=np.float32), eff_fps

    count = len(proc.stdout) // frame_bytes
    arr = np.frombuffer(proc.stdout[: count * frame_bytes], dtype=np.uint8).reshape(count, frame_bytes).astype(np.float32)
    diffs = np.mean(np.abs(arr[1:] - arr[:-1]), axis=1)
    # Pad first frame diff cleanly so series index matches t * eff_fps
    return np.concatenate([np.array([0.0], dtype=np.float32), diffs]), eff_fps


def score_reaction_tokens(words: list[tuple[float, float, str]]) -> float:
    """Score energetic speech reaction phrases without counting repeated filler noise."""
    tokens = [re.sub(r"\W", "", w.lower()) for _, _, w in words]
    tokens = [t for t in tokens if t]
    if not tokens:
        return 0.0
    phrase_pts = 0.0
    for phrase, weight in REACTION_PHRASES.items():
        sz = len(phrase)
        if any(tuple(tokens[i : i + sz]) == phrase for i in range(max(0, len(tokens) - sz + 1))):
            phrase_pts += weight
    strong = len(set(tokens) & STRONG_REACTIONS)
    return round(min(3.0, phrase_pts + min(strong, 3) * 0.45), 2)


def temporal_iou(start_a: float, end_a: float, start_b: float, end_b: float) -> float:
    """Compute 1D temporal Intersection-over-Union in [0, 1]."""
    inter = max(0.0, min(end_a, end_b) - max(start_a, start_b))
    union = max(1e-6, (end_a - start_a) + (end_b - start_b) - inter)
    return inter / union


def _boundary_energy_evidence(
    spike_db: np.ndarray,
    hop: float,
    start_sec: float,
    end_sec: float,
    peak_sec: float,
) -> tuple[float, float]:
    """Measure opening-hook and post-peak payoff audio-spike means above baseline."""
    if len(spike_db) == 0 or end_sec <= start_sec:
        return 0.0, 0.0

    def _mean_between(a: float, b: float) -> float:
        i0 = max(0, min(len(spike_db), int(round(a / hop))))
        i1 = max(i0 + 1, min(len(spike_db), int(round(b / hop))))
        if i1 <= i0:
            return 0.0
        return float(np.mean(spike_db[i0:i1]))

    opening_z = _mean_between(start_sec, min(end_sec, start_sec + 3.5))
    tail_a = max(start_sec, peak_sec + 0.75)
    tail_b = min(end_sec, peak_sec + 4.75)
    if tail_b - tail_a < 1.0:
        tail_a = max(start_sec, end_sec - 2.0)
        tail_b = end_sec
    payoff_z = _mean_between(tail_a, tail_b)
    return round(max(0.0, opening_z), 2), round(max(0.0, payoff_z), 2)


def _overlap_allowed(
    start_a: float,
    end_a: float,
    start_b: float,
    end_b: float,
    dedupe_iou: float,
) -> bool:
    """Bound IoU and shared seconds so sliding windows cannot duplicate one event."""
    inter = max(0.0, min(end_a, end_b) - max(start_a, start_b))
    if inter <= 0.0:
        return True
    union = max(1e-6, (end_a - start_a) + (end_b - start_b) - inter)
    max_shared = min(2.5, max(0.75, 0.08 * min(end_a - start_a, end_b - start_b)))
    return (inter / union) <= dedupe_iou and inter <= max_shared


def analyze_frames_content_state(
    frames: list[np.ndarray],
) -> tuple[ContentState, float, list[ReviewFlag], list[str], np.ndarray]:
    """Classify sampled interval frames conservatively (OBS UI, desktop UI, black/loading, AFK, gameplay)."""
    empty_hist = np.zeros(32, dtype=np.float32)
    if not frames:
        return "gameplay", 0.5, [], [], empty_hist

    grays: list[np.ndarray] = []
    near_black_fracs: list[float] = []
    dark45_fracs: list[float] = []
    low_dark_fracs: list[float] = []
    h_lines: list[float] = []
    v_lines: list[float] = []
    rec_corrs: list[float] = []
    stds: list[float] = []
    per_frame_black: list[bool] = []
    per_frame_obs: list[bool] = []
    per_frame_desk: list[bool] = []

    for frm in frames:
        if frm.ndim == 3:
            g = cv2.cvtColor(frm, cv2.COLOR_BGR2GRAY)
        else:
            g = frm
        g_small = cv2.resize(g, (320, 180), interpolation=cv2.INTER_AREA)
        h, w = g_small.shape[:2]
        # Exclude top-left 28%x28% cam area when measuring background brightness so corner cams do not mask black frames.
        mask = np.ones((h, w), dtype=bool)
        mask[: int(h * 0.28), : int(w * 0.28)] = False
        g_main = g_small[mask]

        nb = float(np.mean(g_main < 18))
        d45 = float(np.mean(g_main < 46))
        near_black_fracs.append(nb)
        dark45_fracs.append(d45)
        stds.append(float(np.std(g_main)))

        low_band = g_small[int(h * 0.58) :, :]
        low_d = float(np.mean((low_band >= 14) & (low_band <= 58)))
        low_dark_fracs.append(low_d)

        gx = cv2.Sobel(g_small, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(g_small, cv2.CV_32F, 0, 1, ksize=3)
        hl = float(np.max(np.mean(np.abs(gy) > 22, axis=1)))
        vl = float(np.max(np.mean(np.abs(gx) > 22, axis=0)))
        h_lines.append(hl)
        v_lines.append(vl)

        cam_tile = cv2.resize(g_small[: int(h * 0.24), : int(w * 0.25)], (36, 20), interpolation=cv2.INTER_AREA)
        roi = g_small[: int(h * 0.42), int(w * 0.24) : int(w * 0.56)]
        if roi.shape[0] > 20 and roi.shape[1] > 36 and float(np.std(cam_tile)) > 4.0:
            res = cv2.matchTemplate(roi, cam_tile, cv2.TM_CCOEFF_NORMED)
            rc = float(np.max(res))
        else:
            rc = 0.0
        rec_corrs.append(rc)

        is_b = nb >= 0.72
        is_o = (not is_b) and (low_d >= 0.62 and (hl >= 0.72 or (d45 >= 0.68 and rc >= 0.60)))
        is_d = (not is_b) and (not is_o) and (hl >= 0.78 and vl >= 0.52 and d45 >= 0.45)
        per_frame_black.append(is_b)
        per_frame_obs.append(is_o)
        per_frame_desk.append(is_d)

        grays.append(g_small.astype(np.float32))

    pair_diff = (
        float(np.mean([np.mean(np.abs(grays[i + 1] - grays[i])) for i in range(len(grays) - 1)]))
        if len(grays) >= 2
        else 8.0
    )

    mid = grays[len(grays) // 2].astype(np.uint8)
    hist = cv2.calcHist([mid], [0], None, [32], [0, 256]).flatten().astype(np.float32)
    hist /= float(np.sum(hist) + 1e-6)

    black_ratio = float(np.mean(per_frame_black))
    obs_ratio = float(np.mean(per_frame_obs))
    desk_ratio = float(np.mean(per_frame_desk))
    med_black = float(np.median(near_black_fracs))
    med_low_dark = float(np.median(low_dark_fracs))
    med_hline = float(np.median(h_lines))
    med_vline = float(np.median(v_lines))
    min_std = float(np.min(stds))

    flags: list[ReviewFlag] = []
    notes: list[str] = []

    if black_ratio >= 0.55 or med_black >= 0.72:
        flags.append("loading_or_black")
        notes.append(f"Mostly black/loading frames ({black_ratio * 100:.0f}% sampled frames dark)")
        return "loading_or_black", 0.92, flags, notes, hist

    if obs_ratio >= 0.45 or (obs_ratio >= 0.30 and obs_ratio + black_ratio >= 0.45):
        flags.append("obs_or_desktop_ui")
        if black_ratio >= 0.16:
            flags.append("loading_or_black")
        state: ContentState = "obs_interface" if obs_ratio >= 0.5 else "mixed"
        notes.append(
            f"OBS/dock UI frames detected ({obs_ratio * 100:.0f}% OBS, {black_ratio * 100:.0f}% black; lower dark {med_low_dark * 100:.0f}%, hline {med_hline * 100:.0f}%)"
        )
        return state, round(min(0.95, 0.76 + obs_ratio * 0.2), 2), flags, notes, hist

    if obs_ratio >= 0.16 or black_ratio >= 0.16:
        if obs_ratio >= 0.16:
            flags.append("obs_or_desktop_ui")
        if black_ratio >= 0.16:
            flags.append("loading_or_black")
        notes.append(
            f"Mixed interval includes partial OBS/black segment ({obs_ratio * 100:.0f}% OBS, {black_ratio * 100:.0f}% black)"
        )
        return "mixed", 0.78, flags, notes, hist

    if (desk_ratio >= 0.5 or (med_hline >= 0.78 and med_vline >= 0.52)) and pair_diff < 12.0:
        flags.append("obs_or_desktop_ui")
        notes.append(f"Desktop/window chrome grid detected (hline={med_hline:.2f}, vline={med_vline:.2f})")
        return "desktop_ui", 0.8, flags, notes, hist

    if pair_diff < 1.6:
        if med_hline >= 0.52 or med_vline >= 0.45:
            flags.append("menu_or_static_screen")
            notes.append(f"Static menu/overlay interval (motion={pair_diff:.2f})")
            return "menu_screen", 0.78, flags, notes, hist
        flags.append("low_activity_afk")
        notes.append(f"Low visual motion across interval (motion={pair_diff:.2f})")
        return "afk_static", 0.82, flags, notes, hist

    if pair_diff < 4.5 and (med_black >= 0.45 or min_std < 8.0):
        flags.append("verify_boundary")
        notes.append("Transition or fade-to-dark detected inside interval")
        return "transition", 0.74, flags, notes, hist

    conf = round(min(0.95, 0.72 + min(0.23, pair_diff / 40.0)), 2)
    return "gameplay", conf, flags, notes, hist


def sample_window_content_state(
    input_path: str | Path,
    start_seconds: float,
    end_seconds: float,
    sample_count: int = 5,
) -> tuple[ContentState, float, list[ReviewFlag], list[str], np.ndarray]:
    """Sample evenly spaced frames from [start_seconds, end_seconds] via OpenCV and classify state."""
    cap = cv2.VideoCapture(str(Path(input_path).resolve()))
    if not cap.isOpened():
        return "gameplay", 0.5, [], [], np.zeros(32, dtype=np.float32)
    try:
        span = max(0.5, end_seconds - start_seconds)
        n = max(3, sample_count)
        times = [start_seconds + span * (i + 0.5) / n for i in range(n)]
        frames: list[np.ndarray] = []
        for t in times:
            cap.set(cv2.CAP_PROP_POS_MSEC, float(t) * 1000.0)
            ok, frm = cap.read()
            if ok and frm is not None:
                frames.append(frm)
        return analyze_frames_content_state(frames)
    finally:
        cap.release()


def find_dynamic_boundaries(
    words: list[tuple[float, float, str]],
    db_series: np.ndarray,
    hop: float,
    peak_seconds: float,
    total_duration: float,
    min_len: float = 15.0,
    max_len: float = 45.0,
    default_len: float = 28.0,
    motion_series: np.ndarray | None = None,
    motion_fps: float = 2.0,
) -> tuple[float, float]:
    """Select natural clip start (sentence/pause setup before peak) and end (payoff/cooldown)."""
    if total_duration <= min_len:
        return 0.0, round(max(0.5, total_duration), 2)

    med = float(np.median(db_series))
    mad = float(np.median(np.abs(db_series - med))) + 1.0
    thresh = med + 0.5 * mad

    lookback = max(0.0, peak_seconds - 12.0)
    words_before = [w for w in words if lookback <= w[0] <= peak_seconds]
    start = max(0.0, peak_seconds - min(8.0, default_len * 0.35))
    if words_before:
        phrase_start = words_before[0][0]
        for i in range(len(words_before) - 1, 0, -1):
            gap = words_before[i][0] - words_before[i - 1][1]
            prev_end_punct = any(p in words_before[i - 1][2] for p in (".", "!", "?"))
            if gap > 0.65 or prev_end_punct:
                phrase_start = words_before[i][0]
                break
        start = max(0.0, phrase_start - 0.35)
    else:
        p_idx = min(len(db_series) - 1, max(0, int(peak_seconds / hop)))
        min_idx = max(0, int(lookback / hop))
        for i in range(p_idx, min_idx, -1):
            if db_series[i] < thresh:
                start = max(0.0, i * hop - 0.35)
                break

    # Ensure setup hook lead-in (at least 1.5s before peak when available) and avoid starting mid-word
    if peak_seconds - start < 1.5 and start > 0.0:
        start = max(0.0, peak_seconds - 2.0)

    # Ensure there is room near end of file by shifting start backward cleanly if needed
    start = min(start, max(0.0, total_duration - min_len))

    earliest_end = min(total_duration, start + min_len)
    latest_end = min(total_duration, start + max_len)
    # A pause in speech or a brief lull in audio can fall mid-fight. Require
    # visual recovery too when the onset coincides with elevated scene activity.
    if motion_series is not None and len(motion_series) and motion_fps > 0:
        baseline = float(np.median(motion_series))
        cutoff = baseline + max(2.0, float(np.median(np.abs(motion_series - baseline))) * 2)
        onset = motion_series[int(peak_seconds * motion_fps):int((peak_seconds + 3) * motion_fps) + 1]
        if np.any(onset > cutoff):
            first = max(earliest_end, peak_seconds + 4)
            recovery_frames = max(1, int(np.ceil(1.5 * motion_fps)))
            earliest_end = latest_end
            for i in range(int(np.ceil(first * motion_fps)), min(len(motion_series), int(latest_end * motion_fps)) - recovery_frames + 1):
                if np.all(motion_series[i:i + recovery_frames] <= cutoff):
                    earliest_end = min(latest_end, (i + recovery_frames) / motion_fps)
                    break

    candidate_end: float | None = None

    words_after = [w for w in words if earliest_end <= w[1] <= latest_end]
    for w in words_after:
        has_punct = any(p in w[2] for p in (".", "!", "?"))
        next_start = next((word[0] for word in words if word[0] >= w[1]), total_duration)
        has_pause = next_start - w[1] > 0.65
        if has_punct or has_pause:
            w_idx = min(len(db_series) - 1, int(w[1] / hop))
            tail = db_series[w_idx : min(len(db_series), w_idx + 8)]
            if len(tail) == 0 or float(np.mean(tail)) <= thresh or has_punct:
                candidate_end = min(total_duration, w[1] + 0.4)
                break
    # Do not cut mid-speech if speech continues past earliest_end without punctuation/pause up to latest_end
    if candidate_end is None and words:
        unfinished = [w for w in words if w[0] <= earliest_end <= w[1] + 0.35]
        if unfinished:
            last_nearby = max((w[1] for w in words if w[0] <= min(latest_end, earliest_end + 4.0)), default=earliest_end)
            candidate_end = min(latest_end, last_nearby + 0.45)

    if candidate_end is None:
        s_idx = int(earliest_end / hop)
        e_idx = min(len(db_series), int(latest_end / hop))
        for i in range(s_idx, e_idx):
            tail_window = db_series[i : min(len(db_series), i + 4)]
            if db_series[i] < thresh and float(np.mean(tail_window)) < thresh:
                candidate_end = min(total_duration, i * hop + 0.35)
                break
        if candidate_end is None:
            candidate_end = min(latest_end, max(earliest_end, start + default_len))

    end = max(min(total_duration, start + min_len), min(total_duration, candidate_end))
    if end - start > max_len:
        end = start + max_len
    return round(float(start), 2), round(float(end), 2)


ContentWindowAnalyzer = Callable[
    [float, float],
    tuple[ContentState, float, list[ReviewFlag], list[str], np.ndarray],
]


def _classify_highlight_semantics(
    c_state: ContentState,
    loud_z: float,
    scene_z: float,
    speech_density: float,
    rx_score: float,
    flags: list[ReviewFlag],
    s_sec: float,
    e_sec: float,
    peak_sec: float,
    opening_z: float = 0.0,
    payoff_z: float = 0.0,
) -> tuple[str, str, str, list[str], str]:
    """Derive inspectable category, hook, payoff, rejection risks, and selection reason."""
    risks: list[str] = list(flags)
    hook_rel = peak_sec - s_sec
    tail_len = e_sec - peak_sec
    if c_state in ("obs_interface", "desktop_ui", "menu_screen", "loading_or_black", "afk_static"):
        if rx_score >= 0.8 and speech_density >= 0.6:
            category = "streamer_reaction"
        else:
            category = c_state
    elif rx_score >= 1.2 and loud_z >= 1.5 and tail_len >= 2.0:
        category = "clutch"
    elif hook_rel >= 4.0 and opening_z < 0.75 and loud_z >= 1.6 and tail_len >= 2.0:
        category = "suspense_payoff"
    elif rx_score >= 1.2 and loud_z >= 1.5:
        category = "reaction_candidate"
    elif rx_score >= 0.6:
        category = "funny_reaction"
    elif speech_density >= 1.0:
        category = "energetic_dialogue"
    elif opening_z >= 1.0 and hook_rel <= 4.5:
        category = "gameplay_hook"
    elif scene_z >= 1.5 and loud_z >= 1.0:
        category = "action_candidate"
    else:
        category = "gameplay_highlight"
    if hook_rel <= 4.5 and (opening_z >= 0.55 or loud_z >= 1.0 or rx_score > 0.3):
        hook = f"Strong early hook (+{hook_rel:.1f}s into clip, opening={opening_z:.1f} MAD)"
    elif hook_rel <= 7.0 and opening_z >= 0.75:
        hook = f"Opening audio hook ({opening_z:.1f} MAD before +{hook_rel:.1f}s peak)"
    elif rx_score > 0.2 or speech_density >= 0.6:
        hook = f"Setup speech lead-in ({s_sec:.1f}s->{peak_sec:.1f}s)"
    else:
        hook = f"Weak or slow opening hook (opening={opening_z:.1f} MAD, peak +{hook_rel:.1f}s)"
        risks.append("weak_opening_hook")

    tail_len = e_sec - peak_sec
    if tail_len >= 2.0 and (payoff_z >= 0.45 or loud_z >= 1.0 or rx_score > 0.2):
        payoff = (
            f"Payoff window supported; verify playback ({tail_len:.1f}s post-peak, "
            f"tail={payoff_z:.1f} MAD)"
        )
    else:
        payoff = f"Abrupt or unverified payoff (tail={payoff_z:.1f} MAD)"
        risks.append("uncertain_payoff")

    sel_reason = f"{category}: audio={loud_z:.1f} MAD, scene={scene_z:.1f} MAD, reaction={rx_score:.2f}, state={c_state}"
    return category, hook, payoff, sorted(set(risks)), sel_reason


def score_highlight_windows(
    db_series: np.ndarray,
    scene_series: np.ndarray,
    duration_seconds: float,
    words: list[tuple[float, float, str]] | None = None,
    hop: float = 0.25,
    scene_fps: float = 2.0,
    target_duration: float = 28.0,
    min_duration: float = 15.0,
    max_duration: float = 45.0,
    max_candidates: int = 5,
    density: Literal["low", "normal", "high"] = "normal",
    dedupe_iou: float = 0.4,
    content_analyzer: ContentWindowAnalyzer | None = None,
    media_path: str = "",
    analysis_ms: float = 0.0,
    diagnostics: list[str] | None = None,
    min_score_threshold: float = 0.0,
    strict_quality: bool = False,
    vad_spans: list[tuple[float, float]] | None = None,
) -> HighlightSuggestionResult:
    """Rank non-overlapping highlight intervals with content-state review flags and signal breakdown."""
    diags = list(diagnostics or [])
    eff_dedupe = max(0.05, min(0.9, float(dedupe_iou)))
    if density == "low":
        eff_max = max(1, round(max_candidates * 0.6))
        eff_dedupe = min(eff_dedupe, 0.22)
    elif density == "high":
        eff_max = min(12, max(max_candidates, round(max_candidates * 1.5)))
        eff_dedupe = max(eff_dedupe, 0.55)
    else:
        eff_max = max(1, max_candidates)

    if duration_seconds <= 1.0:
        return HighlightSuggestionResult(
            media_path=media_path,
            source_duration_seconds=round(duration_seconds, 2),
            analysis_ms=round(analysis_ms, 1),
            target_duration_seconds=target_duration,
            min_duration_seconds=min_duration,
            max_duration_seconds=max_duration,
            density=density,
            dedupe_iou=eff_dedupe,
            flagged_count=0,
            candidates=[],
            diagnostics=[*diags, "Recording shorter than 1s; no highlight candidates extracted."],
        )

    safe_min = max(2.0, min(min_duration, duration_seconds))
    safe_target = max(safe_min, min(target_duration, max_duration, duration_seconds))
    safe_max = max(safe_target, min(max_duration, duration_seconds))

    med_db = float(np.median(db_series))
    mad_db = float(np.median(np.abs(db_series - med_db))) + 1.0
    spike_db = np.maximum(0.0, (db_series - med_db) / mad_db)

    if len(scene_series) > 0 and float(np.max(scene_series)) > 0:
        med_sc = float(np.median(scene_series))
        mad_sc = float(np.median(np.abs(scene_series - med_sc))) + 0.5
        spike_sc = np.maximum(0.0, (scene_series - med_sc) / mad_sc)
    else:
        spike_sc = np.zeros(max(1, int(duration_seconds * scene_fps)), dtype=np.float32)

    stride = max(2.0, min(5.0, safe_target / 5.0))
    eval_len = min(duration_seconds, max(safe_min, min(safe_target, 30.0)))
    starts = np.arange(0.0, max(0.1, duration_seconds - eval_len + 0.1), stride)

    word_list = words or []
    scored_windows: list[tuple[float, float, float, float, float, float, float, dict[str, float]]] = []

    for st in starts:
        a_db = int(st / hop)
        b_db = max(a_db + 1, min(len(spike_db), int((st + eval_len) / hop)))
        seg_db = spike_db[a_db:b_db]
        top_n = max(2, len(seg_db) // 8)
        loud_z = float(np.mean(np.sort(seg_db)[-top_n:])) if len(seg_db) else 0.0
        local_peak_offset = int(np.argmax(seg_db)) if len(seg_db) else 0
        peak_sec = min(duration_seconds, float(st) + local_peak_offset * hop)

        a_sc = int(st * scene_fps)
        b_sc = max(a_sc + 1, min(len(spike_sc), int((st + eval_len) * scene_fps)))
        seg_sc = spike_sc[a_sc:b_sc]
        sc_top = max(2, len(seg_sc) // 6)
        scene_z = float(np.mean(np.sort(seg_sc)[-sc_top:])) if len(seg_sc) else 0.0

        win_words = [w for w in word_list if st <= w[0] < st + eval_len]
        speech_density = len(win_words) / max(1.0, eval_len)
        rx_score = score_reaction_tokens(win_words)

        w_audio = 0.55 * min(4.0, loud_z)
        w_scene = 0.35 * min(4.0, scene_z)
        w_speech = 0.25 * min(3.0, speech_density)
        w_react = 0.45 * rx_score
        voice = sum(max(0., min(st+eval_len, b) - max(st, a)) for a,b in (vad_spans or []))
        # Acoustic activity supports ranking even when the words were withheld.
        # A speech detector cannot identify the speaker or prove a reaction.
        w_voice = .55 * min(1., voice / max(1., eval_len))
        raw = w_audio + w_scene + w_speech + w_react + w_voice
        denom = max(1e-6, raw)
        contrib = {
            "audio_energy": round(w_audio / denom, 3),
            "scene_change": round(w_scene / denom, 3),
            "speech_density": round(w_speech / denom, 3),
            "voice_activity": round(w_voice / denom, 3),
            "reaction_phrases": round(w_react / denom, 3),
        }
        norm_score = round(min(0.99, max(0.05, raw / 4.2)), 3)
        scored_windows.append((norm_score, float(st), peak_sec, loud_z, scene_z, speech_density, rx_score, contrib))

    scored_windows.sort(key=lambda item: (item[0], -item[1]), reverse=True)

    # First select deduplicated pool (larger than eff_max so OBS/black demotions surface real gameplay!)
    pool_limit = min(len(scored_windows), max(eff_max * 2, eff_max + 4))
    pool: list[tuple[float, float, float, float, float, float, float, float, dict[str, float]]] = []
    chosen_ranges: list[tuple[float, float]] = []

    for norm_score, _, peak_sec, loud_z, scene_z, speech_density, rx_score, contrib in scored_windows:
        if len(pool) >= pool_limit:
            break
        s_sec, e_sec = find_dynamic_boundaries(
            word_list,
            db_series,
            hop,
            peak_sec,
            duration_seconds,
            min_len=safe_min,
            max_len=safe_max,
            default_len=safe_target,
            motion_series=scene_series,
            motion_fps=scene_fps,
        )
        overlaps = any(not _overlap_allowed(s_sec, e_sec, cs, ce, eff_dedupe) for cs, ce in chosen_ranges)
        if overlaps:
            continue
        chosen_ranges.append((s_sec, e_sec))
        pool.append((norm_score, s_sec, e_sec, peak_sec, loud_z, scene_z, speech_density, rx_score, contrib))

    enriched: list[
        tuple[
            float,
            float,
            float,
            float,
            float,
            float,
            float,
            float,
            dict[str, float],
            ContentState,
            float,
            list[ReviewFlag],
            list[str],
            float,
            float,
            np.ndarray,
        ]
    ] = []
    accepted_hists: list[np.ndarray] = []

    for norm_score, s_sec, e_sec, peak_sec, loud_z, scene_z, speech_density, rx_score, contrib in pool:
        opening_z, payoff_z = _boundary_energy_evidence(spike_db, hop, s_sec, e_sec, peak_sec)
        c_state: ContentState = "gameplay"
        c_conf = 0.75
        flags: list[ReviewFlag] = []
        state_notes: list[str] = []
        hist = np.zeros(32, dtype=np.float32)
        if content_analyzer is not None:
            c_state, c_conf, flags, state_notes, hist = content_analyzer(s_sec, e_sec)
            # Redundant visual check against previously seen top intervals
            if hist.sum() > 0.5 and accepted_hists:
                max_sim = max(float(np.minimum(hist, h0).sum()) for h0 in accepted_hists)
                if max_sim >= 0.985 and c_state == "gameplay":
                    c_state = "redundant"
                    flags = [*flags, "redundant_footage"]
                    state_notes.append(f"Visual distribution closely matches earlier candidate ({max_sim:.3f})")
            if hist.sum() > 0.5:
                accepted_hists.append(hist)

        # Exception: allow genuinely entertaining conversation/reaction during an otherwise low-value visual state
        adj_score = norm_score
        if c_conf >= 0.75 and c_state in ("obs_interface", "loading_or_black"):
            if rx_score >= 0.8 and speech_density >= 0.6:
                adj_score = round(max(0.05, norm_score * 0.78), 3)
                state_notes.append("Reaction/conversation exception applied despite non-gameplay visuals")
            else:
                adj_score = round(max(0.03, norm_score * 0.42), 3)
        elif c_conf >= 0.75 and c_state in ("desktop_ui", "menu_screen", "afk_static", "redundant", "mixed"):
            if rx_score >= 0.8 and speech_density >= 0.6:
                adj_score = round(max(0.05, norm_score * 0.82), 3)
                state_notes.append("Reaction/conversation exception applied despite static/UI state")
            else:
                adj_score = round(max(0.04, norm_score * 0.60), 3)

        # Small explainable adjustments reward an early opening hook and a resolved post-peak payoff.
        # They remain bounded so content-state demotion and static heuristics still dominate.
        hook_rel = max(0.0, peak_sec - s_sec)
        tail_len = max(0.0, e_sec - peak_sec)
        boundary_adj = 0.0
        if hook_rel <= 4.5 and (opening_z >= 0.55 or rx_score > 0.30):
            boundary_adj += 0.030
        elif hook_rel <= 7.0 and opening_z >= 0.75:
            boundary_adj += 0.020
        elif hook_rel >= 8.0 and opening_z < 0.25 and rx_score < 0.30:
            boundary_adj -= 0.025
        if tail_len >= 2.0 and payoff_z >= 0.45:
            boundary_adj += 0.020
        elif tail_len < 1.5:
            boundary_adj -= 0.020
        adj_score = round(max(0.03, min(0.99, adj_score + boundary_adj)), 3)

        enriched.append(
            (
                adj_score,
                norm_score,
                s_sec,
                e_sec,
                peak_sec,
                loud_z,
                scene_z,
                speech_density,
                rx_score,
                contrib,
                c_state,
                c_conf,
                flags,
                state_notes,
                opening_z,
                payoff_z,
            )
        )

    enriched.sort(key=lambda item: (item[0], -item[2]), reverse=True)

    candidates: list[HighlightCandidate] = []
    flagged_count = 0
    for (
        adj_score,
        _raw_score,
        s_sec,
        e_sec,
        peak_sec,
        loud_z,
        scene_z,
        speech_density,
        rx_score,
        contrib,
        c_state,
        c_conf,
        flags,
        state_notes,
        opening_z,
        payoff_z,
    ) in enriched[:eff_max]:
        eff_thresh = max(min_score_threshold, 0.34 if strict_quality else 0.0)
        if adj_score < eff_thresh:
            diags.append(
                f"Rejected weak candidate {s_sec:.1f}s–{e_sec:.1f}s (score={adj_score:.2f} < threshold={eff_thresh:.2f})."
            )
            continue
        if strict_quality and c_state in ("obs_interface", "loading_or_black", "afk_static", "menu_screen") and rx_score < 0.8:
            diags.append(f"Rejected non-highlight [{c_state}] interval {s_sec:.1f}s–{e_sec:.1f}s.")
            continue

        reasons: list[str] = []
        if loud_z >= 1.0:
            reasons.append(f"Audio energy spike (+{loud_z:.1f} MAD) near {peak_sec:.1f}s")
        else:
            reasons.append(f"Active segment balanced near {peak_sec:.1f}s (audio {loud_z:.1f} MAD)")
        if scene_z >= 0.8:
            reasons.append(f"Elevated visual transition/action density (+{scene_z:.1f} MAD)")
        if rx_score > 0.2:
            reasons.append(f"Detected reaction speech phrase density ({rx_score:.2f})")
        reasons.append(f"Sentence/silence boundaries ({s_sec:.1f}s–{e_sec:.1f}s)")
        if vad_spans:
            voiced = sum(max(0., min(e_sec,b)-max(s_sec,a)) for a,b in vad_spans)
            reasons.append(f"VAD {voiced:.2f}s of {e_sec-s_sec:.2f}s, speaker and semantics unverified")
        reasons.extend(state_notes)
        if flags:
            flagged_count += 1
            diags.append(
                f"Candidate {s_sec:.1f}s–{e_sec:.1f}s flagged [{c_state}] ({', '.join(flags)}); manual override kept."
            )

        category, hook_ass, payoff_ass, rej_risks, sel_reason = _classify_highlight_semantics(
            c_state, loud_z, scene_z, speech_density, rx_score, flags, s_sec, e_sec, peak_sec,
            opening_z=opening_z, payoff_z=payoff_z,
        )

        candidates.append(
            HighlightCandidate(
                rank=len(candidates) + 1,
                start_seconds=s_sec,
                end_seconds=e_sec,
                duration_seconds=round(e_sec - s_sec, 2),
                peak_seconds=round(peak_sec, 2),
                heuristic_score=adj_score,
                signals=HighlightSignalBreakdown(
                    audio_energy_z=round(loud_z, 2),
                    speech_density=round(speech_density, 2),
                    reaction_score=round(rx_score, 2),
                    scene_change_density=round(scene_z, 2),
                ),
                signal_contributions=contrib,
                content_state=c_state,
                content_state_confidence=round(c_conf, 2),
                review_flags=flags,
                reasons=reasons,
                category=category,
                hook_assessment=hook_ass,
                payoff_assessment=payoff_ass,
                rejection_risks=rej_risks,
                selection_reason=sel_reason,
            )
        )

    if strict_quality and not candidates:
        diags.append("Zero clips met strict highlight quality threshold; manual selection remains available.")

    return HighlightSuggestionResult(
        media_path=media_path,
        source_duration_seconds=round(duration_seconds, 2),
        analysis_ms=round(analysis_ms, 1),
        target_duration_seconds=safe_target,
        min_duration_seconds=safe_min,
        max_duration_seconds=safe_max,
        density=density,
        dedupe_iou=eff_dedupe,
        flagged_count=flagged_count,
        candidates=candidates,
        diagnostics=diags,
    )


def suggest_highlights(
    input_path: str | Path,
    target_duration_seconds: float = 28.0,
    min_duration_seconds: float = 15.0,
    max_duration_seconds: float = 45.0,
    candidate_count: int = 5,
    include_speech: bool = False,
    density: Literal["low", "normal", "high"] = "normal",
    dedupe_iou: float = 0.4,
    ffmpeg_bin: str = "ffmpeg",
    ffprobe_bin: str = "ffprobe",
    strict_quality: bool = False,
) -> HighlightSuggestionResult:
    """Analyze a local recording using audio RMS energy, scene deltas, content state, and optional speech."""
    from .content_state import inspect_interval
    from .captions_asr import extract_audio_pcm_16k, transcribe_clip_interval

    t0 = time.perf_counter()
    dna = load_editing_dna_policy()
    path = Path(input_path)
    probe = probe_media(path, ffprobe_bin=ffprobe_bin)
    dur = probe.duration_seconds
    diags: list[str] = [f"EditingDNA v{dna.version} continuity & hook/payoff ranking applied."]

    vad_spans: list[tuple[float, float]] = []
    if probe.has_audio and dur > 0.5:
        pcm = extract_audio_pcm_16k(path, 0.0, dur, ffmpeg_bin=ffmpeg_bin)
        db_series = compute_audio_rms_series(pcm, hop=0.25)
        if include_speech:
            from faster_whisper.vad import VadOptions, get_speech_timestamps
            vad = VadOptions(min_speech_duration_ms=200, min_silence_duration_ms=350, speech_pad_ms=80)
            # Limit inference memory for long recordings.
            for off in range(0, len(pcm), 16000*60):
                spans = get_speech_timestamps(pcm[off:off+16000*60], vad)
                vad_spans.extend(((off+x["start"])/16000, (off+x["end"])/16000) for x in spans)
            diags.append(f"Local speech activity: {len(vad_spans)} spans")
    else:
        diags.append("No usable audio track; scoring relies on visual scene activity only.")
        db_series = np.zeros(max(2, int(dur / 0.25)), dtype=np.float32)

    scene_series, eff_scene_fps = extract_scene_change_series(path, dur, sample_fps=2.0, ffmpeg_bin=ffmpeg_bin)

    def _window_analyzer(s: float, e: float) -> tuple[ContentState, float, list[ReviewFlag], list[str], np.ndarray]:
        return sample_window_content_state(path, s, e, sample_count=6)

    words_tuples: list[tuple[float, float, str]] = []
    prelim = score_highlight_windows(
        db_series=db_series,
        scene_series=scene_series,
        duration_seconds=dur,
        words=None,
        vad_spans=vad_spans,
        scene_fps=eff_scene_fps,
        target_duration=target_duration_seconds,
        min_duration=min_duration_seconds,
        max_duration=max_duration_seconds,
        max_candidates=candidate_count,
        density=density,
        dedupe_iou=dedupe_iou,
        content_analyzer=_window_analyzer,
        media_path=str(path.resolve()),
        diagnostics=diags,
        strict_quality=strict_quality,
    )

    def qualify(result: HighlightSuggestionResult) -> HighlightSuggestionResult:
        kept = []
        result.diagnostics.extend(note for note in diags if note not in result.diagnostics)
        for cand in result.candidates:
            s, e = cand.start_seconds, cand.end_seconds
            scan = inspect_interval(path, s, e-s, fps=8, ffmpeg=ffmpeg_bin, ocr=strict_quality)
            result.diagnostics.append(f"{s:.2f}s interface OCR {scan.ocr_status} ({scan.ocr_ms}ms)")
            risks = set(scan.states)
            menu = risks & scan.SOFT_DEMOTERS
            interface = menu & {"possible_buy_menu", "menu_or_scoreboard", "scoreboard", "loadout", "idle_or_lobby"}
            dialogue = cand.signals.reaction_score >= .6 or cand.signals.speech_density >= .8
            if scan.blockers or (strict_quality and interface) or (strict_quality and not dialogue and (
                menu or not scan.events or (cand.signals.scene_change_density < .4 and not cand.signal_contributions.get("voice_activity"))
                or cand.content_state in {"desktop_ui", "obs_interface",
                "menu_screen", "afk_static", "loading_or_black", "redundant"}
            )):
                result.diagnostics.append(f"Rejected {s:.2f}-{e:.2f}s: {scan.evidence() or [cand.content_state, 'insufficient corroboration']}")
                continue
            cand.reasons.extend(scan.evidence())
            cand.reasons.append(f"Check setup / peak / recovery at {scan.batch(s,e)}s. Motion and HUD deltas {scan.events[:2]}")
            cand.rejection_risks.extend(sorted(risks))
            if menu and dialogue:
                cand.selection_reason += " | Dialogue exception, verify before use"
            cand.rank = len(kept)+1
            kept.append(cand)
        if not kept:
            result.diagnostics.append("No suitable windows remain after temporal review.")
        if strict_quality and __import__("os").environ.get("OSC_EDITING_DNA_V2") == "1":
            # Re-rank rather than invent semantic events from loudness or motion.
            def editorial_rank(c):
                risks = set(c.rejection_risks)
                return c.heuristic_score - 0.15 * ("weak_opening_hook" in risks) - 0.12 * ("uncertain_payoff" in risks)
            kept.sort(key=editorial_rank, reverse=True)
            for index, candidate in enumerate(kept, 1):
                candidate.rank = index
            result.diagnostics.append("V2 strict ranking: weak opening and uncertain payoff penalties; semantic outcome unverified.")
        result.candidates = kept
        result.flagged_count = sum(bool(c.review_flags or c.rejection_risks) for c in kept)
        result.analysis_ms = round((time.perf_counter()-t0)*1000, 1)
        return result

    if include_speech and probe.has_audio and prelim.candidates:
        for cand in prelim.candidates[: min(3, len(prelim.candidates))]:
            try:
                tx = transcribe_clip_interval(
                    path,
                    start_seconds=cand.start_seconds,
                    end_seconds=cand.end_seconds,
                    model_name="base",
                    ffmpeg_bin=ffmpeg_bin,
                    ffprobe_bin=ffprobe_bin,
                )
                if not tx.cues or all(c.needs_review for c in tx.cues):
                    diags.append(f"NEEDS_REVIEW: excluded uncertain speech near {cand.start_seconds}s")
                    continue
                for w in tx.words:
                    if not any(not c.needs_review and c.start_seconds <= w.start_seconds < c.end_seconds for c in tx.cues):
                        continue
                    words_tuples.append(
                        (cand.start_seconds + w.start_seconds, cand.start_seconds + w.end_seconds, w.word)
                    )
            except Exception as exc:
                diags.append(f"Optional speech scoring failed on {cand.start_seconds}-{cand.end_seconds}s: {exc}")

        if words_tuples:
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            return qualify(score_highlight_windows(
                db_series=db_series,
                scene_series=scene_series,
                duration_seconds=dur,
                words=words_tuples,
                vad_spans=vad_spans,
                scene_fps=eff_scene_fps,
                target_duration=target_duration_seconds,
                min_duration=min_duration_seconds,
                max_duration=max_duration_seconds,
                max_candidates=candidate_count,
                density=density,
                dedupe_iou=dedupe_iou,
                content_analyzer=_window_analyzer,
                media_path=str(path.resolve()),
                analysis_ms=elapsed_ms,
                diagnostics=diags,
                strict_quality=strict_quality,
            ))

    return qualify(prelim)
