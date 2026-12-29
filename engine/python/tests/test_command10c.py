import json
from pathlib import Path
from unittest.mock import patch

from osc_contracts import CaptionCue, classic_streamer_pro_preset
from osc_engine.ai_director import direct_clip_edit
from osc_engine.composer import adapt_preset_for_aspect
from osc_engine.editing_dna import load_editing_dna_policy
from osc_engine.probe import probe_media
from osc_engine.synthetic import generate_synthetic_stream_recording
from osc_engine.visual_qc import evaluate_visual_qc, safe_rectangle


def test_policy_is_packaged_without_private_review_material(monkeypatch, tmp_path):
    monkeypatch.delenv("OSC_EDITING_DNA_PATH", raising=False)
    monkeypatch.chdir(tmp_path)
    load_editing_dna_policy.cache_clear()
    policy = load_editing_dna_policy()
    assert policy.source_path and "resources" in policy.source_path
    raw = json.loads(Path(policy.source_path).read_text())
    assert "manual_fixtures" not in raw
    assert "complete clutches and fights" in policy.owner_preferences["pubg"]
    assert policy.supported_formats == ("9:16", "1:1")


def test_square_safe_rectangle_has_symmetric_insets():
    assert safe_rectangle("generic-1x1", 1080, 1080) == (65, 65, 950, 950)


def test_square_below_gameplay_captions_pass_hud_qc_and_provider_y_is_gated(tmp_path):
    vid = tmp_path / "synth.mp4"
    generate_synthetic_stream_recording(vid, duration_seconds=4.0)
    square = adapt_preset_for_aspect(classic_streamer_pro_preset(), "1:1")
    square.facecam.enabled = False
    cues = [CaptionCue(start_seconds=0.3, end_seconds=1.6, text="I knifed out")]
    probe = probe_media(vid)
    qc_ok, _ = evaluate_visual_qc(square, probe, cues, profile="generic-1x1")
    assert not any(f.check_id == "caption_hud_overlap" for f in qc_ok.findings)

    bad = square.model_copy(deep=True)
    bad.captions.vertical_pos_norm = 0.75
    qc_bad, _ = evaluate_visual_qc(bad, probe, cues, profile="generic-1x1")
    assert any(f.check_id == "caption_hud_overlap" and f.severity == "fail" for f in qc_bad.findings)

    full = classic_streamer_pro_preset()
    full.gameplay.fit_mode = "fill-crop"
    full.gameplay.target_box = None
    with patch(
        "osc_engine.ai_director.call_openai_compatible_routed",
        return_value={
            "ok": True,
            "requestedModel": "auto",
            "reportedModel": "qwen/qwen3.8-27b",
            "reportedProvider": "groq",
            "parsed": {
                "contentCategory": "clutch",
                "recommendedTemplateId": "classic-streamer-9x16",
                "recommendedCaptionPresetId": "purple-active-word",
                "recommendedCaptionVerticalPosNorm": 0.85,
                "emphasisWordIndicesByCue": {"0": [0]},
                "zoomEvents": [],
                "rationale": "Test provider Y gating",
            },
        },
    ):
        plan = direct_clip_edit(
            str(vid),
            0.0,
            4.0,
            preset=full,
            cues=cues,
            provider="openai-compatible",
            allow_external_transfer=True,
        )
    assert plan.recommendation.provider_used == "openai-compatible"
    assert plan.recommendation.recommended_caption_vertical_pos_norm <= 0.835

