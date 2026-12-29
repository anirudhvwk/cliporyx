"""FFmpeg execution runner with shell=False, NDJSON progress, and verification."""

from __future__ import annotations

import subprocess
import tempfile
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from osc_contracts import ClipJobSpec, JobProgressEvent

from .composer import build_render_plan
from .probe import detect_encoder_capabilities, probe_media, resolve_encoder
from .verifier import ExportVerificationResult, verify_exported_clip

ProgressCallback = Callable[[JobProgressEvent], None]


@dataclass(frozen=True)
class RenderResult:
    job_id: str
    output_path: str
    encoder_used: str
    ffmpeg_args: list[str]
    verification: ExportVerificationResult


def _emit(
    callback: ProgressCallback | None,
    job_id: str,
    stage: str,
    percent: float,
    message: str,
    output_path: str | None = None,
    error_code: str | None = None,
) -> None:
    if callback is None:
        return
    callback(
        JobProgressEvent(
            job_id=job_id,
            stage=stage,  # type: ignore[arg-type]
            percent=round(max(0.0, min(100.0, percent)), 2),
            message=message,
            output_path=output_path,
            error_code=error_code,
        )
    )


def _encoder_codec_args(encoder: str, preset_speed: str, crf: int) -> list[str]:
    if encoder == "h264_nvenc":
        nv_preset = {"fast": "p2", "medium": "p4", "slow": "p6"}[preset_speed]
        return [
            "-c:v",
            "h264_nvenc",
            "-preset",
            nv_preset,
            "-rc",
            "vbr",
            "-cq",
            str(crf),
            "-b:v",
            "0",
        ]
    return [
        "-c:v",
        "libx264",
        "-preset",
        preset_speed,
        "-crf",
        str(crf),
    ]


def render_clip(
    spec: ClipJobSpec,
    on_progress: ProgressCallback | None = None,
    ffmpeg_bin: str = "ffmpeg",
    ffprobe_bin: str = "ffprobe",
) -> RenderResult:
    """Probe input, compile filtergraph, execute FFmpeg with shell=False, and verify output."""
    _emit(on_progress, spec.job_id, "probing", 5.0, "Probing source media and encoders")
    probe = probe_media(spec.input_path, ffprobe_bin=ffprobe_bin)
    capabilities = detect_encoder_capabilities(ffmpeg_bin=ffmpeg_bin)
    encoder = resolve_encoder(spec.encoding.encoder, capabilities)

    output_path = Path(spec.output_path).resolve()
    output_path.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="osc_render_") as tmp_dir_str:
        work_dir = Path(tmp_dir_str)
        _emit(on_progress, spec.job_id, "preparing", 15.0, "Preparing vertical composition")
        plan = build_render_plan(spec=spec, probe=probe, work_dir=work_dir)

        cmd = [
            ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-progress",
            "pipe:1",
            "-nostats",
            *plan.input_args,
            "-filter_complex",
            plan.filter_complex,
            "-map",
            plan.video_map,
            "-map",
            plan.audio_map,
            "-fps_mode",
            "cfr",
            "-r",
            str(plan.target_fps),
            *_encoder_codec_args(encoder, spec.encoding.preset, spec.encoding.crf),
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            f"{spec.encoding.audio_bitrate_kbps}k",
            "-ar",
            str(spec.encoding.audio_sample_rate_hz),
            "-movflags",
            "+faststart",
            str(output_path),
        ]

        _emit(on_progress, spec.job_id, "rendering", 20.0, f"Rendering with {encoder}")
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            shell=False,
        )

        duration_us = max(1, int(plan.clip_duration_seconds * 1_000_000))
        if proc.stdout is not None:
            for line in proc.stdout:
                stripped = line.strip()
                if stripped.startswith("out_time_us="):
                    try:
                        out_us = int(stripped.split("=", 1)[1])
                        ratio = max(0.0, min(1.0, out_us / duration_us))
                        pct = 20.0 + ratio * 70.0
                        _emit(on_progress, spec.job_id, "rendering", pct, "Encoding vertical clip")
                    except ValueError:
                        continue

        stderr_output = proc.stderr.read() if proc.stderr is not None else ""
        return_code = proc.wait()

        if return_code != 0:
            err_msg = stderr_output.strip() or f"FFmpeg exited with status {return_code}"
            _emit(
                on_progress,
                spec.job_id,
                "failed",
                0.0,
                err_msg,
                error_code="FFMPEG_RENDER_FAILED",
            )
            raise RuntimeError(f"FFmpeg render failed: {err_msg}")

    _emit(on_progress, spec.job_id, "verifying", 92.0, "Verifying rendered output with ffprobe")
    verification = verify_exported_clip(
        output_path=output_path,
        expected_width=plan.expected_width,
        expected_height=plan.expected_height,
        expected_duration_seconds=plan.clip_duration_seconds,
        expect_audio=True,
        ffprobe_bin=ffprobe_bin,
    )

    _emit(
        on_progress,
        spec.job_id,
        "completed",
        100.0,
        "Clip export verified",
        output_path=verification.output_path,
    )
    return RenderResult(
        job_id=spec.job_id,
        output_path=verification.output_path,
        encoder_used=encoder,
        ffmpeg_args=cmd,
        verification=verification,
    )


def render_single_preview_frame(
    spec: ClipJobSpec,
    clip_time_seconds: float,
    output_png_path: str | Path,
    ffmpeg_bin: str = "ffmpeg",
    ffprobe_bin: str = "ffprobe",
) -> Path:
    """Render one exact 1080x1920 PNG preview frame at `clip_time_seconds` via the production filtergraph."""
    probe = probe_media(spec.input_path, ffprobe_bin=ffprobe_bin)
    out_png = Path(output_png_path).resolve()
    out_png.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="osc_frame_") as tmp_dir_str:
        work_dir = Path(tmp_dir_str)
        plan = build_render_plan(spec=spec, probe=probe, work_dir=work_dir)
        t_clamped = max(0.0, min(max(0.0, plan.clip_duration_seconds - 0.04), float(clip_time_seconds)))
        preview_filter_complex = plan.filter_complex
        if plan.audio_map and plan.audio_map in preview_filter_complex:
            preview_filter_complex = f"{preview_filter_complex};{plan.audio_map}anullsink"
        cmd = [
            ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            *plan.input_args,
            "-filter_complex",
            preview_filter_complex,
            "-map",
            plan.video_map,
            "-ss",
            f"{t_clamped:.3f}",
            "-frames:v",
            "1",
            str(out_png),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", shell=False, timeout=45, check=False)
        if proc.returncode != 0 or not out_png.is_file():
            raise RuntimeError(f"Preview frame render failed: {proc.stderr.strip()}")
    return out_png

