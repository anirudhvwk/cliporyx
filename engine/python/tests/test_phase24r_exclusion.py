import subprocess
from pathlib import Path

import pytest
from osc_contracts import CaptionCue, classic_streamer_pro_preset
from osc_contracts.models import NormalizedRect
from osc_engine.captions_advanced import compile_advanced_caption_overlays
from osc_engine.composer import compute_gameplay_geometry, resolve_webcam_exclusion


@pytest.mark.parametrize("folder", ["space path", "Unicode café", "#!sandbox O'Neil"])
def test_concat_opens_generated_strips_under_special_paths(tmp_path: Path, folder: str) -> None:
    work = tmp_path / folder
    work.mkdir()
    plan = compile_advanced_caption_overlays(
        [CaptionCue(start_seconds=0.2, end_seconds=0.8, text="test")],
        classic_streamer_pro_preset().captions, 360, 640, 0, 1, "clip", work,
    )
    assert plan is not None
    subprocess.run(
        ["ffmpeg", "-v", "error", "-f", "concat", "-safe", "0", "-i",
         str(plan.concat_manifest_path), "-f", "null", "-"],
        check=True, capture_output=True,
    )


@pytest.mark.parametrize(
    ("x", "y", "enabled", "manual", "expected_x", "review"),
    [
        (0, 0, True, False, 324, False),
        (962, 0, True, False, 206, False),
        (0, 542, True, False, 324, False),
        (962, 542, True, False, 206, False),
        (470, 270, True, False, 265, True),
        (0, 0, True, True, 265, True),
        (0, 0, False, False, 265, False),
    ],
)
def test_exclusion_preserves_crop_size_and_manual_intent(x, y, enabled, manual, expected_x, review):
    preset = classic_streamer_pro_preset()
    preset.facecam.enabled = enabled
    preset.facecam.source_box = NormalizedRect(
        x=x / 1280, y=y / 720, width=318 / 1280, height=178 / 720,
    )
    if manual:
        preset.gameplay.source_box = NormalizedRect(x=265 / 1280, y=0, width=750 / 1280, height=1)
    before = compute_gameplay_geometry(preset.gameplay, 1280, 720, 1080, 1920)
    after, report = resolve_webcam_exclusion(before, preset.gameplay, preset.facecam, 1280, 720)
    assert after.fit_src_x == expected_x
    assert (after.fit_src_w, after.fit_src_h) == (before.fit_src_w, before.fit_src_h)
    assert (after.fit_dst_w, after.fit_dst_h) == (before.fit_dst_w, before.fit_dst_h)
    assert bool(report and report["manualReview"]) is review
    if report and not review:
        assert report["correctedGuardOverlapPx"] == 0



def test_portrait_crop_can_translate_vertically():
    preset = classic_streamer_pro_preset()
    preset.facecam.source_box = NormalizedRect(x=0, y=0, width=0.3, height=0.26)
    before = compute_gameplay_geometry(preset.gameplay, 720, 1280, 1080, 1920)
    after, report = resolve_webcam_exclusion(before, preset.gameplay, preset.facecam, 720, 1280)
    assert after.fit_src_x == before.fit_src_x
    assert after.fit_src_y > before.fit_src_y
    assert report is not None and report["correctedGuardOverlapPx"] == 0


def test_padded_border_intersection_triggers_translation():
    preset = classic_streamer_pro_preset()
    preset.facecam.source_box = NormalizedRect(x=0, y=0, width=264 / 1280, height=0.3)
    before = compute_gameplay_geometry(preset.gameplay, 1280, 720, 1080, 1920)
    after, report = resolve_webcam_exclusion(before, preset.gameplay, preset.facecam, 1280, 720)
    assert report is not None and report["originalOverlapPx"] == 0
    assert report["correctedGuardOverlapPx"] == 0
    assert after.fit_src_x == 270
