"""Command 06 tests: FreeLLMAPI capability-aware routing, no forced zooms, adaptive captions, highlight eval, safe zones."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from unittest.mock import patch

import numpy as np
from PIL import Image, ImageDraw

from osc_contracts import CaptionCue, CreatorPreset, classic_streamer_pro_preset
from osc_engine.adaptive_captions import estimate_caption_band_luminance, select_adaptive_caption_treatment
from osc_engine.ai_director import direct_clip_edit, qualify_ai_provider
from osc_engine.ai_router import (
    GatewayRouterState,
    call_openai_compatible_routed,
    is_external_gateway_url,
)
from osc_engine.highlight_eval import (
    HighlightHumanAnnotation,
    HighlightPredictionItem,
    build_synthetic_calibration_and_eval_dataset,
    evaluate_highlight_predictions,
    save_human_annotation,
    summarize_human_annotations,
)
from osc_engine.highlights import compute_audio_rms_series, score_highlight_windows
from osc_engine.probe import probe_media
from osc_engine.synthetic import generate_synthetic_stream_recording
from osc_engine.visual_qc import PLATFORM_SAFE_PROFILES, evaluate_visual_qc


def test_ai_router_privacy_gate_circuit_breaker_cache_and_provenance() -> None:
    # FreeLLMAPI on loopback 31415 routes externally -> MUST block when allow_external_transfer=False
    assert is_external_gateway_url("http://127.0.0.1:31415/v1") is True
    q_blocked = qualify_ai_provider(
        "openai-compatible",
        allow_external_transfer=False,
        base_url="http://127.0.0.1:31415/v1",
    )
    assert q_blocked["status"] == "BLOCKED"
    assert q_blocked["reason"] == "external_transfer_not_authorized"

    state = GatewayRouterState(cache_ttl_s=60.0, failure_threshold=2, cooldown_s=60.0)
    calls = {"n": 0}

    class _Resp:
        def __init__(self, payload: dict) -> None:
            self._raw = json.dumps(payload).encode("utf-8")

        def read(self, size=-1) -> bytes:
            return self._raw

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    def _mock_urlopen(req, timeout=20.0):
        calls["n"] += 1
        return _Resp(
            {
                "model": "openai/gpt-oss-120b",
                "choices": [{"message": {"content": '{"recommendedCaptionPresetId":"clean-pro","zoomEvents":[]}'}}],
            }
        )

    with patch("urllib.request.OpenerDirector.open", side_effect=_mock_urlopen):
        r1 = call_openai_compatible_routed(
            messages=[{"role": "user", "content": "test"}],
            requested_model="gpt-oss-120b",
            base_url="http://127.0.0.1:31415/v1",
            api_key="dummy-test-key",
            allow_external_transfer=True,
            router_state=state,
        )
        r2 = call_openai_compatible_routed(
            messages=[{"role": "user", "content": "test"}],
            requested_model="gpt-oss-120b",
            base_url="http://127.0.0.1:31415/v1",
            api_key="dummy-test-key",
            allow_external_transfer=True,
            router_state=state,
        )

    assert r1["ok"] is True
    assert r1["requestedModel"] == "gpt-oss-120b"
    assert r1["reportedModel"] == "openai/gpt-oss-120b"
    assert r1["cacheHit"] is False
    assert r2["cacheHit"] is True
    assert calls["n"] == 1  # second call served from cache

    # Circuit breaker opens after threshold failures
    state.reset()
    with patch("urllib.request.OpenerDirector.open", side_effect=TimeoutError("simulated timeout")):
        call_openai_compatible_routed(
            messages=[{"role": "user", "content": "fail-1"}],
            requested_model="gemini-3-flash-preview",
            base_url="http://127.0.0.1:31415/v1",
            api_key="dummy-test-key",
            allow_external_transfer=True,
            max_retries=1,
            router_state=state,
        )
    assert state.get_circuit_status("gemini-3-flash-preview") == "open"
    r_open = call_openai_compatible_routed(
        messages=[{"role": "user", "content": "fail-2"}],
        requested_model="gemini-3-flash-preview",
        base_url="http://127.0.0.1:31415/v1",
        api_key="dummy-test-key",
        allow_external_transfer=True,
        router_state=state,
    )
    assert r_open["ok"] is False
    assert r_open["error"] == "circuit_open:gemini-3-flash-preview"


def test_no_forced_zooms_on_calm_steady_synthetic_clip(tmp_path: Path) -> None:
    # Build a synthetic clip with steady uniform 440Hz tone (no reaction spikes)
    src = tmp_path / "calm_steady.mp4"
    subprocess.run(
        [
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "color=c=#1e293b:s=1280x720:r=30:d=6",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=6",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(src),
        ],
        check=True,
        shell=False,
    )
    cues = [CaptionCue(start_seconds=0.5, end_seconds=4.5, text="Explaining the setup calmly.")]
    preset = classic_streamer_pro_preset()
    for intensity in ("restrained", "balanced", "energetic"):
        plan = direct_clip_edit(
            input_path=str(src),
            start_seconds=0.0,
            end_seconds=6.0,
            preset=preset,
            intensity=intensity,  # type: ignore[arg-type]
            provider="local-deterministic",
            cues=cues,
        )
        assert plan.zoom_events == [], f"Calm clip must not force zooms in {intensity} mode"
        assert plan.sfx_events == []


def test_adaptive_captions_bright_background_and_platform_safe_zones(tmp_path: Path) -> None:
    # Create bright white synthetic video to verify luminance estimation & outline reinforcement
    bright_png = tmp_path / "bright.png"
    Image.new("RGB", (640, 360), (242, 245, 250)).save(bright_png)
    bright_mp4 = tmp_path / "bright.mp4"
    subprocess.run(
        [
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-loop", "1", "-i", str(bright_png), "-t", "2.0",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", "15", str(bright_mp4),
        ],
        check=True,
        shell=False,
    )
    luma = estimate_caption_band_luminance(bright_mp4, 0.0, 2.0, y_norm=0.75)
    assert luma > 0.85

    dec_shorts = select_adaptive_caption_treatment(
        content_category="clutch",
        background_luma=luma,
        platform_profile="youtube-shorts",
        facecam_enabled=False,
    )
    assert dec_shorts.outline_width_px >= 5
    assert dec_shorts.vertical_pos_norm <= 1.0 - PLATFORM_SAFE_PROFILES["youtube-shorts"]["bottom_margin"]

    # Verify Visual QC profiles include facebook-reels and universal-9x16
    src = generate_synthetic_stream_recording(tmp_path / "qc_univ.mp4", duration_seconds=4.0)
    probe = probe_media(src)
    preset = classic_streamer_pro_preset()
    preset.captions.vertical_pos_norm = 0.88
    preset.captions.margin_horizontal_norm = 0.05
    qc_rep, fixed = evaluate_visual_qc(preset, probe, profile="universal-9x16", auto_fix=True)
    assert qc_rep.metrics.get("platformProfileVersion") == "2026.1"
    assert fixed.captions.vertical_pos_norm <= 0.65
    assert fixed.captions.margin_horizontal_norm >= 0.111


def test_highlight_strict_zero_and_accuracy_evaluation_metrics(tmp_path: Path) -> None:
    # Flat zero-energy + static visual -> strict_quality=True returns 0 clips cleanly
    db = np.full(160, -50.0, dtype=np.float32)
    sc = np.zeros(80, dtype=np.float32)
    res_zero = score_highlight_windows(
        db_series=db,
        scene_series=sc,
        duration_seconds=40.0,
        strict_quality=True,
    )
    assert res_zero.candidates == []

    # Synthetic calibration + held-out eval + annotation metrics
    dataset = build_synthetic_calibration_and_eval_dataset()
    preds = [
        HighlightPredictionItem(media_id="synth-eval-match-01", start_seconds=5.5, end_seconds=18.5, confidence=0.88, category="skillful_play"),
        HighlightPredictionItem(media_id="synth-eval-match-01", start_seconds=36.0, end_seconds=49.0, confidence=0.82, category="suspense"),
        HighlightPredictionItem(media_id="synth-eval-match-02", start_seconds=18.0, end_seconds=33.0, confidence=0.84, category="entertaining_failure"),
    ]
    eval_report = evaluate_highlight_predictions(dataset, preds, split_filter="held_out_eval")
    assert eval_report["metrics"]["precision"] == 1.0
    assert eval_report["metrics"]["recall"] == 1.0
    assert eval_report["metrics"]["ndcgRankingQuality"] == 1.0

    ann_file = tmp_path / "annotations.json"
    save_human_annotation(
        ann_file,
        HighlightHumanAnnotation(
            annotation_id="ann-1",
            media_id="synth-eval-match-01",
            candidate_start_seconds=5.5,
            candidate_end_seconds=18.5,
            verdict="approved",
            owner_rating=5,
        ),
    )
    summary = summarize_human_annotations(ann_file)
    assert summary["count"] == 1
    assert summary["meanOwnerRating"] == 5.0
