"""Unit and fixture tests for YuNet facecam detection, clustering, edge snapping, and fallbacks."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

import numpy as np

from osc_engine.facecam_detector import (
    analyze_face_detections,
    detect_facecam,
)
from osc_engine.synthetic import generate_synthetic_stream_recording


def _make_pip_gray_frames(
    count: int,
    w: int,
    h: int,
    cam_rect: tuple[int, int, int, int],
    motion_shift: bool = True,
) -> list[np.ndarray]:
    cx, cy, cw, ch = cam_rect
    frames: list[np.ndarray] = []
    for idx in range(count):
        arr = np.full((h, w), 28, dtype=np.uint8)
        # Moving gameplay patterns outside cam box
        if motion_shift:
            stripe_x = (idx * 65) % max(40, w - 80)
            arr[max(0, h // 2 - 40) : min(h, h // 2 + 40), stripe_x : stripe_x + 70] = 175
        # High-contrast PiP overlay box
        arr[cy : cy + ch, cx : cx + cw] = 210
        # Animated inner patch inside cam so temporal liveness passes
        inner_x = cx + cw // 2 - 18 + (idx % 3) * 4
        inner_y = cy + ch // 2 - 20
        arr[max(cy, inner_y) : min(cy + ch, inner_y + 40), max(cx, inner_x) : min(cx + cw, inner_x + 36)] = 70
        frames.append(arr)
    return frames


def test_detect_facecam_reports_unavailable_model_as_uncertain(tmp_path: Path) -> None:
    src = generate_synthetic_stream_recording(tmp_path / "nofc.mp4", duration_seconds=2.0)
    with patch("osc_engine.facecam_detector.resolve_yunet_model_path", return_value=None):
        res = detect_facecam(src, allow_model_download=False)
    assert res.status == "uncertain"
    assert res.model_available is False
    assert res.source_box is None
    assert res.suggested_composition.facecam_enabled is None


def test_analyze_detects_top_left_top_right_bottom_corners_and_refines_seam() -> None:
    w, h = 1280, 720
    timestamps = [float(i) for i in range(9)]

    # Top-left 320x184 box with straight bottom seam at y=184 and right seam at x=320
    frames_tl = _make_pip_gray_frames(9, w, h, (0, 0, 320, 184))
    dets_tl = [[(90 + (i % 2) * 3, 40, 88, 108, 0.91)] for i in range(9)]
    res_tl = analyze_face_detections(dets_tl, timestamps, w, h, frames_gray=frames_tl)
    assert res_tl.status == "detected"
    assert res_tl.placement == "top-left"
    assert res_tl.source_pixels is not None
    assert abs(res_tl.source_pixels["width"] - 320) <= 6
    assert abs(res_tl.source_pixels["height"] - 184) <= 6
    assert res_tl.suggested_composition.recommended_gameplay_source_box is not None
    assert res_tl.suggested_composition.recommended_gameplay_source_box.x > 0.24

    # Top-right corner box
    frames_tr = _make_pip_gray_frames(9, w, h, (960, 0, 320, 184))
    dets_tr = [[(1055, 42, 85, 105, 0.89)] for _ in range(9)]
    res_tr = analyze_face_detections(dets_tr, timestamps, w, h, frames_gray=frames_tr)
    assert res_tr.status == "detected"
    assert res_tr.placement == "top-right"
    assert res_tr.source_pixels is not None
    assert res_tr.source_pixels["x"] >= 940
    assert res_tr.suggested_composition.recommended_gameplay_source_box is not None
    assert res_tr.suggested_composition.recommended_gameplay_source_box.width < 0.77

    # Bottom-right corner box
    frames_br = _make_pip_gray_frames(9, w, h, (960, 536, 320, 184))
    dets_br = [[(1060, 570, 86, 106, 0.90)] for _ in range(9)]
    res_br = analyze_face_detections(dets_br, timestamps, w, h, frames_gray=frames_br)
    assert res_br.status == "detected"
    assert res_br.placement == "bottom-right"


def test_analyze_rejects_no_facecam_ingame_faces_and_static_hud_portraits() -> None:
    w, h = 1920, 1080
    timestamps = [float(i) for i in range(11)]

    # 1. No faces at all
    res_none = analyze_face_detections([[] for _ in range(11)], timestamps, w, h)
    assert res_none.status == "not_detected"
    assert res_none.suggested_composition.facecam_enabled is False

    # 2. In-game center faces only (must be ignored!)
    dets_game = [[(860 + i * 15, 420, 130, 150, 0.88)] for i in range(11)]
    res_game = analyze_face_detections(dets_game, timestamps, w, h)
    assert res_game.status == "not_detected"
    assert "ignored" in res_game.reason.lower()

    # 3. Static corner HUD character card (zero ROI motion while gameplay moves)
    frames_hud: list[np.ndarray] = []
    for idx in range(11):
        arr = np.full((h, w), 30, dtype=np.uint8)
        arr[200:700, 500 + idx * 40 : 620 + idx * 40] = 200  # moving gameplay
        arr[820:960, 50:190] = 190  # frozen UI character card bottom-left
        frames_hud.append(arr)
    dets_hud = [[(70, 835, 70, 80, 0.93)] for _ in range(11)]
    res_hud = analyze_face_detections(dets_hud, timestamps, w, h, frames_gray=frames_hud)
    assert res_hud.status == "not_detected"
    assert res_hud.suggested_composition.facecam_enabled is False


def test_analyze_handles_occlusion_portrait_stack_and_uncertainty() -> None:
    timestamps = [float(i) for i in range(11)]

    # 1. Temporary occlusion (4/11 frames clear, rest occluded) -> still detected!
    dets_occ: list[list[tuple[int, int, int, int, float]]] = [[] for _ in range(11)]
    for i in (0, 2, 7, 10):
        dets_occ[i] = [(80, 40, 90, 105, 0.88)]
    res_occ = analyze_face_detections(dets_occ, timestamps, 1280, 720)
    assert res_occ.status == "detected"
    assert res_occ.cluster_frames_matched == 4

    # 2. Sparse transient detections (2/11 frames) -> uncertain (never invent!)
    dets_sparse = [[] for _ in range(11)]
    dets_sparse[1] = [(80, 40, 90, 105, 0.72)]
    dets_sparse[6] = [(84, 43, 88, 102, 0.75)]
    res_unc = analyze_face_detections(dets_sparse, timestamps, 1280, 720)
    assert res_unc.status == "uncertain"
    assert res_unc.source_box is None
    assert res_unc.suggested_composition.facecam_enabled is None

    # 3. Multiple competing corner face clusters -> uncertain
    dets_multi = [[(80, 40, 90, 105, 0.9), (1080, 40, 90, 105, 0.88)] for _ in range(11)]
    res_multi = analyze_face_detections(dets_multi, timestamps, 1280, 720)
    assert res_multi.status == "uncertain"
    assert res_multi.source_box is None

    # 4. Stacked portrait layout (720x1280, centered top cam)
    dets_port = [[(290, 120, 130, 155, 0.92)] for _ in range(11)]
    res_port = analyze_face_detections(dets_port, timestamps, 720, 1280)
    assert res_port.status == "detected"
    assert res_port.placement == "top-stack"
    assert res_port.suggested_composition.recommended_gameplay_source_box is not None
    assert res_port.suggested_composition.recommended_gameplay_source_box.y > 0.20


def test_portrait_corner_seam_fix_thick_border_borderless_and_manual_override(tmp_path: Path) -> None:
    timestamps = [float(i) for i in range(11)]

    # 1. Portrait (720x1280) with top-right corner facecam at (340, 40, 360, 207) -> IoU MUST be >= 0.85!
    frames_p = _make_pip_gray_frames(11, 720, 1280, (340, 40, 360, 207))
    dets_p = [[(475, 85, 88, 108, 0.92)] for _ in range(11)]
    res_p = analyze_face_detections(dets_p, timestamps, 720, 1280, frames_gray=frames_p)
    assert res_p.status == "detected"
    assert res_p.placement == "top-right"
    assert res_p.source_pixels is not None
    px = res_p.source_pixels
    # Compute exact pixel IoU vs (340, 40, 360, 207)
    ix1, iy1 = max(340, px["x"]), max(40, px["y"])
    ix2, iy2 = min(700, px["x"] + px["width"]), min(247, px["y"] + px["height"])
    inter = max(0, ix2 - ix1) * max(0, iy2 - iy1)
    union = 360 * 207 + px["width"] * px["height"] - inter
    iou = inter / union
    assert iou >= 0.85, f"Expected portrait corner IoU >= 0.85, got {iou:.4f} ({px})"

    # 2. Thick 10px border around bottom-left cam + Canny persistence confirmation
    frames_tb = _make_pip_gray_frames(9, 1280, 720, (20, 500, 320, 190))
    for fr in frames_tb:
        # Draw bright thick 10px frame border around box
        fr[500:510, 20:340] = 250
        fr[680:690, 20:340] = 250
        fr[500:690, 20:30] = 250
        fr[500:690, 330:340] = 250
    dets_tb = [[(130, 540, 88, 106, 0.91)] for _ in range(9)]
    res_tb = analyze_face_detections(dets_tb, timestamps[:9], 1280, 720, frames_gray=frames_tb)
    assert res_tb.status == "detected"
    assert res_tb.placement == "bottom-left"
    assert res_tb.edge_score is not None and res_tb.edge_score >= 0.45
    assert res_tb.fallback_reason == "edge_refined"

    frames_bl = []
    yy, xx = np.mgrid[0:720, 0:1280]
    rad = np.exp(-(((xx - 1090) / 140.0) ** 2 + ((yy - 135) / 100.0) ** 2))
    for idx in range(9):
        arr = np.full((720, 1280), 40.0, dtype=np.float32)
        arr[450:550, (idx * 70) % 900 : (idx * 70) % 900 + 80] = 160.0
        arr += rad * (35.0 + (idx % 3) * 8.0)
        frames_bl.append(np.clip(arr, 0, 255).astype(np.uint8))
    dets_bl = [[(1050, 85, 86, 104, 0.89)] for _ in range(9)]
    res_bl = analyze_face_detections(dets_bl, timestamps[:9], 1280, 720, frames_gray=frames_bl)
    assert res_bl.status == "detected"
    assert res_bl.source_pixels is not None
    assert res_bl.fallback_reason == "none"

    # 4. Explicit manual sourceBox priority
    src = generate_synthetic_stream_recording(tmp_path / "manual.mp4", duration_seconds=2.0)
    manual = {"x": 0.1, "y": 0.1, "width": 0.25, "height": 0.25}
    res_man = detect_facecam(src, manual_source_box=manual)
    assert res_man.status == "detected"
    assert res_man.fallback_reason == "manual_override"
    assert res_man.source_box is not None and abs(res_man.source_box.x - 0.1) < 1e-4
