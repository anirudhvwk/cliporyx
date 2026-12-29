"""Synthetic media & PNG logo generators for automated engine verification."""

from __future__ import annotations

import subprocess
from pathlib import Path

from PIL import Image, ImageDraw


def generate_synthetic_stream_recording(
    output_path: Path,
    duration_seconds: float = 4.0,
    width: int = 1920,
    height: int = 1080,
    fps: int = 30,
    with_audio: bool = True,
    ffmpeg_bin: str = "ffmpeg",
) -> Path:
    """Create a synthetic 16:9 recording with gameplay grid + distinct upper-right facecam zone."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    cam_x = int(width * 0.72)
    cam_y = int(height * 0.04)
    cam_w = int(width * 0.24)
    cam_h = int(height * 0.24)

    # Distinct blue-teal gameplay backdrop + moving testsrc2 strip + warm orange/magenta facecam box.
    filter_complex = (
        f"[0:v]drawbox=x=0:y=0:w={width}:h={height}:color=#102A43@1.0:t=fill,"
        f"drawbox=x={cam_x}:y={cam_y}:w={cam_w}:h={cam_h}:color=#F97316@1.0:t=fill,"
        f"drawbox=x={cam_x + 30}:y={cam_y + 30}:w={cam_w - 60}:h={cam_h - 60}:color=#EC4899@1.0:t=fill[bg];"
        f"[1:v]scale=320:180[pip];"
        f"[bg][pip]overlay=x='mod(t*180,{width - 320})':y={int(height * 0.55)}[vout]"
    )

    cmd = [
        ffmpeg_bin,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        f"color=c=#102A43:s={width}x{height}:r={fps}:d={duration_seconds}",
        "-f",
        "lavfi",
        "-i",
        f"testsrc2=s=320x180:r={fps}:d={duration_seconds}",
    ]
    if with_audio:
        cmd.extend(
            [
                "-f",
                "lavfi",
                "-i",
                f"sine=frequency=440:sample_rate=48000:duration={duration_seconds}",
            ]
        )

    cmd.extend(["-filter_complex", filter_complex, "-map", "[vout]"])
    if with_audio:
        cmd.extend(["-map", "2:a", "-c:a", "aac", "-b:a", "128k"])
    cmd.extend(
        [
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            str(output_path),
        ]
    )

    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        shell=False,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"Failed to synthesize test video: {proc.stderr.strip()}")
    return output_path


def generate_synthetic_logo_png(output_path: Path, size: int = 192) -> Path:
    """Create a transparent RGBA PNG geometric brand emblem for overlay testing."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.ellipse([(8, 8), (size - 8, size - 8)], fill=(16, 185, 129, 255))
    mid = size // 2
    r = size // 4
    draw.polygon(
        [(mid, mid - r), (mid + r, mid), (mid, mid + r), (mid - r, mid)],
        fill=(255, 255, 255, 255),
    )
    img.save(output_path, format="PNG")
    return output_path


def generate_geometry_calibration_video(
    output_path: Path,
    width: int = 1280,
    height: int = 720,
    duration_seconds: float = 2.0,
    fps: int = 30,
    ffmpeg_bin: str = "ffmpeg",
) -> Path:
    """Create a synthetic calibration clip with square grid + true circles in center and corners."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    png_path = output_path.with_suffix(".calib.png")
    img = Image.new("RGB", (width, height), (15, 23, 42))
    draw = ImageDraw.Draw(img)

    # Crisp 64x64 square grid across entire canvas
    for x in range(0, width, 64):
        draw.line([(x, 0), (x, height - 1)], fill=(51, 65, 85), width=2)
    for y in range(0, height, 64):
        draw.line([(0, y), (width - 1, y)], fill=(51, 65, 85), width=2)

    # Center gameplay reference true circle (#FACC15 yellow)
    r_main = max(24, min(width, height) // 6)
    cx_m, cy_m = width // 2, height // 2
    draw.ellipse(
        [(cx_m - r_main, cy_m - r_main), (cx_m + r_main, cy_m + r_main)],
        fill=(250, 204, 21),
    )

    # Top-left 320x184 (scaled proportionally for arbitrary WxH) webcam region with true cyan circle
    cam_w = max(64, round(width * 0.25))
    cam_h = max(48, round(height * (184 / 720)))
    r_cam = max(14, min(cam_w, cam_h) // 3)
    draw.rectangle([(0, 0), (cam_w - 1, cam_h - 1)], fill=(30, 41, 59))
    draw.ellipse(
        [(cam_w // 2 - r_cam, cam_h // 2 - r_cam), (cam_w // 2 + r_cam, cam_h // 2 + r_cam)],
        fill=(34, 211, 238),
    )

    # Top-right webcam region with true magenta circle
    tr_x = width - cam_w
    draw.rectangle([(tr_x, 0), (width - 1, cam_h - 1)], fill=(30, 41, 59))
    draw.ellipse(
        [(tr_x + cam_w // 2 - r_cam, cam_h // 2 - r_cam), (tr_x + cam_w // 2 + r_cam, cam_h // 2 + r_cam)],
        fill=(232, 121, 249),
    )

    img.save(png_path, format="PNG")
    try:
        cmd = [
            ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-loop",
            "1",
            "-i",
            str(png_path),
            "-f",
            "lavfi",
            "-i",
            f"sine=frequency=440:sample_rate=48000:duration={duration_seconds}",
            "-t",
            f"{duration_seconds}",
            "-r",
            str(fps),
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-shortest",
            str(output_path),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, shell=False, check=False)
        if proc.returncode != 0:
            raise RuntimeError(f"Calibration clip generation failed: {proc.stderr.strip()}")
    finally:
        png_path.unlink(missing_ok=True)
    return output_path
