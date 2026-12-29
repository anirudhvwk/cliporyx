"""Production regressions using only locally generated fixtures."""
import json
import subprocess
from pathlib import Path

import cv2
import numpy as np
import pytest
from osc_contracts import CaptionCue, TranscriptWord, classic_streamer_pro_preset
from osc_engine.ai_director import direct_clip_edit
from osc_engine.ai_router import is_external_gateway_url
from osc_engine.captions import CAPTION_PRESET_CATALOG, _pick_keyword_indices, apply_caption_preset
from osc_engine.captions_asr import RawSegmentInfo, build_transcript_from_segments
from osc_engine.content_state import frame_state, inspect_interval
from osc_engine.probe import probe_media
from osc_engine.visual_qc import PLATFORM_SAFE_PROFILES, evaluate_visual_qc, safe_rectangle


def test_asymmetric_profiles():
    assert safe_rectangle("universal-9x16") == (120, 288, 768, 960)
    for profile, m in PLATFORM_SAFE_PROFILES.items():
        x, y, w, h = safe_rectangle(profile)
        assert x+w+round(1080*m["right_margin"]) == 1080
        assert y+h+round(1920*m["bottom_margin"]) == 1920


def test_loop_requires_corroboration():
    def segment(t, lp):
        words = [TranscriptWord(word=w, start_seconds=t+.3*i, end_seconds=t+.3*(i+1), probability=.9)
                 for i,w in enumerate(["run", "right", "now"])]
        return RawSegmentInfo(t,t+.9,"run right now",.1,lp,1.1,words)

    for lp, expected in [(-.8, 0), (-.1, 6)]:
        result = build_transcript_from_segments([segment(0,lp),segment(2,lp)],"en",.92,4)
        assert len(result.words) == expected


def test_studio_and_api_catalog_match():
    target = Path(__file__).resolve().parents[3]/"packages/contracts/typescript/caption-presets.ts"
    rows = json.loads(target.read_text().split("CaptionPresetItem[] = ")[1].strip().rstrip(";"))
    assert len(rows) == len(CAPTION_PRESET_CATALOG) == 20
    for row in rows:
        spec = apply_caption_preset(row["id"]).model_dump(mode="json",by_alias=True)
        assert all(spec[k]==v for k,v in row["patch"].items())
    assert apply_caption_preset("clean-pro").highlight_mode == "active_color"
    assert apply_caption_preset("streamer-reaction").rotation_deg == -2
    assert apply_caption_preset("white-bloom").highlight_mode == "none"
    assert _pick_keyword_indices(["you", "use", "any"]) == set()


def test_no_loopback_privacy_override(monkeypatch):
    monkeypatch.setenv("OSC_OPENAI_LOCAL_ONLY","1")
    assert is_external_gateway_url("http://127.0.0.1:31415/v1")


@pytest.fixture(scope="module")
def source(tmp_path_factory):
    path=tmp_path_factory.mktemp("qc")/"pulse.mp4"
    subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i","testsrc2=s=640x360:r=30:d=4",
                    "-f","lavfi","-i","aevalsrc=if(between(t\\,1.3\\,1.6)\\,0.8*sin(2*PI*400*t)\\,0.02*sin(2*PI*340*t)):d=4",
                    "-vf","drawbox=color=black:t=fill:enable='between(t,2.1,2.39)'",
                    "-c:v","libx264","-c:a","aac",str(path)],check=True)
    return path


def test_dense_short_blackout_and_invalid_media(source):
    scan=inspect_interval(source,0,4)
    assert scan.samples == 48 and "black_screen" in scan.blockers
    assert "invalid_video" in inspect_interval(source.with_suffix(".missing"),0,1).blockers
    assert len(scan.batch(0,4)) <= 3


def test_no_audio_only_zoom(source):
    plan=direct_clip_edit(str(source),0,4,intensity="energetic")
    assert not plan.zoom_events and not plan.sfx_events and not plan.speed_segments


def test_hud_gate_and_caption_review(source):
    p=classic_streamer_pro_preset()
    p.captions.vertical_pos_norm=.73
    cues=[CaptionCue(start_seconds=0,end_seconds=1,text="Review",needs_review=True)]
    report,_=evaluate_visual_qc(p,probe_media(source),cues)
    assert not report.passed and {"caption_hud_overlap","transcript_review"} <= {f.check_id for f in report.findings}
    fixed_report,fixed=evaluate_visual_qc(p,probe_media(source),cues,auto_fix=True)
    assert fixed.captions.vertical_pos_norm > .77 and fixed_report.needs_human_review
    assert p.captions.vertical_pos_norm==.73


def test_dark_blue_background_alone_is_not_a_buy_menu():
    frame=np.full((180,320,3),(67,42,16),dtype=np.uint8)
    assert frame_state(frame,cv2.cvtColor(frame,cv2.COLOR_BGR2GRAY))=="unclassified"

def test_duplicate_camera_excludes_self():
    from osc_engine.visual_qc import duplicate_camera_score
    image = np.zeros((340,480),dtype=np.uint8)
    tile = np.random.default_rng(22).integers(0,255,(54,96),dtype=np.uint8)
    image[5:59,5:101] = tile
    assert duplicate_camera_score(image,(0,0,480,340),(0,0,106,64)) < .2
    image[210:264,170:266] = tile
    assert duplicate_camera_score(image,(0,0,480,340),(0,0,106,64)) > .95


def test_vad_contributes_without_word_fabrication():
    from osc_engine.highlights import score_highlight_windows
    r = score_highlight_windows(db_series=np.full(80,-42.),scene_series=np.zeros(40),
                                duration_seconds=20, vad_spans=[(1,19)], min_score_threshold=0)
    assert r.candidates[0].signal_contributions["voice_activity"] > 0
    assert r.candidates[0].signals.reaction_score == 0
