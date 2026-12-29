"""Media probing and hardware encoder detection via ffprobe and ffmpeg."""

from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path

from osc_contracts import AudioStreamInfo, EncoderChoice, MediaProbeResult, VideoStreamInfo


@dataclass(frozen=True)
class EncoderCapabilities:
    """Detected FFmpeg H.264 encoder availability on the current machine."""

    has_libx264: bool
    has_h264_nvenc: bool
    preferred_encoder: str


def parse_fraction_fps(raw_rate: str | None) -> float:
    """Convert FFmpeg rational frame rate strings like '60000/1001' into float FPS."""
    if not raw_rate or raw_rate in {"0/0", "N/A"}:
        return 0.0
    try:
        return float(Fraction(raw_rate))
    except (ValueError, ZeroDivisionError):
        return 0.0


def probe_media(input_path: str | Path, ffprobe_bin: str = "ffprobe") -> MediaProbeResult:
    """Inspect a local video file using ffprobe with shell=False."""
    path = Path(input_path)
    if not path.exists() or not path.is_file():
        raise FileNotFoundError(f"Media file not found: {path}")

    cmd = [
        ffprobe_bin,
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        str(path),
    ]
    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        shell=False,
        check=False,
    )
    if proc.returncode != 0:
        detail = proc.stderr.strip() or f"exit code {proc.returncode}"
        raise RuntimeError(f"ffprobe failed for '{path}': {detail}")

    payload = json.loads(proc.stdout)
    fmt = payload.get("format", {})
    streams = payload.get("streams", [])

    video_streams: list[VideoStreamInfo] = []
    audio_streams: list[AudioStreamInfo] = []

    for stream in streams:
        codec_type = stream.get("codec_type")
        if codec_type == "video":
            avg_fps = parse_fraction_fps(stream.get("avg_frame_rate"))
            r_fps = parse_fraction_fps(stream.get("r_frame_rate"))
            width = int(stream.get("width") or 0)
            height = int(stream.get("height") or 0)
            if width <= 0 or height <= 0:
                continue
            video_streams.append(
                VideoStreamInfo(
                    index=int(stream.get("index", 0)),
                    codec_name=str(stream.get("codec_name") or "unknown"),
                    width=width,
                    height=height,
                    pix_fmt=stream.get("pix_fmt"),
                    avg_fps=round(avg_fps, 4),
                    r_fps=round(r_fps, 4),
                )
            )
        elif codec_type == "audio":
            audio_streams.append(
                AudioStreamInfo(
                    index=int(stream.get("index", 0)),
                    codec_name=str(stream.get("codec_name") or "unknown"),
                    sample_rate_hz=int(stream.get("sample_rate") or 0),
                    channels=int(stream.get("channels") or 0),
                )
            )

    duration_raw = fmt.get("duration")
    duration_seconds = float(duration_raw) if duration_raw is not None else 0.0
    bit_rate_raw = fmt.get("bit_rate")
    bit_rate_bps = int(bit_rate_raw) if bit_rate_raw is not None else None
    size_raw = fmt.get("size")
    size_bytes = int(size_raw) if size_raw is not None else path.stat().st_size

    is_vfr = False
    if video_streams:
        primary = video_streams[0]
        if primary.avg_fps > 0 and primary.r_fps > 0:
            is_vfr = abs(primary.avg_fps - primary.r_fps) > 0.5

    return MediaProbeResult(
        path=str(path.resolve()),
        format_name=str(fmt.get("format_name") or "unknown"),
        duration_seconds=round(duration_seconds, 4),
        size_bytes=size_bytes,
        bit_rate_bps=bit_rate_bps,
        has_video=bool(video_streams),
        has_audio=bool(audio_streams),
        is_variable_frame_rate=is_vfr,
        video_streams=video_streams,
        audio_streams=audio_streams,
    )


def _probe_encoder_usable(ffmpeg_bin: str, encoder_name: str) -> bool:
    """Verify an encoder both exists in FFmpeg and initializes on current hardware."""
    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=256x256:r=30:d=0.1",
        "-c:v",
        encoder_name,
        "-f",
        "null",
        "-",
    ]
    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        shell=False,
        check=False,
    )
    return proc.returncode == 0


def detect_encoder_capabilities(ffmpeg_bin: str = "ffmpeg") -> EncoderCapabilities:
    """Inspect available H.264 encoders and test whether NVENC actually initializes."""
    proc = subprocess.run(
        [ffmpeg_bin, "-hide_banner", "-encoders"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        shell=False,
        check=False,
    )
    stdout = proc.stdout if proc.returncode == 0 else ""
    has_libx264 = "libx264" in stdout
    listed_nvenc = "h264_nvenc" in stdout
    has_nvenc = listed_nvenc and _probe_encoder_usable(ffmpeg_bin, "h264_nvenc")

    if not has_libx264 and not has_nvenc:
        # Fallback probe in case encoder listing format differs
        has_libx264 = _probe_encoder_usable(ffmpeg_bin, "libx264")

    preferred = "h264_nvenc" if has_nvenc else "libx264"
    return EncoderCapabilities(
        has_libx264=has_libx264,
        has_h264_nvenc=has_nvenc,
        preferred_encoder=preferred,
    )


def resolve_encoder(
    requested: EncoderChoice,
    capabilities: EncoderCapabilities,
) -> str:
    """Choose concrete FFmpeg H.264 encoder respecting availability and user preference."""
    if requested == "auto":
        return capabilities.preferred_encoder
    if requested == "h264_nvenc":
        if capabilities.has_h264_nvenc:
            return "h264_nvenc"
        if capabilities.has_libx264:
            return "libx264"
        raise RuntimeError("Requested h264_nvenc is unavailable and no libx264 fallback found")
    if requested == "libx264":
        if not capabilities.has_libx264:
            raise RuntimeError("Requested libx264 encoder is unavailable in FFmpeg")
        return "libx264"
    raise ValueError(f"Unsupported encoder choice: {requested}")
