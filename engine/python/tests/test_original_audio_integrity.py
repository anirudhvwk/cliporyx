from pathlib import Path
import subprocess

import numpy as np
from osc_contracts import CaptionCue, ClipJobSpec, gameplay_only_preset
from osc_engine import captions_asr
from osc_engine.renderer import render_clip


def test_editorial_text_preserves_source_audio(tmp_path: Path) -> None:
    source = tmp_path / "source.mp4"
    subprocess.run([
        "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=black:size=320x240:rate=30",
        "-f", "lavfi", "-i", "sine=frequency=731:sample_rate=48000", "-t", "1.5",
        "-c:v", "libx264", "-c:a", "aac", str(source),
    ], check=True)
    preset = gameplay_only_preset()
    destination = tmp_path / "export.mp4"
    render_clip(ClipJobSpec(
        job_id="audio-preservation", input_path=str(source), output_path=str(destination),
        start_seconds=0.0, end_seconds=1.5, preset=preset,
        caption_cues=[CaptionCue(start_seconds=0.1, end_seconds=1.2, text="EDITORIAL TEXT")],
    ))

    def spectrum(path: Path) -> np.ndarray:
        pcm = subprocess.check_output([
            "ffmpeg", "-v", "error", "-ss", "0.25", "-i", str(path),
            "-t", "1", "-ac", "1", "-ar", "48000", "-f", "f32le", "pipe:1",
        ])
        signal = np.frombuffer(pcm, np.float32)
        assert len(signal) == 48000
        return np.abs(np.fft.rfft(signal * np.hanning(len(signal))))

    original, exported = spectrum(source), spectrum(destination)
    assert int(exported.argmax()) == int(original.argmax()) == 731
    assert 0.94 < np.linalg.norm(exported) / np.linalg.norm(original) < 1.06
    assert float(np.dot(original, exported) / (np.linalg.norm(original) * np.linalg.norm(exported))) > 0.99


def test_silent_source_does_not_call_recognizer_or_invent_cues(tmp_path: Path, monkeypatch) -> None:
    source = tmp_path / "silent.mp4"
    subprocess.run([
        "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=black:size=320x240:rate=30",
        "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "0.8",
        "-c:v", "libx264", "-c:a", "aac", str(source),
    ], check=True)

    def unexpected_model_load(**kwargs):
        raise AssertionError("silent audio must be rejected before ASR")

    monkeypatch.setattr(captions_asr, "load_whisper_model", unexpected_model_load)
    transcript = captions_asr.transcribe_clip_interval(source)
    assert transcript.cues == []
    assert transcript.words == []
    assert "silent" in (transcript.no_speech_reason or "").lower()
