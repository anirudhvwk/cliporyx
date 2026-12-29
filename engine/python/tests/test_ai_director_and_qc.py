from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from osc_contracts import (
    AudioTreatmentSpec,
    CaptionCue,
    ClipJobSpec,
    ColorGradeSpec,
    EditPlan,
    KeepSegment,
    SpeedSegment,
    ZoomEvent,
    classic_streamer_pro_preset,
    wide_gameplay_preset,
)
from osc_contracts.models import NormalizedRect
from osc_engine.ai_director import direct_clip_edit
from osc_engine.ai_router import ROUTER_STATE
from osc_engine.edit_plan import INTENSITY_RULES, sanitize_edit_plan
from osc_engine.editing_dna import load_editing_dna_policy
from osc_engine.probe import probe_media
from osc_engine.renderer import render_clip
from osc_engine.synthetic import generate_synthetic_stream_recording
from osc_engine.visual_qc import evaluate_visual_qc


def test_ai_director_offline_zero_key_and_external_consent_guard(tmp_path: Path) -> None:
    src = generate_synthetic_stream_recording(tmp_path / "fixture.mp4", duration_seconds=10.0)
    cues = [
        CaptionCue(start_seconds=0.5, end_seconds=2.5, text="Insane clutch shot right now!"),
        CaptionCue(start_seconds=3.5, end_seconds=6.0, text="Hold the angle carefully"),
    ]
    preset = classic_streamer_pro_preset()

    # 1. Zero-key offline local-deterministic works out of the box
    plan_local = direct_clip_edit(
        input_path=str(src),
        start_seconds=0.0,
        end_seconds=10.0,
        preset=preset,
        intensity="balanced",
        provider="local-deterministic",
        cues=cues,
    )
    assert plan_local.recommendation.provider_used == "local-deterministic"
    assert plan_local.recommendation.external_transfer_allowed is False
    assert "0" in plan_local.recommendation.emphasis_word_indices_by_cue
    assert len(plan_local.zoom_events) <= INTENSITY_RULES["balanced"]["max_zooms"]

    # 2. Gemini provider WITHOUT allow_external_transfer falls back safely without network call
    plan_blocked = direct_clip_edit(
        input_path=str(src),
        start_seconds=0.0,
        end_seconds=10.0,
        preset=preset,
        intensity="restrained",
        provider="gemini-api",
        allow_external_transfer=False,
        cues=cues,
    )
    assert plan_blocked.recommendation.provider_used == "local-deterministic"
    assert plan_blocked.recommendation.fallback_reason == "external_transfer_not_authorized"


def test_edit_plan_intensity_cooldown_and_end_to_end_render_with_effects(tmp_path: Path) -> None:
    src = generate_synthetic_stream_recording(tmp_path / "effects_src.mp4", duration_seconds=8.0)
    music = generate_synthetic_stream_recording(tmp_path / "music_bed.mp4", duration_seconds=4.0)
    preset = classic_streamer_pro_preset()
    preset.facecam.source_box = NormalizedRect(x=0.72, y=0.04, width=0.24, height=0.24)

    raw_plan = EditPlan(
        intensity="restrained",
        remove_dead_space=True,
        keep_segments=[
            KeepSegment(start_seconds=0.0, end_seconds=2.5, reason="hook", transition_out="fade", transition_duration_seconds=0.15),
            KeepSegment(start_seconds=3.5, end_seconds=7.0, reason="payoff", transition_out="none", transition_duration_seconds=0.0),
        ],
        zoom_events=[
            ZoomEvent(start_seconds=0.5, end_seconds=1.6, target="gameplay", scale=1.45, anchor_x=0.02, anchor_y=0.99),
            ZoomEvent(start_seconds=2.0, end_seconds=3.2, target="gameplay", scale=1.20),  # violates 8s restrained cooldown -> pruned
        ],
        speed_segments=[SpeedSegment(start_seconds=2.6, end_seconds=4.6, rate=1.15, reason="ramp")],
        color_grade=ColorGradeSpec(enabled=True, brightness=0.02, contrast=1.06, saturation=1.08, gamma=1.0),
        audio=AudioTreatmentSpec(
            normalize_loudness=True,
            target_lufs=-14.0,
            music_track_path=str(music),
            music_volume_db=-24.0,
            duck_music_under_speech=True,
        ),
    )
    sanitized = sanitize_edit_plan(raw_plan, clip_duration_seconds=8.0, preset=preset)
    assert len(sanitized.zoom_events) == 1
    assert sanitized.zoom_events[0].scale <= 1.12
    assert 0.20 <= sanitized.zoom_events[0].anchor_x <= 0.80
    assert 0.20 <= sanitized.zoom_events[0].anchor_y <= 0.80

    out_mp4 = tmp_path / "edited_out.mp4"
    spec = ClipJobSpec(
        job_id="edit-plan-fx-test",
        input_path=str(src),
        output_path=str(out_mp4),
        start_seconds=0.0,
        end_seconds=8.0,
        preset=preset,
        edit_plan=sanitized,
    )
    res = render_clip(spec)
    assert out_mp4.is_file()
    # Edited duration reflects jump cuts + speed shift (~2.5 + 3.24 = ~5.74s)
    assert 4.5 <= res.verification.duration_seconds <= 6.3
    assert res.verification.has_audio is True


def test_visual_qc_platform_profiles_autofix_and_recompression_stress(tmp_path: Path) -> None:
    src = generate_synthetic_stream_recording(tmp_path / "qc_src.mp4", duration_seconds=5.0)
    probe = probe_media(src)
    bad_preset = wide_gameplay_preset()
    bad_preset.gameplay.source_box = None
    bad_preset.facecam.source_box = NormalizedRect(x=0.72, y=0.04, width=0.24, height=0.24)
    bad_preset.gameplay.zoom = 1.0
    bad_preset.captions.vertical_pos_norm = 0.90  # violates tiktok bottom safe zone
    bad_preset.captions.glow.enabled = True
    bad_preset.captions.glow.radius_px = 40.0

    report, fixed_preset = evaluate_visual_qc(
        preset=bad_preset,
        source_probe=probe,
        cues=[CaptionCue(start_seconds=0.5, end_seconds=2.5, text="Safe area and duplicate webcam check")],
        profile="tiktok",
        auto_fix=True,
        run_stress_test=False,
    )
    assert len(report.auto_corrections_applied) >= 2
    assert fixed_preset.captions.vertical_pos_norm <= 0.82
    assert fixed_preset.captions.glow.radius_px <= 24.0
    assert fixed_preset.gameplay.source_box is None
    duplicate = next(f for f in report.findings if f.check_id == "duplicate_facecam")
    assert duplicate.severity == "warn"  # Full-width gameplay lacks a same-size safe crop.

    # Also verify excessive zoom (>1.85x) auto-clamp independently
    zoom_preset = wide_gameplay_preset()
    zoom_preset.gameplay.zoom = 2.15
    zoom_report, zoom_fixed = evaluate_visual_qc(
        preset=zoom_preset,
        source_probe=probe,
        auto_fix=True,
    )
    assert zoom_fixed.gameplay.zoom <= 1.80
    assert any("zoom clamped" in msg for msg in zoom_report.auto_corrections_applied)

    # Render fixed preset and run real H.264 4:2:0 2.5Mbps recompression stress test!
    out_mp4 = tmp_path / "qc_rendered.mp4"
    render_clip(
        ClipJobSpec(
            job_id="qc-render-stress",
            input_path=str(src),
            output_path=str(out_mp4),
            start_seconds=0.0,
            end_seconds=3.5,
            preset=fixed_preset,
            caption_cues=[CaptionCue(start_seconds=0.3, end_seconds=2.8, text="Stress Test Clarity")],
        )
    )
    final_qc, _ = evaluate_visual_qc(
        preset=fixed_preset,
        source_probe=probe,
        cues=[CaptionCue(start_seconds=0.3, end_seconds=2.8, text="Stress Test Clarity")],
        rendered_mp4_path=out_mp4,
        profile="tiktok",
        run_stress_test=True,
    )
    assert final_qc.passed is True
    assert final_qc.recompression_report is not None
    assert final_qc.recompression_report["ran"] is True
    assert float(final_qc.recompression_report["psnrDb"]) >= 28.0


def test_editing_dna_policy_and_openai_provider_fixture_influence(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.delenv("OSC_EDITING_DNA_V2", raising=False)
    monkeypatch.delenv("OSC_EDITING_DNA_PATH", raising=False)
    load_editing_dna_policy.cache_clear()
    try:
        _run_editing_dna_v1_provider_fixture_test(tmp_path, monkeypatch)
    finally:
        load_editing_dna_policy.cache_clear()


def _run_editing_dna_v1_provider_fixture_test(tmp_path: Path, monkeypatch) -> None:
    dna = load_editing_dna_policy()
    assert dna.version == "1.0.0"
    assert "9:16" in dna.supported_formats
    assert "1:1" in dna.supported_formats
    assert "continuity" in dna.policy_rules

    src = generate_synthetic_stream_recording(tmp_path / "provider_fixture.mp4", duration_seconds=9.0)
    cues = [
        CaptionCue(start_seconds=0.5, end_seconds=2.5, text="Steady rotation into zone"),
        CaptionCue(start_seconds=3.5, end_seconds=6.0, text="Holding ridge cover now"),
    ]
    preset = classic_streamer_pro_preset()
    captured_requests: list[dict] = []
    response_mode = {"mode": "valid"}

    class _FixtureHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args) -> None:  # noqa: A002
            return

        def do_POST(self) -> None:  # noqa: N802
            length = int(self.headers.get("Content-Length", "0") or 0)
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            captured_requests.append(body)
            if response_mode["mode"] == "error":
                self.send_response(500)
                self.end_headers()
                self.wfile.write(b'{"error":"simulated_gateway_error"}')
                return
            if response_mode["mode"] == "malformed":
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps({"model": "auto-routed-broken", "choices": [{"message": {"content": "not json"}}]}).encode("utf-8"))
                return

            content = json.dumps(
                {
                    "contentCategory": "clutch",
                    "recommendedTemplateId": "classic-streamer-pro",
                    "recommendedCaptionPresetId": "cinematic-gold",
                    "recommendedCaptionVerticalPosNorm": 0.82,
                    "zoomEvents": [
                        {
                            "startSeconds": 1.2,
                            "endSeconds": 3.0,
                            "target": "gameplay",
                            "scale": 1.16,
                            "anchorX": 0.5,
                            "anchorY": 0.45,
                            "easing": "ease-in-out",
                            "reason": "provider_fixture_clutch_moment",
                        }
                    ],
                    "emphasisWordIndicesByCue": {"0": [1], "1": [0]},
                    "rationale": "Provider fixture recommended cinematic-gold and 0.71 placement.",
                }
            )
            payload = {"model": "auto-routed-gpt-oss-120b", "choices": [{"message": {"content": content}}]}
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(payload).encode("utf-8"))

    server = ThreadingHTTPServer(("127.0.0.1", 0), _FixtureHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        ROUTER_STATE.reset()
        monkeypatch.setenv("OSC_OPENAI_BASE_URL", f"http://127.0.0.1:{server.server_port}/v1")
        monkeypatch.setenv("OSC_OPENAI_MODEL", "auto")

        # 1. Consent blocked: zero network calls made, deterministic fallback preserves DNA metadata
        blocked_plan = direct_clip_edit(
            input_path=str(src),
            start_seconds=0.0,
            end_seconds=9.0,
            preset=preset,
            provider="openai-compatible",
            model="auto",
            allow_external_transfer=False,
            cues=cues,
        )
        assert len(captured_requests) == 0
        assert blocked_plan.recommendation.provider_used == "local-deterministic"
        assert blocked_plan.recommendation.fallback_reason == "external_transfer_not_authorized"
        assert blocked_plan.policy_version == "1.0.0"
        assert len(blocked_plan.policy_evidence) >= 5

        # 2. Consent allowed: provider called with model="auto" + DNA policy, and response influences EditPlan
        ROUTER_STATE.reset()
        live_plan = direct_clip_edit(
            input_path=str(src),
            start_seconds=0.0,
            end_seconds=9.0,
            preset=preset,
            provider="openai-compatible",
            model="auto",
            allow_external_transfer=True,
            cues=cues,
        )
        assert len(captured_requests) == 1
        assert captured_requests[0]["model"] == "auto"
        user_summary = json.loads(captured_requests[0]["messages"][1]["content"])
        assert user_summary["editingDnaPolicy"]["policyVersion"] == "1.0.0"

        assert live_plan.recommendation.provider_used == "openai-compatible"
        assert live_plan.recommendation.requested_model == "auto"
        assert live_plan.recommendation.reported_model == "auto-routed-gpt-oss-120b"
        assert live_plan.recommendation.model_used == "auto-routed-gpt-oss-120b"
        assert live_plan.recommendation.fallback_reason is None
        assert live_plan.recommendation.recommended_caption_preset_id == "cinematic-gold"
        assert live_plan.recommendation.recommended_caption_vertical_pos_norm == 0.82
        assert live_plan.recommendation.emphasis_word_indices_by_cue == {"0": [1], "1": [0]}
        assert len(live_plan.zoom_events) == 1
        assert live_plan.zoom_events[0].reason == "provider_fixture_clutch_moment"
        assert "Provider fixture recommended cinematic-gold" in live_plan.recommendation.rationale
        assert live_plan.policy_version == "1.0.0"
        assert live_plan.source_attribution == "cliporyx-generated"

        # 3. Provider malformed output triggers transparent deterministic fallback
        ROUTER_STATE.reset()
        response_mode["mode"] = "malformed"
        fallback_plan = direct_clip_edit(
            input_path=str(src),
            start_seconds=0.0,
            end_seconds=9.0,
            preset=preset,
            provider="openai-compatible",
            model="auto",
            allow_external_transfer=True,
            cues=cues,
        )
        assert fallback_plan.recommendation.provider_used == "local-deterministic"
        assert fallback_plan.recommendation.fallback_reason is not None
    finally:
        ROUTER_STATE.reset()
        server.shutdown()
        server.server_close()
