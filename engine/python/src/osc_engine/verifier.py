"""Post-render FFprobe verification ensuring exported clips match spec."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from osc_contracts import MediaProbeResult

from .probe import probe_media


class ExportVerificationError(RuntimeError):
    """Raised when an exported video fails structural or duration validation."""


@dataclass(frozen=True)
class ExportVerificationResult:
    output_path: str
    size_bytes: int
    width: int
    height: int
    duration_seconds: float
    has_audio: bool
    codec_name: str
    probe: MediaProbeResult


def verify_exported_clip(
    output_path: str | Path,
    expected_width: int,
    expected_height: int,
    expected_duration_seconds: float,
    expect_audio: bool = True,
    duration_tolerance_seconds: float = 0.45,
    ffprobe_bin: str = "ffprobe",
) -> ExportVerificationResult:
    """Validate rendered output via ffprobe before reporting job completion."""
    path = Path(output_path)
    if not path.exists() or not path.is_file():
        raise ExportVerificationError(f"Exported file does not exist: {path}")

    probe = probe_media(path, ffprobe_bin=ffprobe_bin)
    if probe.size_bytes <= 0:
        raise ExportVerificationError(f"Exported file is empty (0 bytes): {path}")
    if not probe.has_video or not probe.video_streams:
        raise ExportVerificationError(f"Exported file has no video stream: {path}")

    stream = probe.video_streams[0]
    if stream.width != expected_width or stream.height != expected_height:
        raise ExportVerificationError(
            f"Resolution mismatch: expected {expected_width}x{expected_height}, "
            f"got {stream.width}x{stream.height}"
        )

    diff = abs(probe.duration_seconds - expected_duration_seconds)
    if diff > duration_tolerance_seconds:
        raise ExportVerificationError(
            f"Duration mismatch: expected ~{expected_duration_seconds:.2f}s, "
            f"got {probe.duration_seconds:.2f}s (diff {diff:.2f}s)"
        )

    if expect_audio and not probe.has_audio:
        raise ExportVerificationError(f"Expected audio stream missing in {path}")

    return ExportVerificationResult(
        output_path=str(path.resolve()),
        size_bytes=probe.size_bytes,
        width=stream.width,
        height=stream.height,
        duration_seconds=probe.duration_seconds,
        has_audio=probe.has_audio,
        codec_name=stream.codec_name,
        probe=probe,
    )
