"""Local YuNet-based persistent facecam detection & PiP overlay boundary refinement.

Selectively adapts multi-frame corner-cluster heuristics (MIT reference: clip.py
by AnIntellectualBeing) and upgrades them with edge-seam refinement, explicit
in-game vs overlay discrimination, uncertainty reporting, and missing-model safety.
"""

from __future__ import annotations

import hashlib
import math
import os
import time
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from osc_contracts import (
    FacecamDetectionResult,
    FacecamFallbackReason,
    NormalizedRect,
    SuggestedComposition,
)

from .overlays import even_int
from .probe import probe_media

YUNET_FILENAME = "face_detection_yunet_2023mar.onnx"
YUNET_SHA256 = "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"
YUNET_URL = (
    "https://github.com/opencv/opencv_zoo/raw/main/models/"
    "face_detection_yunet/face_detection_yunet_2023mar.onnx"
)


@dataclass(frozen=True)
class FaceDetectionSample:
    frame_index: int
    timestamp: float
    x: float
    y: float
    w: float
    h: float
    score: float
    zone: str


def default_models_dir() -> Path:
    env_dir = os.environ.get("OSC_MODELS_DIR")
    if env_dir:
        return Path(env_dir).expanduser().resolve()
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local"))
        return base / "OpenStreamClipper" / "models"
    return Path(os.environ.get("XDG_CACHE_HOME") or (Path.home() / ".cache")) / "open-stream-clipper" / "models"


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def resolve_yunet_model_path(allow_download: bool = False) -> Path | None:
    """Locate verified local YuNet ONNX weights; never returns LFS pointers or corrupt blobs."""
    candidates: list[Path] = [default_models_dir() / YUNET_FILENAME]
    local_env = os.environ.get("OSC_LOCAL_DIR")
    if local_env:
        candidates.insert(0, Path(local_env) / "models" / YUNET_FILENAME)

    for cand in candidates:
        if cand.is_file() and cand.stat().st_size > 100_000:
            if _sha256_file(cand) == YUNET_SHA256:
                return cand

    if not allow_download:
        return None

    target = candidates[0]
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_suffix(".part")
    try:
        urllib.request.urlretrieve(YUNET_URL, str(tmp))
        if tmp.stat().st_size < 100_000 or _sha256_file(tmp) != YUNET_SHA256:
            tmp.unlink(missing_ok=True)
            return None
        os.replace(tmp, target)
        return target
    except Exception:
        tmp.unlink(missing_ok=True)
        return None


def classify_face_zone(
    cx_norm: float,
    cy_norm: float,
    w_norm: float,
    h_norm: float,
    frame_aspect: float,
) -> str:
    """Distinguish likely webcam PiP zones from center-screen gameplay faces."""
    if frame_aspect <= 0.85:
        if cy_norm < 0.36:
            if cx_norm < 0.38:
                return "top-left"
            if cx_norm > 0.62:
                return "top-right"
            return "top-stack"
        if cy_norm > 0.64:
            if cx_norm < 0.38:
                return "bottom-left"
            if cx_norm > 0.62:
                return "bottom-right"
            return "bottom-stack"
        return "in-game-center"

    # Corner zones (most desktop streamers)
    if cx_norm < 0.38 and cy_norm < 0.38:
        return "top-left"
    if cx_norm > 0.62 and cy_norm < 0.38:
        return "top-right"
    if cx_norm < 0.38 and cy_norm > 0.62:
        return "bottom-left"
    if cx_norm > 0.62 and cy_norm > 0.62:
        return "bottom-right"
    # Side-docked webcams (vertical strip left/right)
    if cx_norm < 0.24 and w_norm < 0.16:
        return "left-edge"
    if cx_norm > 0.76 and w_norm < 0.16:
        return "right-edge"
    return "in-game-center"


def compute_canny_edge_persistence(
    frames_gray: list[np.ndarray],
    analysis_width: int = 640,
) -> tuple[np.ndarray, float]:
    """Accumulate binary Canny edge maps across sampled frames (width <= analysis_width)."""
    import cv2

    if not frames_gray:
        return np.zeros((1, 1), dtype=np.float32), 1.0
    src_h, src_w = frames_gray[0].shape[:2]
    scale = min(1.0, float(analysis_width) / max(1, src_w))
    pw = max(32, int(round(src_w * scale)))
    ph = max(32, int(round(src_h * scale)))
    acc = np.zeros((ph, pw), dtype=np.float32)
    for g in frames_gray:
        resized = cv2.resize(g, (pw, ph), interpolation=cv2.INTER_AREA) if g.shape[:2] != (ph, pw) else g
        edges = cv2.Canny(resized, 60, 160).astype(np.float32) / 255.0
        acc += edges
    return acc / float(len(frames_gray)), scale


def _band_edge_scores(
    persistence: np.ndarray,
    xl: float,
    xr: float,
    yt: float,
    yb: float,
) -> tuple[float, float, dict[str, float]]:
    """Sample +/-2 px bands around rectangle sides (handles 2-4 px stream borders)."""
    ph, pw = persistence.shape
    xi0, xi1 = int(round(xl)), int(round(xr))
    yi0, yi1 = int(round(yt)), int(round(yb))
    xa, xb = max(0, min(xi0, xi1)), min(pw, max(xi0, xi1) + 1)
    ya, yb_ = max(0, min(yi0, yi1)), min(ph, max(yi0, yi1) + 1)
    if xb - xa < 4 or yb_ - ya < 4:
        return 0.0, 0.0, {}

    def _bx(x: int) -> np.ndarray:
        return persistence[:, max(0, x - 2) : min(pw, x + 3)].max(axis=1)

    def _by(y: int) -> np.ndarray:
        return persistence[max(0, y - 2) : min(ph, y + 3), :].max(axis=0)

    edges = {
        "left": float(_bx(xi0)[ya:yb_].mean()),
        "right": float(_bx(xi1)[ya:yb_].mean()),
        "top": float(_by(yi0)[xa:xb].mean()),
        "bottom": float(_by(yi1)[xa:xb].mean()),
    }
    return float(np.mean(list(edges.values()))), float(min(edges.values())), edges


def _refine_seed_canny(
    persistence: np.ndarray,
    scale: float,
    box_px: tuple[int, int, int, int],
    frame_w: int,
    frame_h: int,
    search_frac: float = 0.025,
    pinned_sides: set[str] | None = None,
    min_box_w: int = 64,
    min_box_h: int = 64,
) -> tuple[tuple[int, int, int, int], float, dict[str, float]]:
    """Bounded +/-2 px band Canny seed refinement around initial box estimate without shrinking onto interior clutter."""
    ph, pw = persistence.shape
    if pw < 16 or ph < 16:
        return box_px, 0.0, {}

    pinned = pinned_sides or set()
    bx, by, bw, bh = box_px
    xl = bx * scale
    xr = (bx + bw) * scale
    yt = by * scale
    yb = (by + bh) * scale
    radius_x = max(3.0, min(18.0, search_frac * pw))
    radius_y = max(3.0, min(18.0, search_frac * ph))

    def _col(xv: float) -> np.ndarray:
        xi = int(round(xv))
        return persistence[:, max(0, xi - 2) : min(pw, xi + 3)].max(axis=1)

    def _row(yv: float) -> np.ndarray:
        yi = int(round(yv))
        return persistence[max(0, yi - 2) : min(ph, yi + 3), :].max(axis=0)

    def _best(v0: float, radius: float, val_len: int, slice_len: int, fn, lo: int, hi: int) -> float:
        a = max(0, int(round(v0 - radius)))
        b = min(val_len - 1, int(round(v0 + radius)))
        lc = max(0, lo)
        hc = min(slice_len, hi + 1)
        if b < a or hc <= lc:
            return float(np.clip(v0, 0, val_len - 1))
        scores = [float(fn(v)[lc:hc].mean()) for v in range(a, b + 1)]
        best_pos = a + int(np.argmax(scores))
        # Only move from Sobel-snapped initial boundary if strong persistent Canny evidence exists
        if max(scores) < 0.42:
            return float(np.clip(v0, 0, val_len - 1))
        return float(best_pos)

    for _ in range(2):
        ya, yb_ = max(0, int(round(yt))), min(ph - 1, int(round(yb)))
        xa, xb = max(0, int(round(xl))), min(pw - 1, int(round(xr)))
        if "left" not in pinned:
            xl = _best(xl, radius_x, pw, ph, _col, ya, yb_)
        if "right" not in pinned:
            xr = _best(xr, radius_x, pw, ph, _col, ya, yb_)
        if "top" not in pinned:
            yt = _best(yt, radius_y, ph, pw, _row, xa, xb)
        if "bottom" not in pinned:
            yb = _best(yb, radius_y, ph, pw, _row, xa, xb)

    rx0 = max(0, int(round(xl / scale)))
    ry0 = max(0, int(round(yt / scale)))
    rx1 = min(frame_w, int(round(xr / scale)))
    ry1 = min(frame_h, int(round(yb / scale)))
    rw = rx1 - rx0
    rh = ry1 - ry0

    mean_e, min_e, side_edges = _band_edge_scores(persistence, xl, xr, yt, yb)
    orig_mean, _, orig_edges = _band_edge_scores(
        persistence, bx * scale, (bx + bw) * scale, by * scale, (by + bh) * scale
    )
    if (
        mean_e >= 0.45
        and min_e >= 0.25
        and rw >= max(min_box_w, int(round(bw * 0.78)))
        and rh >= max(min_box_h, int(round(bh * 0.78)))
    ):
        return (rx0, ry0, rw, rh), round(mean_e, 3), side_edges

    return box_px, round(orig_mean, 3), orig_edges


def _snap_aspect_label(ratio: float) -> str:
    if abs(ratio - 16.0 / 9.0) <= 0.16:
        return "16:9"
    if abs(ratio - 4.0 / 3.0) <= 0.14:
        return "4:3"
    if abs(ratio - 1.0) <= 0.12:
        return "1:1"
    return "source"


def _refine_overlay_box_from_frames(
    frames_gray: list[np.ndarray],
    placement: str,
    mx: float,
    my: float,
    med_w: float,
    med_h: float,
    frame_w: int,
    frame_h: int,
) -> tuple[tuple[int, int, int, int], str, float | None, str]:
    """Refine face cluster into crisp PiP boundaries via multi-frame Sobel + Canny persistence."""
    is_portrait = (frame_w / max(1, frame_h)) <= 0.85
    is_stack = placement in {"top-stack", "bottom-stack"}
    # Corner cams on portrait video should NOT default to full-width 85-100% stack dimensions!
    base_w = max(med_w * 3.6, frame_w * (0.85 if is_stack else (0.45 if is_portrait else 0.19)))
    base_w = min(base_w, frame_w * (1.0 if is_stack else (0.68 if is_portrait else 0.36)))
    base_h = max(med_h * 2.1, base_w * (0.48 if is_stack else 9.0 / 16.0))
    base_h = min(base_h, frame_h * 0.42)

    if not frames_gray:
        bx = max(0, min(frame_w - 4, round(mx - base_w / 2)))
        by = max(0, min(frame_h - 4, round(my - base_h / 2)))
        bw = min(frame_w - bx, even_int(base_w))
        bh = min(frame_h - by, even_int(base_h))
        return (bx, by, bw, bh), "face-geometry fallback (no pixel buffer)", None, placement

    import cv2

    # Compute mean Sobel gradients across sampled frames; straight overlay borders persist!
    gx_accum = np.zeros((frame_h, frame_w), dtype=np.float32)
    gy_accum = np.zeros((frame_h, frame_w), dtype=np.float32)
    for g in frames_gray:
        if g.shape[:2] != (frame_h, frame_w):
            g = cv2.resize(g, (frame_w, frame_h), interpolation=cv2.INTER_AREA)
        sx = np.abs(cv2.Sobel(g, cv2.CV_32F, 1, 0, ksize=3))
        sy = np.abs(cv2.Sobel(g, cv2.CV_32F, 0, 1, ksize=3))
        gx_accum += sx
        gy_accum += sy
    gx_mean = gx_accum / len(frames_gray)
    gy_mean = gy_accum / len(frames_gray)

    def _find_vertical_seam(x_start: int, x_end: int, y0: int, y1: int) -> tuple[int | None, float]:
        xs0 = max(2, min(frame_w - 3, x_start))
        xs1 = max(xs0 + 1, min(frame_w - 2, x_end))
        strip = gx_mean[max(0, y0) : max(y0 + 10, min(frame_h, y1)), xs0:xs1]
        if strip.size == 0:
            return None, 0.0
        # Look for columns with consistent vertical edge energy
        col_med = np.median(strip, axis=0)
        col_p75 = np.percentile(strip, 75, axis=0)
        score = col_med * 0.65 + col_p75 * 0.35
        best_idx = int(np.argmax(score))
        peak = float(score[best_idx])
        baseline = float(np.median(score)) + 1e-3
        if peak >= max(18.0, baseline * 2.2):
            return xs0 + best_idx, peak
        return None, peak

    def _find_horizontal_seam(y_start: int, y_end: int, x0: int, x1: int) -> tuple[int | None, float]:
        ys0 = max(2, min(frame_h - 3, y_start))
        ys1 = max(ys0 + 1, min(frame_h - 2, y_end))
        strip = gy_mean[ys0:ys1, max(0, x0) : max(x0 + 10, min(frame_w, x1))]
        if strip.size == 0:
            return None, 0.0
        row_med = np.median(strip, axis=1)
        row_p75 = np.percentile(strip, 75, axis=1)
        score = row_med * 0.65 + row_p75 * 0.35
        best_idx = int(np.argmax(score))
        peak = float(score[best_idx])
        baseline = float(np.median(score)) + 1e-3
        if peak >= max(18.0, baseline * 2.2):
            return ys0 + best_idx, peak
        return None, peak

    notes: list[str] = []
    min_rx = min(frame_w, max(round(mx + med_w * 0.55), round(frame_w * 0.14)))
    max_lx = max(0, min(round(mx - med_w * 0.55), round(frame_w * 0.86)))
    min_by = min(frame_h, max(round(my + med_h * 0.45), round(frame_h * 0.14)))
    max_ty = max(0, min(round(my - med_h * 0.45), round(frame_h * 0.86)))

    x_band_a = max(0, round(mx - base_w * 0.45))
    x_band_b = min(frame_w, round(mx + base_w * 0.45))
    y_band_a = max(0, round(my - base_h * 0.45))
    y_band_b = min(frame_h, round(my + base_h * 0.45))

    if placement in {"top-left", "bottom-left", "left-edge"}:
        # Left edge: look for seam if indented, else snap flush to x=0
        left_seam, _ = _find_vertical_seam(4, max(6, round(mx - med_w * 0.55)), y_band_a, y_band_b)
        x0 = left_seam if (left_seam is not None and left_seam > round(frame_w * 0.015)) else 0
        max_right_search = round(frame_w * (0.72 if is_portrait else 0.45))
        right_seam, r_pk = _find_vertical_seam(
            max(x0 + round(med_w * 1.4), round(mx + med_w * 0.6)),
            min(max_right_search, round(mx + med_w * 4.2)),
            y_band_a,
            y_band_b,
        )
        if right_seam is not None:
            x1 = right_seam
            notes.append(f"right seam x={x1} (edge={r_pk:.1f})")
        else:
            x1 = min(frame_w, x0 + round(base_w))
    elif placement in {"top-right", "bottom-right", "right-edge"}:
        right_seam, _ = _find_vertical_seam(round(mx + med_w * 0.55), frame_w - 4, y_band_a, y_band_b)
        x1 = right_seam if (right_seam is not None and (frame_w - right_seam) > round(frame_w * 0.015)) else frame_w
        min_left_search = round(frame_w * (0.25 if is_portrait else 0.55))
        left_seam, l_pk = _find_vertical_seam(
            max(min_left_search, round(mx - med_w * 4.2)),
            min(x1 - round(med_w * 1.4), round(mx - med_w * 0.6)),
            y_band_a,
            y_band_b,
        )
        if left_seam is not None:
            x0 = left_seam
            notes.append(f"left seam x={x0} (edge={l_pk:.1f})")
        else:
            x0 = max(0, x1 - round(base_w))
    else:
        # Stacked top/bottom: still check if crisp vertical inset seams bound a narrower centered panel!
        left_seam, l_pk = _find_vertical_seam(6, max(8, round(mx - med_w * 0.55)), y_band_a, y_band_b)
        right_seam, r_pk = _find_vertical_seam(
            min(frame_w - 6, round(mx + med_w * 0.55)), frame_w - 6, y_band_a, y_band_b
        )
        x0 = left_seam if (left_seam is not None and left_seam > round(frame_w * 0.04)) else 0
        x1 = right_seam if (right_seam is not None and (frame_w - right_seam) > round(frame_w * 0.04)) else frame_w
        if x0 > 0:
            notes.append(f"left seam x={x0} (edge={l_pk:.1f})")
        if x1 < frame_w:
            notes.append(f"right seam x={x1} (edge={r_pk:.1f})")

    if "top" in placement:
        top_seam, _ = _find_horizontal_seam(4, max(6, round(my - med_h * 0.45)), max(x0, x_band_a), min(x1, x_band_b))
        y0 = top_seam if (top_seam is not None and top_seam > round(frame_h * 0.015)) else 0
        bot_seam, b_pk = _find_horizontal_seam(
            max(y0 + round(med_h * 1.15), round(my + med_h * 0.45)),
            min(round(frame_h * 0.45), round(my + med_h * 2.8)),
            max(x0, x_band_a),
            min(x1, x_band_b),
        )
        if bot_seam is not None:
            y1 = bot_seam
            notes.append(f"bottom seam y={y1} (edge={b_pk:.1f})")
        else:
            y1 = min(frame_h, y0 + round((x1 - x0) * 9.0 / 16.0))
    elif "bottom" in placement:
        bot_seam, _ = _find_horizontal_seam(round(my + med_h * 0.45), frame_h - 4, max(x0, x_band_a), min(x1, x_band_b))
        y1 = bot_seam if (bot_seam is not None and (frame_h - bot_seam) > round(frame_h * 0.015)) else frame_h
        top_seam, t_pk = _find_horizontal_seam(
            max(round(frame_h * 0.55), round(my - med_h * 2.8)),
            min(y1 - round(med_h * 1.15), round(my - med_h * 0.45)),
            max(x0, x_band_a),
            min(x1, x_band_b),
        )
        if top_seam is not None:
            y0 = top_seam
            notes.append(f"top seam y={y0} (edge={t_pk:.1f})")
        else:
            y0 = max(0, y1 - round((x1 - x0) * 9.0 / 16.0))
    else:
        y0 = max(0, round(my - base_h / 2))
        y1 = min(frame_h, y0 + round(base_h))

    # Even-align & clamp cleanly
    bw = even_int(max(64, x1 - x0))
    bh = even_int(max(64, y1 - y0))
    # Sanity guard against wild aspect ratios from accidental interior edges
    if not (is_portrait and is_stack):
        ar = bw / max(1, bh)
        if ar < 0.72 or ar > 2.25:
            bh = even_int(bw * 9.0 / 16.0)
            notes.append("aspect normalized to 16:9")

    bx = max(0, min(frame_w - bw, x0 - (x0 % 2)))
    by = max(0, min(frame_h - bh, y0 - (y0 % 2)))
    bw = min(bw, (frame_w - bx) if (frame_w - bx) % 2 == 0 else (frame_w - bx - 1))
    bh = min(bh, (frame_h - by) if (frame_h - by) % 2 == 0 else (frame_h - by - 1))

    # Stage 2: Bounded multi-frame Canny persistence & +/-2 px coordinate-descent refinement
    pinned: set[str] = set()
    if bx <= 4 or any("left seam" in n for n in notes):
        pinned.add("left")
    if (bx + bw) >= frame_w - 4 or any("right seam" in n for n in notes):
        pinned.add("right")
    if by <= 4 or any("top seam" in n for n in notes):
        pinned.add("top")
    if (by + bh) >= frame_h - 4 or any("bottom seam" in n for n in notes):
        pinned.add("bottom")

    persistence, p_scale = compute_canny_edge_persistence(frames_gray, analysis_width=640)
    (rx, ry, rw, rh), edge_score, _ = _refine_seed_canny(
        persistence,
        p_scale,
        (bx, by, max(2, bw), max(2, bh)),
        frame_w,
        frame_h,
        search_frac=0.025,
        pinned_sides=pinned,
        min_box_w=max(64, int(round(med_w * 1.5))),
        min_box_h=max(64, int(round(med_h * 1.4))),
    )
    bx = max(0, min(frame_w - 4, rx - (rx % 2)))
    by = max(0, min(frame_h - 4, ry - (ry % 2)))
    bw = min(even_int(rw), (frame_w - bx) if (frame_w - bx) % 2 == 0 else (frame_w - bx - 1))
    bh = min(even_int(rh), (frame_h - by) if (frame_h - by) % 2 == 0 else (frame_h - by - 1))
    if edge_score >= 0.45:
        notes.append(f"canny persistence={edge_score:.2f}")

    # Correct portrait placement label when vertical bounds are inset (< 80% canvas width)
    eff_placement = placement
    if is_stack and bw < frame_w * 0.80:
        cx_box = (bx + bw / 2.0) / max(1, frame_w)
        prefix = "top" if "top" in placement else "bottom"
        eff_placement = f"{prefix}-right" if cx_box > 0.55 else (f"{prefix}-left" if cx_box < 0.45 else placement)

    evidence = ", ".join(notes) if notes else "cluster-proportioned fallback (no straight border seam)"
    return (bx, by, max(2, bw), max(2, bh)), evidence, edge_score, eff_placement


def analyze_face_detections(
    samples_faces: list[list[tuple[int, int, int, int, float]]],
    sample_timestamps: list[float],
    frame_w: int,
    frame_h: int,
    frames_gray: list[np.ndarray] | None = None,
    analysis_ms: float = 0.0,
) -> FacecamDetectionResult:
    """Cluster YuNet face detections across sampled frames into structured detection status."""
    n_samples = len(sample_timestamps)
    aspect = frame_w / max(1, frame_h)
    valid_points: list[FaceDetectionSample] = []
    center_ignored = 0

    for idx, (ts, dets) in enumerate(zip(sample_timestamps, samples_faces)):
        for x, y, bw, bh, score in dets:
            wn = bw / max(1, frame_w)
            hn = bh / max(1, frame_h)
            max_wn = 0.55 if aspect <= 0.85 else 0.35
            min_wn = 0.032 if aspect > 0.85 else 0.040
            min_hn = 0.052 if aspect > 0.85 else 0.035
            if wn < min_wn or hn < min_hn or wn > max_wn or hn > 0.45:
                continue
            cx_n = (x + bw / 2.0) / max(1, frame_w)
            cy_n = (y + bh / 2.0) / max(1, frame_h)
            zone = classify_face_zone(cx_n, cy_n, wn, hn, aspect)
            if zone == "in-game-center":
                center_ignored += 1
                continue
            valid_points.append(
                FaceDetectionSample(idx, ts, float(x), float(y), float(bw), float(bh), float(score), zone)
            )

    if not valid_points:
        reason = (
            f"No persistent webcam face detected across {n_samples} sampled frames"
            + (f" ({center_ignored} center-frame gameplay face(s) ignored)." if center_ignored else ".")
        )
        return FacecamDetectionResult(
            status="not_detected",
            confidence=0.88 if center_ignored == 0 else 0.78,
            source_box=None,
            source_pixels=None,
            natural_aspect_ratio=None,
            placement=None,
            sample_timestamps=[round(t, 2) for t in sample_timestamps],
            cluster_frames_matched=0,
            sample_count=n_samples,
            model_available=True,
            analysis_ms=round(analysis_ms, 1),
            reason=reason,
            fallback_reason="no_facecam_detected",
            suggested_composition=SuggestedComposition(
                facecam_enabled=False,
                recommended_preset_id="gameplay-only-9x16",
                recommended_gameplay_source_box=None,
                recommended_facecam_aspect=None,
                notes="No persistent webcam found; recommended Gameplay Only preset.",
            ),
        )

    # Greedy spatial clustering of webcam-zone detections
    clusters: list[list[FaceDetectionSample]] = []
    for pt in sorted(valid_points, key=lambda p: p.score, reverse=True):
        pt_cx = (pt.x + pt.w / 2.0) / frame_w
        pt_cy = (pt.y + pt.h / 2.0) / frame_h
        placed = False
        for cl in clusters:
            cl_cx = float(np.median([(c.x + c.w / 2.0) / frame_w for c in cl]))
            cl_cy = float(np.median([(c.y + c.h / 2.0) / frame_h for c in cl]))
            if abs(pt_cx - cl_cx) <= 0.085 and abs(pt_cy - cl_cy) <= 0.095:
                # Keep one best face per frame inside same cluster (ignores room background person)
                if all(c.frame_index != pt.frame_index for c in cl):
                    cl.append(pt)
                placed = True
                break
        if not placed:
            clusters.append([pt])

    clusters.sort(key=lambda cl: (len(cl), float(np.mean([c.score for c in cl]))), reverse=True)
    best = clusters[0]
    best_frames = len(best)

    # Reject frozen pixel-identical HUD/avatar sprites during moving gameplay
    if frames_gray and best_frames >= 2:
        import cv2

        sorted_best = sorted(best, key=lambda c: c.frame_index)
        roi_diffs: list[float] = []
        global_diffs: list[float] = []
        for a, b in zip(sorted_best, sorted_best[1:]):
            if a.frame_index < len(frames_gray) and b.frame_index < len(frames_gray):
                fa = frames_gray[a.frame_index]
                fb = frames_gray[b.frame_index]
                x0 = max(0, int(round(a.x)))
                y0 = max(0, int(round(a.y)))
                x1 = min(frame_w, max(x0 + 8, int(round(a.x + a.w))))
                y1 = min(frame_h, max(y0 + 8, int(round(a.y + a.h))))
                ra = cv2.resize(fa[y0:y1, x0:x1], (32, 32), interpolation=cv2.INTER_AREA).astype(np.float32)
                rb = cv2.resize(fb[y0:y1, x0:x1], (32, 32), interpolation=cv2.INTER_AREA).astype(np.float32)
                roi_diffs.append(float(np.mean(np.abs(ra - rb))))
                ga = cv2.resize(fa, (64, 36), interpolation=cv2.INTER_AREA).astype(np.float32)
                gb = cv2.resize(fb, (64, 36), interpolation=cv2.INTER_AREA).astype(np.float32)
                global_diffs.append(float(np.mean(np.abs(ga - gb))))
        if roi_diffs and float(np.median(roi_diffs)) < 1.8 and float(np.median(global_diffs)) > 2.0:
            return FacecamDetectionResult(
                status="not_detected",
                confidence=0.84,
                source_box=None,
                source_pixels=None,
                natural_aspect_ratio=None,
                placement=None,
                sample_timestamps=[round(t, 2) for t in sample_timestamps],
                cluster_frames_matched=0,
                sample_count=n_samples,
                model_available=True,
                analysis_ms=round(analysis_ms, 1),
                reason=(
                    f"Ignored static corner portrait across {best_frames}/{n_samples} frames "
                    f"(face-ROI motion MAD={np.median(roi_diffs):.2f} vs gameplay MAD={np.median(global_diffs):.2f})."
                ),
                fallback_reason="no_facecam_detected",
                suggested_composition=SuggestedComposition(
                    facecam_enabled=False,
                    recommended_preset_id="gameplay-only-9x16",
                    recommended_gameplay_source_box=None,
                    recommended_facecam_aspect=None,
                    notes="Static corner HUD/avatar icon ignored; Gameplay Only recommended.",
                ),
            )

    # Check competing distinct corner cluster
    competing = (
        len(clusters) > 1
        and len(clusters[1]) >= max(3, math.floor(best_frames * 0.65))
    )
    std_x = float(np.std([(c.x + c.w / 2.0) / frame_w for c in best]))
    std_y = float(np.std([(c.y + c.h / 2.0) / frame_h for c in best]))
    mean_score = float(np.mean([c.score for c in best]))
    min_req = max(3, math.ceil(n_samples * 0.30)) if n_samples >= 5 else 2

    if competing or best_frames < min_req or std_x > 0.085 or std_y > 0.095:
        why = (
            "multiple competing corner face clusters detected"
            if competing
            else f"only {best_frames}/{n_samples} spatially consistent frame detections (jitter std=({std_x:.3f},{std_y:.3f}))"
        )
        fb_code: FacecamFallbackReason = "competing_clusters" if competing else "low_confidence"
        return FacecamDetectionResult(
            status="uncertain",
            confidence=round(min(0.65, 0.35 + 0.1 * best_frames), 3),
            source_box=None,
            source_pixels=None,
            natural_aspect_ratio=None,
            placement=best[0].zone if best else None,
            sample_timestamps=[round(t, 2) for t in sample_timestamps],
            cluster_frames_matched=best_frames,
            sample_count=n_samples,
            model_available=True,
            analysis_ms=round(analysis_ms, 1),
            reason=f"Uncertain detection ({why}); manual Source Crop inspection required.",
            fallback_reason=fb_code,
            suggested_composition=SuggestedComposition(
                facecam_enabled=None,
                recommended_preset_id="classic-streamer-9x16",
                notes="Uncertain webcam confidence; preserved existing manual settings.",
            ),
        )

    mx = float(np.median([c.x + c.w / 2.0 for c in best]))
    my = float(np.median([c.y + c.h / 2.0 for c in best]))
    med_w = float(np.median([c.w for c in best]))
    med_h = float(np.median([c.h for c in best]))

    zones = [c.zone for c in best]
    raw_placement = max(set(zones), key=zones.count)

    # Filter frames belonging to cluster when refining edges (avoids occlusion frames)
    cluster_frame_indices = {c.frame_index for c in best}
    cluster_gray = (
        [frames_gray[i] for i in sorted(cluster_frame_indices) if i < len(frames_gray)]
        if frames_gray
        else []
    )
    (bx, by, bw, bh), edge_evidence, edge_score, placement = _refine_overlay_box_from_frames(
        cluster_gray, raw_placement, mx, my, med_w, med_h, frame_w, frame_h
    )

    src_box = NormalizedRect(
        x=round(bx / frame_w, 4),
        y=round(by / frame_h, 4),
        width=round(bw / frame_w, 4),
        height=round(bh / frame_h, 4),
    )
    nat_ar = round(bw / max(1, bh), 3)
    rec_aspect = _snap_aspect_label(nat_ar)

    # Compute corner-aware gameplay exclusion ONLY for wide layouts where corner cam sits inside horizontal span
    gp_excl: NormalizedRect | None = None
    if placement in {"top-left", "bottom-left", "left-edge"} and src_box.x + src_box.width < 0.45:
        left_cut = min(0.40, round(src_box.x + src_box.width + 0.005, 4))
        gp_excl = NormalizedRect(x=left_cut, y=0.0, width=round(1.0 - left_cut, 4), height=1.0)
    elif placement in {"top-right", "bottom-right", "right-edge"} and src_box.x > 0.55:
        right_cut = max(0.60, round(src_box.x - 0.005, 4))
        gp_excl = NormalizedRect(x=0.0, y=0.0, width=right_cut, height=1.0)
    elif placement == "top-stack":
        top_cut = min(0.45, round(src_box.y + src_box.height + 0.01, 4))
        gp_excl = NormalizedRect(x=0.0, y=top_cut, width=1.0, height=round(1.0 - top_cut, 4))
    elif placement == "bottom-stack":
        bot_cut = max(0.55, round(src_box.y - 0.01, 4))
        gp_excl = NormalizedRect(x=0.0, y=0.0, width=1.0, height=bot_cut)

    has_seam = ("left seam" in edge_evidence) or ("right seam" in edge_evidence) or ("top seam" in edge_evidence) or ("bottom seam" in edge_evidence) or ("canny persistence=" in edge_evidence)
    persistence_ratio = best_frames / max(1, n_samples)
    confidence = round(min(0.99, 0.55 + 0.25 * persistence_ratio + (0.12 if has_seam else 0.03) + 0.07 * min(1.0, mean_score)), 3)

    reason = (
        f"Detected persistent {placement} facecam across {best_frames}/{n_samples} frames "
        f"(score={mean_score:.2f}, spread=({std_x:.3f},{std_y:.3f}); {edge_evidence})."
        + (f" Ignored {center_ignored} center-frame gameplay face(s)." if center_ignored else "")
    )

    return FacecamDetectionResult(
        status="detected",
        confidence=confidence,
        source_box=src_box,
        source_pixels={"x": bx, "y": by, "width": bw, "height": bh},
        natural_aspect_ratio=nat_ar,
        placement=placement,
        sample_timestamps=[round(t, 2) for t in sample_timestamps],
        cluster_frames_matched=best_frames,
        sample_count=n_samples,
        model_available=True,
        analysis_ms=round(analysis_ms, 1),
        reason=reason,
        fallback_reason="edge_refined" if has_seam else "none",
        edge_score=edge_score,
        suggested_composition=SuggestedComposition(
            facecam_enabled=True,
            recommended_preset_id="classic-streamer-9x16",
            recommended_gameplay_source_box=gp_excl,
            recommended_facecam_aspect=rec_aspect,  # type: ignore[arg-type]
            notes=(
                "Full-screen fill-crop automatically clears corner webcam; use the "
                "suggested asymmetric gameplay sourceBox for Wide/Blurred compositions."
            ),
        ),
    )


def _probe_corner_tiles_second_pass(
    detector: Any,
    frames_bgr: list[np.ndarray],
    fw: int,
    fh: int,
) -> list[list[tuple[int, int, int, int, float]]]:
    """Upscaled 2x2 corner-quadrant second pass gated ONLY when primary YuNet pass is uncertain."""
    import cv2

    qw = max(64, int(round(fw * 0.50)))
    qh = max(64, int(round(fh * 0.50)))
    quadrants = [
        (0, 0, qw, qh),
        (max(0, fw - qw), 0, qw, qh),
        (0, max(0, fh - qh), qw, qh),
        (max(0, fw - qw), max(0, fh - qh), qw, qh),
    ]
    upscale = 1.75
    dw = max(64, int(round(qw * upscale)))
    dh = max(64, int(round(qh * upscale)))
    detector.setInputSize((dw, dh))

    out: list[list[tuple[int, int, int, int, float]]] = []
    for frame in frames_bgr:
        dets: list[tuple[int, int, int, int, float]] = []
        for qx, qy, wq, hq in quadrants:
            crop = frame[qy : qy + hq, qx : qx + wq]
            if crop.size == 0:
                continue
            up = cv2.resize(crop, (dw, dh), interpolation=cv2.INTER_CUBIC)
            _, raw_faces = detector.detect(up)
            if raw_faces is None:
                continue
            for row in raw_faces:
                fx = float(row[0]) / upscale + qx
                fy = float(row[1]) / upscale + qy
                fbw = float(row[2]) / upscale
                fbh = float(row[3]) / upscale
                fscore = float(row[14]) if len(row) > 14 else 0.7
                if fbw > 4 and fbh > 4:
                    dets.append((int(round(fx)), int(round(fy)), int(round(fbw)), int(round(fbh)), fscore))
        out.append(dets)
    return out


def detect_facecam(
    input_path: str | Path,
    start_seconds: float | None = None,
    end_seconds: float | None = None,
    sample_count: int = 11,
    allow_model_download: bool = False,
    score_threshold: float = 0.55,
    manual_source_box: dict[str, float] | NormalizedRect | None = None,
    ffprobe_bin: str = "ffprobe",
) -> FacecamDetectionResult:
    """Sample frames from a local video and detect any persistent streamer facecam overlay."""
    t0 = time.perf_counter()
    path = Path(input_path)
    if not path.exists() or not path.is_file():
        raise FileNotFoundError(f"Video file not found: {path}")

    if manual_source_box is not None:
        mrect = (
            manual_source_box
            if isinstance(manual_source_box, NormalizedRect)
            else NormalizedRect.model_validate(manual_source_box)
        )
        probe = probe_media(path, ffprobe_bin=ffprobe_bin)
        fw = probe.video_streams[0].width if probe.video_streams else 1920
        fh = probe.video_streams[0].height if probe.video_streams else 1080
        bx = even_int(mrect.x * fw, minimum=0) if mrect.x > 0 else 0
        by = even_int(mrect.y * fh, minimum=0) if mrect.y > 0 else 0
        bw = min(fw - bx, even_int(mrect.width * fw))
        bh = min(fh - by, even_int(mrect.height * fh))
        cx = mrect.x + mrect.width / 2.0
        cy = mrect.y + mrect.height / 2.0
        pl = classify_face_zone(cx, cy, mrect.width, mrect.height, fw / max(1, fh))
        nat_ar = round(bw / max(1, bh), 3)
        return FacecamDetectionResult(
            status="detected",
            confidence=1.0,
            source_box=mrect,
            source_pixels={"x": bx, "y": by, "width": bw, "height": bh},
            natural_aspect_ratio=nat_ar,
            placement=pl if pl != "in-game-center" else "custom",
            sample_timestamps=[],
            cluster_frames_matched=0,
            sample_count=0,
            model_available=True,
            analysis_ms=round((time.perf_counter() - t0) * 1000.0, 1),
            reason="Preserved explicit manual sourceBox override.",
            fallback_reason="manual_override",
            suggested_composition=SuggestedComposition(
                facecam_enabled=True,
                recommended_preset_id="classic-streamer-9x16",
                recommended_facecam_aspect=_snap_aspect_label(nat_ar),  # type: ignore[arg-type]
                notes="Manual sourceBox priority respected without overwriting.",
            ),
        )

    model_path = resolve_yunet_model_path(allow_download=allow_model_download)
    if model_path is None:
        return FacecamDetectionResult(
            status="uncertain",
            confidence=0.0,
            model_available=False,
            sample_count=0,
            analysis_ms=round((time.perf_counter() - t0) * 1000.0, 1),
            reason=(
                f"Optional YuNet face detector ({YUNET_FILENAME}) not found in local cache "
                f"({default_models_dir()}). Manual Source Crop editing remains available."
            ),
            fallback_reason="model_unavailable",
            suggested_composition=SuggestedComposition(
                facecam_enabled=None,
                recommended_preset_id="classic-streamer-9x16",
                notes="Local YuNet model unavailable; inspect Source Crop manually.",
            ),
        )

    import cv2

    probe = probe_media(path, ffprobe_bin=ffprobe_bin)
    if not probe.has_video or not probe.video_streams:
        raise ValueError(f"Input file '{path}' contains no video stream")
    dur = probe.duration_seconds
    fw = probe.video_streams[0].width
    fh = probe.video_streams[0].height

    s = max(0.0, float(start_seconds or 0.0))
    if end_seconds is not None and end_seconds > s:
        e = min(dur, float(end_seconds)) if dur > 0 else float(end_seconds)
    else:
        # When inspecting a whole long recording, span representative middle 10%..80% to dodge intro/outro menus
        if dur > 60.0 and start_seconds is None:
            s = dur * 0.12
            e = dur * 0.78
        else:
            e = dur if dur > 0 else s + 10.0

    count = max(3, min(25, int(sample_count)))
    span = max(0.1, e - s)
    timestamps = [s + span * frac for frac in np.linspace(0.05, 0.95, count)]

    # Downscale very high-res inputs only for detector inference if > 1920, keeping coords scaled cleanly
    scale = min(1.0, 1920.0 / max(1, fw))
    det_w = max(64, int(round(fw * scale)))
    det_h = max(64, int(round(fh * scale)))
    detector = cv2.FaceDetectorYN.create(
        str(model_path), "", (det_w, det_h), float(score_threshold), 0.3, 5000
    )

    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        raise RuntimeError(f"OpenCV could not open '{path}' for frame sampling")

    samples_faces: list[list[tuple[int, int, int, int, float]]] = []
    frames_gray: list[np.ndarray] = []
    frames_bgr: list[np.ndarray] = []
    inv_scale = 1.0 / scale
    try:
        for ts in timestamps:
            cap.set(cv2.CAP_PROP_POS_MSEC, ts * 1000.0)
            ok, frame = cap.read()
            if not ok or frame is None:
                samples_faces.append([])
                frames_gray.append(np.zeros((fh, fw), dtype=np.uint8))
                frames_bgr.append(np.zeros((fh, fw, 3), dtype=np.uint8))
                continue
            frames_bgr.append(frame)
            det_frame = (
                cv2.resize(frame, (det_w, det_h), interpolation=cv2.INTER_AREA)
                if scale < 0.999
                else frame
            )
            gray_full = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            frames_gray.append(gray_full)
            _, raw_faces = detector.detect(det_frame)
            frame_dets: list[tuple[int, int, int, int, float]] = []
            if raw_faces is not None:
                for row in raw_faces:
                    fx, fy, fbw, fbh = (float(row[0]) * inv_scale, float(row[1]) * inv_scale, float(row[2]) * inv_scale, float(row[3]) * inv_scale)
                    fscore = float(row[14]) if len(row) > 14 else 0.8
                    bx = max(0, int(round(fx)))
                    by = max(0, int(round(fy)))
                    bw = min(fw - bx, max(1, int(round(fbw))))
                    bh = min(fh - by, max(1, int(round(fbh))))
                    if bw > 4 and bh > 4:
                        frame_dets.append((bx, by, bw, bh, fscore))
            samples_faces.append(frame_dets)
    finally:
        cap.release()

    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    result = analyze_face_detections(
        samples_faces=samples_faces,
        sample_timestamps=timestamps,
        frame_w=fw,
        frame_h=fh,
        frames_gray=frames_gray,
        analysis_ms=elapsed_ms,
    )

    # Gated small-face 2x2 corner-zone second pass ONLY when primary full-frame pass found nothing / uncertain
    if result.status != "detected" and frames_bgr and result.fallback_reason != "no_facecam_detected":
        tile_faces = _probe_corner_tiles_second_pass(detector, frames_bgr, fw, fh)
        merged_faces = [
            list(a) + list(b) for a, b in zip(samples_faces, tile_faces)
        ]
        second_res = analyze_face_detections(
            samples_faces=merged_faces,
            sample_timestamps=timestamps,
            frame_w=fw,
            frame_h=fh,
            frames_gray=frames_gray,
            analysis_ms=round((time.perf_counter() - t0) * 1000.0, 1),
        )
        if second_res.status == "detected":
            second_res.reason = f"[2x2 corner zoom pass] {second_res.reason}"
            return second_res

    return result
