import subprocess
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageDraw, features
from osc_contracts import CaptionCue
from osc_engine.captions import apply_caption_preset, needs_advanced_caption_renderer
from osc_engine.captions_advanced import (
    _draw_spaced_text_width,
    compile_advanced_caption_overlays,
    load_caption_font,
)


@pytest.mark.parametrize("fps", [30, 60])
def test_motion_manifest_on_output_frame_clock(tmp_path: Path, fps: int) -> None:
    style = apply_caption_preset("single-word-bold")
    cue = CaptionCue.model_validate({
        "startSeconds": 0.1, "endSeconds": 0.9, "text": "ONE TWO",
        "words": [
            {"startSeconds": 0.1, "endSeconds": 0.3, "word": "ONE"},
            {"startSeconds": 0.5, "endSeconds": 0.8, "word": "TWO"},
        ],
    })
    plan = compile_advanced_caption_overlays([cue], style, 360, 640, 0, 1, "clip", tmp_path, fps)
    assert plan is not None
    assert plan.concat_manifest_path.read_text().count("cap_") >= fps // 5
    raw = subprocess.check_output([
        "ffmpeg", "-v", "error", "-f", "concat", "-safe", "0", "-i",
        str(plan.concat_manifest_path), "-vf", f"fps={fps},alphaextract,scale=90:90",
        "-frames:v", str(fps), "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1",
    ])
    frames = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 90, 90)
    visible = [i for i, frame in enumerate(frames) if np.any(frame > 20)]
    assert visible == [*range(fps // 10, fps * 3 // 10), *range(fps // 2, fps * 8 // 10)]
    assert not np.array_equal(frames[fps // 10], frames[fps // 5])


def test_tracking_retains_pair_measurement() -> None:
    font = load_caption_font("Arial", "bold", 72)
    draw = ImageDraw.Draw(Image.new("L", (8, 8)))
    _, widths, _ = _draw_spaced_text_width(draw, ["AV", "عربي"], font, 2)
    assert widths[0] == pytest.approx(draw.textlength("AV", font=font) + 2)
    assert widths[1] == pytest.approx(draw.textlength("عربي", font=font))


def test_very_short_cue_keeps_its_visible_frame(tmp_path: Path) -> None:
    cue = CaptionCue(start_seconds=0.016, end_seconds=0.021, text="Go")
    plan = compile_advanced_caption_overlays(
        [cue], apply_caption_preset("purple-active-word"), 360, 640,
        0, 0.1, "clip", tmp_path, 60,
    )
    assert plan is not None
    assert plan.concat_manifest_path.read_text().count("cap_") == 1


@pytest.mark.parametrize("text", ["नमस्ते", "مرحبا", "Hello नमस्ते مرحبا"])
def test_complex_script_route_without_raqm(text: str) -> None:
    if not features.check("raqm"):
        assert not needs_advanced_caption_renderer(
            apply_caption_preset("editorial-gradient"),
            [CaptionCue(start_seconds=0, end_seconds=1, text=text)],
        )

