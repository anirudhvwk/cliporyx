"""End-to-end synthetic video generation, rendering, FFprobe verification, and pixel inspection."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from PIL import Image

from osc_contracts import (
    CaptionCue,
    CaptionWord,
    ClipJobSpec,
    EncodingSpec,
    NormalizedRect,
    balanced_split_preset,
    default_classic_streamer_preset,
    wide_gameplay_preset,
)
from osc_engine.cli import main as cli_main
from osc_engine.probe import detect_encoder_capabilities, probe_media
from osc_engine.renderer import render_clip
from osc_engine.synthetic import (
    generate_geometry_calibration_video,
    generate_synthetic_logo_png,
    generate_synthetic_stream_recording,
)


def _extract_frame(video_path: Path, timestamp_s: float, out_png: Path) -> Image.Image:
    cmd = [
        "ffmpeg",
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        f"{timestamp_s:.2f}",
        "-i",
        str(video_path),
        "-frames:v",
        "1",
        str(out_png),
    ]
    subprocess.run(cmd, shell=False, check=True)
    return Image.open(out_png).convert("RGB")


def _region_has_color(
    img: Image.Image,
    box: tuple[int, int, int, int],
    predicate,
) -> bool:
    x0, y0, x1, y1 = box
    crop = img.crop((x0, y0, x1, y1))
    for r, g, b in crop.get_flattened_data():
        if predicate(r, g, b):
            return True
    return False


def test_probe_and_encoder_capabilities(tmp_path: Path) -> None:
    src = generate_synthetic_stream_recording(tmp_path / "stream.mp4", duration_seconds=2.5)
    probe = probe_media(src)
    assert probe.has_video is True
    assert probe.has_audio is True
    assert probe.video_streams[0].width == 1920
    assert probe.video_streams[0].height == 1080
    assert 2.3 <= probe.duration_seconds <= 2.7

    caps = detect_encoder_capabilities()
    assert caps.has_libx264 is True
    assert caps.preferred_encoder in {"h264_nvenc", "libx264"}


def test_render_classic_streamer_9x16_with_all_overlays_and_pixel_checks(tmp_path: Path) -> None:
    src = generate_synthetic_stream_recording(tmp_path / "stream_full.mp4", duration_seconds=4.5)
    logo = generate_synthetic_logo_png(tmp_path / "logo.png")
    out_mp4 = tmp_path / "exports" / "classic_full.mp4"

    preset = default_classic_streamer_preset()
    preset.gameplay.fit_mode = "blurred-gameplay"
    preset.facecam.enabled = True
    preset.facecam.border_width_px = 6
    preset.facecam.border_color = "#FF00FF"
    preset.facecam.border_radius_px = 18
    preset.logo.enabled = True
    preset.logo.asset_path = str(logo)
    preset.credit_panel.enabled = True
    preset.credit_panel.text = "@StreamTester"
    preset.credit_panel.subtext = "Live Highlights"

    cues = [
        CaptionCue(
            start_seconds=0.1,
            end_seconds=1.8,
            text="INSANE CLUTCH MOMENT",
            words=[
                CaptionWord(start_seconds=0.1, end_seconds=0.6, word="INSANE"),
                CaptionWord(start_seconds=0.6, end_seconds=1.2, word="CLUTCH"),
                CaptionWord(start_seconds=1.2, end_seconds=1.8, word="MOMENT"),
            ],
        )
    ]

    spec = ClipJobSpec(
        job_id="e2e-full-01",
        input_path=str(src),
        output_path=str(out_mp4),
        start_seconds=2.2,
        end_seconds=4.2,
        preset=preset,
        cue_time_base="clip",
        caption_cues=cues,
        encoding=EncodingSpec(encoder="auto", preset="fast", crf=22),
    )

    events = []
    result = render_clip(spec, on_progress=events.append)

    assert result.verification.width == 1080
    assert result.verification.height == 1920
    assert 1.7 <= result.verification.duration_seconds <= 2.3
    assert result.verification.has_audio is True
    assert events[0].stage == "probing"
    assert events[-1].stage == "completed"
    assert events[-1].percent == 100.0

    frame = _extract_frame(out_mp4, 0.8, tmp_path / "frame.png")
    assert frame.size == (1080, 1920)

    # 1. Verify visible magenta border (#FF00FF) on upper-right facecam perimeter.
    cam_x = int(1080 * preset.facecam.target_box.x)
    cam_y = int(1920 * preset.facecam.target_box.y)
    cam_w = int(1080 * preset.facecam.target_box.width)
    assert _region_has_color(
        frame,
        (cam_x - 4, cam_y - 4, cam_x + cam_w + 4, cam_y + 20),
        lambda r, g, b: r > 180 and g < 90 and b > 180,
    )

    # 2. Verify facecam interior shows orange/pink synthetic cam rather than dark blue gameplay.
    assert _region_has_color(
        frame,
        (cam_x + 30, cam_y + 30, cam_x + cam_w - 30, cam_y + 120),
        lambda r, g, b: r > 180 and b < 180,
    )

    # 3. Verify top-left emerald logo (#10B981) rendered.
    assert _region_has_color(
        frame,
        (40, 70, 200, 230),
        lambda r, g, b: g > 140 and r < 80,
    )

    # 4. Verify credit panel accent bar (#8B5CF6) rendered near lower-left area.
    assert _region_has_color(
        frame,
        (40, int(1920 * 0.79), 260, int(1920 * 0.86)),
        lambda r, g, b: b > 180 and r > 90 and g < 130,
    )

    # 5. Verify highlight caption text (#FACC15 yellow or #FFFFFF white) in lower-middle safe zone.
    assert _region_has_color(
        frame,
        (200, int(1920 * 0.60), 880, int(1920 * 0.78)),
        lambda r, g, b: r > 210 and g > 180,
    )


def test_render_no_facecam_and_silent_source_via_cli(tmp_path: Path, capsys) -> None:
    src = generate_synthetic_stream_recording(
        tmp_path / "silent.mp4", duration_seconds=2.5, with_audio=False
    )
    out_mp4 = tmp_path / "out_nofc.mp4"

    preset = default_classic_streamer_preset()
    preset.facecam.enabled = False
    preset.captions.enabled = False

    spec = ClipJobSpec(
        job_id="cli-nofc-01",
        input_path=str(src),
        output_path=str(out_mp4),
        start_seconds=0.0,
        end_seconds=1.5,
        preset=preset,
        encoding=EncodingSpec(encoder="libx264", preset="fast", crf=24),
    )
    spec_path = tmp_path / "job.json"
    spec_path.write_text(
        json.dumps(spec.model_dump(mode="json", by_alias=True), indent=2),
        encoding="utf-8",
    )

    exit_code = cli_main(["render", str(spec_path)])
    assert exit_code == 0

    captured = capsys.readouterr()
    ndjson_lines = [json.loads(line) for line in captured.out.strip().splitlines()]
    assert ndjson_lines[-1]["stage"] == "completed"

    probe = probe_media(out_mp4)
    assert probe.video_streams[0].width == 1080
    assert probe.video_streams[0].height == 1920
    assert probe.has_audio is True


def test_render_default_classic_streamer_preset_fill_crop(tmp_path: Path) -> None:
    src = generate_synthetic_stream_recording(tmp_path / "default_src.mp4", duration_seconds=2.5)
    out_mp4 = tmp_path / "default_out.mp4"

    preset = default_classic_streamer_preset()
    spec = ClipJobSpec(
        job_id="e2e-default-01",
        input_path=str(src),
        output_path=str(out_mp4),
        start_seconds=0.2,
        end_seconds=1.8,
        preset=preset,
        caption_cues=[
            CaptionCue(start_seconds=0.1, end_seconds=1.4, text="Default 9:16 Layout Check")
        ],
        encoding=EncodingSpec(encoder="auto", preset="fast", crf=21),
    )

    result = render_clip(spec)
    assert result.verification.width == 1080
    assert result.verification.height == 1920
    assert result.verification.has_audio is True
    assert 1.3 <= result.verification.duration_seconds <= 1.9

    frame = _extract_frame(out_mp4, 0.7, tmp_path / "default_frame.png")
    cam_x = int(1080 * preset.facecam.target_box.x)
    cam_y = int(1920 * preset.facecam.target_box.y)
    cam_w = int(1080 * preset.facecam.target_box.width)
    # Default white facecam border (#FFFFFF) visible on upper-right edge.
    assert _region_has_color(
        frame,
        (cam_x - 4, cam_y - 4, cam_x + cam_w + 4, cam_y + 18),
        lambda r, g, b: r > 235 and g > 235 and b > 235,
    )
    # Default caption text (#FFFFFF) visible in lower-middle safe zone.
    assert _region_has_color(
        frame,
        (160, int(1920 * 0.62), 920, int(1920 * 0.78)),
        lambda r, g, b: r > 235 and g > 235 and b > 235,
    )


def _measure_color_bbox(img: Image.Image, region: tuple[int, int, int, int], predicate) -> tuple[int, int]:
    x0, y0, x1, y1 = region
    xs: list[int] = []
    ys: list[int] = []
    for yy in range(max(0, y0), min(img.height, y1)):
        for xx in range(max(0, x0), min(img.width, x1)):
            if predicate(*img.getpixel((xx, yy))):
                xs.append(xx)
                ys.append(yy)
    assert xs and ys, f"Color marker missing in region {region}"
    return (max(xs) - min(xs) + 1), (max(ys) - min(ys) + 1)


def test_geometry_circle_proportion_and_sar_dar_across_aspect_ratios(tmp_path: Path) -> None:
    # 16:9 landscape calibration source with 320x184 top-left cam mapped to 4:3 cover + contain
    src_16_9 = generate_geometry_calibration_video(tmp_path / "calib_16_9.mp4", 1280, 720, duration_seconds=1.5)
    # Measure crisp geometry cleanly over solid-color backdrop (no gblur yellow halo interference)
    preset = wide_gameplay_preset()
    preset.gameplay.fit_mode = "solid-color"
    preset.facecam.source_box = NormalizedRect(x=0.0, y=0.0, width=0.25, height=184 / 720)
    preset.facecam.target_box = NormalizedRect(x=0.06, y=0.04, width=0.42, height=0.16)
    preset.facecam.aspect_ratio = "4:3"
    preset.facecam.content_fit = "cover"
    preset.captions.enabled = False

    out_cover = tmp_path / "out_16_9_cover.mp4"
    render_clip(
        ClipJobSpec(
            job_id="geom-cover-01",
            input_path=str(src_16_9),
            output_path=str(out_cover),
            start_seconds=0.0,
            end_seconds=1.0,
            preset=preset,
            encoding=EncodingSpec(encoder="libx264", preset="fast", crf=22),
        )
    )

    ffp = json.loads(
        subprocess.run(
            ["ffprobe", "-v", "error", "-print_format", "json", "-show_streams", str(out_cover)],
            capture_output=True,
            text=True,
            check=True,
        ).stdout
    )
    v = next(s for s in ffp["streams"] if s["codec_type"] == "video")
    assert v["width"] == 1080 and v["height"] == 1920
    assert v.get("sample_aspect_ratio") == "1:1"
    assert v.get("display_aspect_ratio") == "9:16"

    frame = _extract_frame(out_cover, 0.5, tmp_path / "calib_cover.png")
    # Cyan circle inside 4:3 cover facecam must remain round (zero 16:9->4:3 stretch!)
    cw, ch = _measure_color_bbox(frame, (60, 70, 530, 420), lambda r, g, b: g > 170 and b > 190 and r < 110)
    assert abs((cw / ch) - 1.0) <= 0.05, f"Facecam circle stretched: {cw}x{ch}"

    # Yellow center circle inside contain gameplay must remain round
    gw, gh = _measure_color_bbox(frame, (200, 480, 880, 1400), lambda r, g, b: r > 200 and g > 170 and b < 90)
    assert abs((gw / gh) - 1.0) <= 0.05, f"Gameplay circle stretched: {gw}x{gh}"

    # Also test 1:1 square and 9:16 portrait calibration sources via Split Vertical & Classic Fill
    for tag, w, h, p in [
        ("square", 720, 720, balanced_split_preset()),
        ("portrait", 720, 1280, default_classic_streamer_preset()),
    ]:
        p.facecam.enabled = False
        p.captions.enabled = False
        src = generate_geometry_calibration_video(tmp_path / f"calib_{tag}.mp4", w, h, duration_seconds=1.2)
        out = tmp_path / f"out_{tag}.mp4"
        res = render_clip(
            ClipJobSpec(
                job_id=f"geom-{tag}",
                input_path=str(src),
                output_path=str(out),
                start_seconds=0.0,
                end_seconds=0.9,
                preset=p,
                encoding=EncodingSpec(encoder="libx264", preset="fast", crf=24),
            )
        )
        assert res.verification.width == 1080 and res.verification.height == 1920
        frm = _extract_frame(out, 0.4, tmp_path / f"frame_{tag}.png")
        yw, yh = _measure_color_bbox(frm, (150, 200, 930, 1850), lambda r, g, b: r > 200 and g > 170 and b < 90)
        assert abs((yw / yh) - 1.0) <= 0.05, f"{tag} center circle stretched: {yw}x{yh}"
