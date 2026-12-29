"""Local Faster-Whisper speech transcription with VAD, Hinglish support, and hallucination gating.

Devanagari transliteration tables adapted cleanly from MIT-licensed clip.py
(Copyright (c) 2026 AnIntellectualBeing), upgraded with strict confidence/looping
filters, structured clip-relative word timings, and CPU-fallback guarantees.
"""

from __future__ import annotations

import os
import re
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from osc_contracts import (
    CaptionCue,
    CaptionWord,
    TranscriptResult,
    TranscriptWord,
)

from .captions import mask_profanity_word
from .owner_asr import review_gaps, romanize_token, speech_focus, merge_review_recovery
from .caption_recovery import uncovered_windows, append_recovered
from .facecam_detector import default_models_dir
from .probe import probe_media

_DEVANAGARI_CONSONANTS = {
    "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "ng",
    "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "ny",
    "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n",
    "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
    "प": "p", "फ": "ph", "ब": "b", "भ": "bh", "म": "m",
    "य": "y", "र": "r", "ल": "l", "व": "v", "श": "sh",
    "ष": "sh", "स": "s", "ह": "h", "ळ": "l", "क़": "q",
    "ख़": "kh", "ग़": "gh", "ज़": "z", "ड़": "r", "ढ़": "rh",
    "फ़": "f",
}
_DEVANAGARI_VOWELS = {
    "अ": "a", "आ": "aa", "इ": "i", "ई": "ee", "उ": "u", "ऊ": "oo",
    "ऋ": "ri", "ए": "e", "ऐ": "ai", "ओ": "o", "औ": "au",
}
_DEVANAGARI_MATRAS = {
    "ा": "aa", "ि": "i", "ी": "ee", "ु": "u", "ू": "oo", "ृ": "ri",
    "े": "e", "ै": "ai", "ो": "o", "ौ": "au",
}
_DEVANAGARI_VIRAMA = "्"


def romanize_hindi(text: str) -> str:
    """Convert Devanagari Hindi text into readable Latin Hinglish characters."""
    result: list[str] = []
    index = 0
    while index < len(text):
        char = text[index]
        if char in _DEVANAGARI_CONSONANTS:
            consonant = char
            if index + 1 < len(text) and text[index + 1] == "़" and char + "़" in _DEVANAGARI_CONSONANTS:
                consonant = char + "़"
                index += 1
            result.append(_DEVANAGARI_CONSONANTS[consonant])
            index += 1
            if index < len(text) and text[index] in _DEVANAGARI_MATRAS:
                result.append(_DEVANAGARI_MATRAS[text[index]])
                index += 1
            elif index < len(text) and text[index] == _DEVANAGARI_VIRAMA:
                index += 1
            else:
                result.append("a")
            continue
        if char in _DEVANAGARI_VOWELS:
            result.append(_DEVANAGARI_VOWELS[char])
        elif char in {"ं", "ँ"}:
            result.append("n")
        elif char == "ः":
            result.append("h")
        elif char == "ऽ":
            result.append("'")
        elif char in {"।", "॥"}:
            result.append(". ")
        elif char != _DEVANAGARI_VIRAMA:
            result.append(char)
        index += 1
    return "".join(result)


def contains_arabic_script(text: str) -> bool:
    return any(
        "\u0600" <= ch <= "\u06ff" or "\u0750" <= ch <= "\u077f" or "\u08a0" <= ch <= "\u08ff"
        for ch in text
    )


@dataclass(frozen=True)
class RawSegmentInfo:
    start: float
    end: float
    text: str
    no_speech_prob: float
    avg_logprob: float
    compression_ratio: float
    words: list[TranscriptWord]


_MODEL_CACHE: dict[tuple[str, str, str], Any] = {}
_CUDA_USABLE: bool | None = None
_NVIDIA_DLL_DIRS_REGISTERED = False


def register_nvidia_runtime_dlls() -> list[str]:
    """Expose official NVIDIA pip wheel DLL folders to CTranslate2 on Windows.

    ctranslate2 loads cuBLAS/cuDNN via LoadLibrary at model init. Python 3.8+ does not
    search site-packages/nvidia/*/bin by default and os.add_dll_directory handles are
    process-wide, so register them once before the CUDA backend is probed. Official
    wheel DLLs (nvidia-cublas-cu12 / nvidia-cudnn-cu12) only; never arbitrary downloads.
    """
    global _NVIDIA_DLL_DIRS_REGISTERED
    import site

    if _NVIDIA_DLL_DIRS_REGISTERED:
        return []
    registered: list[str] = []
    roots: list[Path] = []
    for base in [Path(p) for p in site.getsitepackages()] + [Path(site.getusersitepackages())]:
        nvidia_root = base / "nvidia"
        if nvidia_root.is_dir():
            roots.append(nvidia_root)
    for root in roots:
        for sub in sorted(root.glob("*/bin")):
            if not sub.is_dir():
                continue
            try:
                if hasattr(os, "add_dll_directory"):
                    os.add_dll_directory(str(sub))
                os.environ["PATH"] = str(sub) + os.pathsep + os.environ.get("PATH", "")
                registered.append(str(sub))
            except OSError:
                continue
    _NVIDIA_DLL_DIRS_REGISTERED = True
    return registered


def mark_cuda_unusable() -> None:
    """Disable broken CUDA backend for subsequent calls in this process and evict stale models."""
    global _CUDA_USABLE
    _CUDA_USABLE = False
    for key in [k for k in _MODEL_CACHE if k[1] == "cuda"]:
        _MODEL_CACHE.pop(key, None)


def load_whisper_model(
    model_name: str = "base",
    device_pref: str = "auto",
) -> tuple[Any, str, list[str]]:
    """Load Faster-Whisper locally using CUDA if usable, otherwise safe CPU int8 fallback."""
    os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
    whisper_dir = default_models_dir() / "whisper"
    whisper_dir.mkdir(parents=True, exist_ok=True)
    diagnostics: list[str] = []

    register_nvidia_runtime_dlls()
    import ctranslate2
    from faster_whisper import WhisperModel

    candidates: list[tuple[str, str]] = []
    if device_pref in {"auto", "cuda"} and _CUDA_USABLE is not False and ctranslate2.get_cuda_device_count() > 0:
        candidates.append(("cuda", "float16"))
        if device_pref == "cuda":
            candidates.append(("cuda", "int8_float16"))
    candidates.append(("cpu", "int8"))

    last_err: Exception | None = None
    for dev, compute in candidates:
        key = (model_name, dev, compute)
        if key in _MODEL_CACHE:
            return _MODEL_CACHE[key], f"{dev}/{compute}", diagnostics
        # Cached snapshots first so normal clipping never stalls on HuggingFace Hub HTTP checks;
        # only an explicit missing-model fallback performs an official Hub download.
        attempts: list[tuple[bool, str | None]] = [
            (True, str(whisper_dir)),
            (True, None),
        ]
        if os.environ.get("OSC_ASR_ALLOW_DOWNLOAD", "1") != "0":
            attempts.append((False, str(whisper_dir)))
        for local_only, cache_root in attempts:
            try:
                model = WhisperModel(
                    model_name,
                    device=dev,
                    compute_type=compute,
                    download_root=cache_root,
                    local_files_only=local_only,
                )
                _MODEL_CACHE[key] = model
                return model, f"{dev}/{compute}", diagnostics
            except Exception as exc:
                last_err = exc
                if local_only:
                    continue
                if dev == "cuda":
                    mark_cuda_unusable()
                diagnostics.append(f"{dev}/{compute} unavailable ({exc}); falling back to next backend.")

    raise RuntimeError(f"Failed to initialize Faster-Whisper '{model_name}': {last_err}")


def extract_audio_pcm_16k(
    input_path: str | Path,
    start_seconds: float,
    duration_seconds: float,
    ffmpeg_bin: str = "ffmpeg",
) -> np.ndarray:
    """Decode only the selected interval to 16 kHz mono float32 PCM via FFmpeg."""
    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        f"{max(0.0, start_seconds):.3f}",
        "-t",
        f"{max(0.1, duration_seconds):.3f}",
        "-i",
        str(Path(input_path).resolve()),
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-f",
        "f32le",
        "-",
    ]
    proc = subprocess.run(cmd, capture_output=True, shell=False, check=False)
    if proc.returncode != 0:
        raise RuntimeError(f"Audio extraction failed: {proc.stderr.decode('utf-8', errors='ignore')}")
    return np.frombuffer(proc.stdout, dtype=np.float32).copy()


def _speech_band_energy_ratio(pcm_16k: np.ndarray | None, start_s: float, end_s: float) -> float | None:
    """Measure fraction of energy inside human vocal fundamental/formant band (250-3400 Hz)."""
    if pcm_16k is None or pcm_16k.size < 400:
        return None
    i0 = max(0, int(round(start_s * 16000)))
    i1 = min(pcm_16k.size, int(round(end_s * 16000)))
    if i1 - i0 < 400:
        return None
    seg = pcm_16k[i0:i1]
    win = np.hanning(len(seg)).astype(np.float32)
    spec = np.abs(np.fft.rfft(seg * win)) ** 2
    freqs = np.fft.rfftfreq(len(seg), d=1.0 / 16000.0)
    total = float(np.sum(spec))
    if total <= 1e-12:
        return 0.0
    vocal = float(np.sum(spec[(freqs >= 250.0) & (freqs <= 3400.0)]))
    return round(vocal / total, 3)


def group_words_into_cues(
    words: list[TranscriptWord],
    max_words_per_line: int = 4,
    max_chars_per_cue: int = 30,
    pause_threshold_s: float = 0.55,
    break_on_sentence_end: bool = True,
    cue_hold_ms: int = 150,
    clip_duration_seconds: float | None = None,
    uncertain_spans: list[tuple[float, float, str]] | None = None,
) -> list[CaptionCue]:
    """Group word timestamps into readable non-overlapping phrases with word timings & review flags."""
    if not words:
        return []
    cues: list[CaptionCue] = []
    buf: list[TranscriptWord] = []
    cap_words = max(1, min(12, int(max_words_per_line)))
    cap_chars = max(8, min(80, int(max_chars_per_cue)))
    spans = uncertain_spans or []

    def _flush() -> None:
        if not buf:
            return
        cue_start = max(0.0, buf[0].start_seconds)
        cue_end = max(cue_start + 0.08, buf[-1].end_seconds)
        phrase = " ".join(w.word for w in buf).strip()
        if phrase:
            probs = [float(w.probability) for w in buf]
            mean_prob = round(sum(probs) / len(probs), 3) if probs else 1.0
            low_frac = sum(1 for p in probs if p < 0.25) / max(1, len(probs))
            overlap_reasons = [
                reason for (us, ue, reason) in spans if min(cue_end, ue) > max(cue_start, us)
            ]
            needs_review = bool(overlap_reasons or mean_prob < 0.55 or low_frac > 0.35)
            review_reason = (
                overlap_reasons[0]
                if overlap_reasons
                else ("Low word recognition confidence; verify transcript." if needs_review else None)
            )
            cues.append(
                CaptionCue(
                    start_seconds=round(cue_start, 3),
                    end_seconds=round(cue_end, 3),
                    text=phrase,
                    confidence=mean_prob,
                    needs_review=needs_review,
                    review_reason=review_reason,
                    words=[
                        CaptionWord(
                            start_seconds=round(w.start_seconds, 3),
                            end_seconds=round(max(w.start_seconds + 0.04, w.end_seconds), 3),
                            word=w.word,
                        )
                        for w in buf
                    ],
                )
            )
        buf.clear()

    for w in words:
        if buf:
            prev = buf[-1]
            cur_chars = sum(len(x.word) + 1 for x in buf) + len(w.word)
            gap = w.start_seconds - prev.end_seconds
            ends_sentence = break_on_sentence_end and bool(re.search(r"[.!?…]$", prev.word))
            if (
                gap > pause_threshold_s
                or ends_sentence
                or len(buf) >= cap_words
                or cur_chars > cap_chars
            ):
                _flush()
        buf.append(w)
    _flush()

    hold_s = max(0.0, float(cue_hold_ms) / 1000.0)
    if hold_s > 0.0 and cues:
        for i, cue in enumerate(cues):
            next_start = cues[i + 1].start_seconds if i + 1 < len(cues) else None
            target_end = cue.end_seconds + hold_s
            if next_start is not None:
                target_end = min(target_end, next_start)
            if clip_duration_seconds is not None:
                target_end = min(target_end, clip_duration_seconds)
            cue.end_seconds = round(max(cue.end_seconds, target_end), 3)

    return cues


def suspect_loops(segments: list[RawSegmentInfo]) -> set[int]:
    """Repetition needs independent evidence. Keep clear repeated reactions."""
    seen: dict[tuple[str, ...], tuple[float, int]] = {}
    history: list[str] = []
    bad: set[int] = set()
    for i, s in enumerate(segments):
        for w in s.words:
            history.append(re.sub(r"[^\w\u0900-\u097f]", "", w.word.casefold()))
            if len(history) < 3:
                continue
            key = tuple(history[-3:])
            time_s, first = seen.get(key, (-100, i))
            seen[key] = (w.start_seconds, i)
            if w.start_seconds - time_s <= 6 and (
                s.avg_logprob < -.65 or s.no_speech_prob > .45
                or w.end_seconds <= w.start_seconds or s.compression_ratio > 2.1
            ):
                bad.update(range(first, i+1))

    # Degenerate in-segment repeats (same token >=4x or same bigram >=3x) and
    # impossible word rates are hallucination symptoms even without cross-segment loops.
    for i, s in enumerate(segments):
        tokens = [
            re.sub(r"[^\w\u0900-\u097f]", "", w.word.casefold())
            for w in s.words
        ]
        tokens = [t for t in tokens if t]
        if not tokens:
            continue
        suspicious_acoustics = (
            s.avg_logprob < -.45 or s.no_speech_prob > .30 or s.compression_ratio > 1.95
        )
        if not suspicious_acoustics:
            continue
        max_run = 1
        run = 1
        for prev, cur in zip(tokens, tokens[1:]):
            run = run + 1 if cur == prev else 1
            max_run = max(max_run, run)
        bigrams = list(zip(tokens, tokens[1:]))
        max_bigram = max((bigrams.count(pair) for pair in set(bigrams)), default=0)
        word_rate = len(tokens) / max(0.2, s.end - s.start)
        if max_run >= 4 or max_bigram >= 3 or word_rate > 9.0:
            bad.add(i)
    return bad


def build_transcript_from_segments(
    segments: list[RawSegmentInfo],
    language: str,
    language_probability: float,
    duration_seconds: float,
    backend_used: str = "cpu/int8",
    model_name: str = "base",
    transcription_ms: float = 0.0,
    forced_language: str | None = None,
    hinglish_transliterate: bool = False,
    profanity_filter: bool = False,
    max_words_per_line: int = 4,
    max_chars_per_cue: int = 28,
    max_pause_seconds: float = 0.60,
    break_on_sentence_end: bool = True,
    cue_hold_ms: int = 150,
    extra_diagnostics: list[str] | None = None,
    pcm_16k: np.ndarray | None = None,
) -> TranscriptResult:
    """Filter low-confidence/hallucinated segments and build editable structured transcript."""
    diags = list(extra_diagnostics or [])

    if os.environ.get("OSC_EDITING_DNA_V2") == "1" and not forced_language and language == "hi":
        text = " ".join(seg.text for seg in segments)
        # Script evidence, not a claim of perfect spoken-language identification.
        if re.search(r"[\u0900-\u097f]", text) and re.search(r"\b[A-Za-z]{2,}\b", text):
            hinglish_transliterate = True

    if language == "hi" and any(contains_arabic_script(seg.text) for seg in segments):
        return TranscriptResult(
            language=language,
            language_probability=round(language_probability, 3),
            display_language="none",
            hinglish_applied=False,
            backend_used=backend_used,
            model_name=model_name,
            duration_seconds=round(duration_seconds, 3),
            transcription_ms=round(transcription_ms, 1),
            words=[],
            cues=[],
            no_speech_reason="Hindi transcription returned unsupported Arabic script; omitted to prevent bad captions.",
            diagnostics=diags,
        )

    confident_words: list[TranscriptWord] = []
    uncertain_spans: list[tuple[float, float, str]] = []
    skipped_low_conf = 0
    last_word_end = 0.0
    loops = suspect_loops(segments)
    for i, seg in enumerate(segments):
        if i in loops:
            diags.append("NEEDS_REVIEW: repetition with weak acoustic or timing evidence.")
            skipped_low_conf += 1
            continue
        # Strict anti-hallucination gate against SFX/music false transcriptions
        if seg.no_speech_prob > 0.65:
            skipped_low_conf += 1
            continue
        if seg.avg_logprob < -0.95 or seg.compression_ratio > 2.35:
            skipped_low_conf += 1
            continue
        if not forced_language and language_probability < 0.45 and seg.avg_logprob < -0.75:
            skipped_low_conf += 1
            continue

        # Speech captions require actual source word timestamps from Whisper.
        # Segment-only output cannot establish those boundaries.
        if not seg.words:
            skipped_low_conf += 1
            continue

        word_probs = [float(w.probability) for w in seg.words]
        mean_word_prob = sum(word_probs) / max(1, len(word_probs))
        low_prob_frac = sum(1 for p in word_probs if p < 0.25) / max(1, len(word_probs))
        vocal_ratio = _speech_band_energy_ratio(pcm_16k, seg.start, seg.end)
        word_rate = len(seg.words) / max(0.2, seg.end - seg.start)

        # Reject noisy-SFX false positives where both word probabilities and speech-band evidence are weak
        if (mean_word_prob < 0.35 and seg.no_speech_prob > 0.35) or (
            vocal_ratio is not None and vocal_ratio < 0.30 and mean_word_prob < 0.48
        ):
            skipped_low_conf += 1
            continue

        # Flag borderline noisy/quiet segments for user review without discarding genuine quiet speech
        bad_timing = any(w.end_seconds <= w.start_seconds or w.end_seconds > duration_seconds + .05
                         or w.start_seconds < (seg.words[i-1].end_seconds if i else last_word_end) - .03
                         for i, w in enumerate(seg.words))
        if bad_timing or word_rate > 8.0 or (not forced_language and language_probability < .75) or seg.avg_logprob < -.65 or mean_word_prob < 0.70 or low_prob_frac > 0.35 or seg.no_speech_prob > 0.40 or (
            vocal_ratio is not None and vocal_ratio < 0.42
        ):
            reason = (
                f"Unusually dense word timing ({word_rate:.1f} words/s); verify before approval."
                if bad_timing is False and word_rate > 8.0
                else f"Uncertain speech in noisy/quiet audio (prob={mean_word_prob:.2f}, noSpeech={seg.no_speech_prob:.2f}); verify before approval."
            )
            uncertain_spans.append((seg.start, seg.end, reason))

        for tw in seg.words:
            word_start = round(max(last_word_end, max(0.0, tw.start_seconds)), 3)
            word_end = round(min(duration_seconds, tw.end_seconds), 3)
            if word_end <= word_start:
                continue
            clean = tw.word.strip()
            if not clean:
                continue
            if language == "hi" and hinglish_transliterate:
                clean = (romanize_token(clean, romanize_hindi) if os.environ.get("OSC_REFERENCE_LAYOUT") == "1" else romanize_hindi(clean)).strip()
            if profanity_filter:
                clean = mask_profanity_word(clean)
            if clean:
                confident_words.append(
                    TranscriptWord(
                        start_seconds=word_start,
                        end_seconds=word_end,
                        word=clean,
                        probability=round(tw.probability, 3),
                    )
                )
                last_word_end = word_end

    if skipped_low_conf:
        diags.append(f"Filtered {skipped_low_conf} low-confidence/SFX segment(s) to prevent hallucinated captions.")
    if uncertain_spans:
        diags.append(f"Flagged {len(uncertain_spans)} uncertain segment(s) for human transcript review.")

    if not confident_words:
        return TranscriptResult(
            language=language or "unknown",
            language_probability=round(language_probability, 3),
            display_language="none",
            hinglish_applied=False,
            backend_used=backend_used,
            model_name=model_name,
            duration_seconds=round(duration_seconds, 3),
            transcription_ms=round(transcription_ms, 1),
            words=[],
            cues=[],
            no_speech_reason="No intelligible speech detected in the selected clip range.",
            diagnostics=diags,
        )

    cues = group_words_into_cues(
        confident_words,
        max_words_per_line=max_words_per_line,
        max_chars_per_cue=max_chars_per_cue,
        pause_threshold_s=max_pause_seconds,
        break_on_sentence_end=break_on_sentence_end,
        cue_hold_ms=cue_hold_ms,
        clip_duration_seconds=duration_seconds,
        uncertain_spans=uncertain_spans,
    )
    if language == "hi":
        display_lang = "Hinglish" if hinglish_transliterate else "Hindi"
    elif language == "en":
        display_lang = "English"
    else:
        display_lang = "English" if language.startswith("en") else "none"

    if display_lang == "none":
        # Non-English/non-Hindi language detected -> warn cleanly without mangling captions
        diags.append(f"Detected unsupported spoken language '{language}' ({language_probability:.2f}); manual caption review advised.")

    return TranscriptResult(
        language=language or "unknown",
        language_probability=round(language_probability, 3),
        display_language=display_lang,  # type: ignore[arg-type]
        hinglish_applied=bool(language == "hi" and hinglish_transliterate),
        backend_used=backend_used,
        model_name=model_name,
        duration_seconds=round(duration_seconds, 3),
        transcription_ms=round(transcription_ms, 1),
        words=confident_words,
        cues=cues if display_lang != "none" else [],
        no_speech_reason=None if display_lang != "none" else f"Captions omitted for detected language '{language}'.",
        diagnostics=diags,
    )


def transcribe_clip_interval(
    input_path: str | Path,
    start_seconds: float | None = None,
    end_seconds: float | None = None,
    model_name: str = "base",
    language: str = "auto",
    hinglish: bool = False,
    profanity_filter: bool = False,
    max_words_per_line: int = 4,
    max_chars_per_cue: int = 28,
    max_pause_seconds: float = 0.60,
    break_on_sentence_end: bool = True,
    cue_hold_ms: int = 150,
    device: str = "auto",
    ffmpeg_bin: str = "ffmpeg",
    ffprobe_bin: str = "ffprobe",
) -> TranscriptResult:
    """Transcribe a selected local recording interval locally via Faster-Whisper."""
    t0 = time.perf_counter()
    path = Path(input_path)
    probe = probe_media(path, ffprobe_bin=ffprobe_bin)

    s = max(0.0, float(start_seconds or 0.0))
    if end_seconds is not None and end_seconds > s:
        e = min(probe.duration_seconds, float(end_seconds)) if probe.duration_seconds > 0 else float(end_seconds)
    else:
        e = min(s + 60.0, probe.duration_seconds) if probe.duration_seconds > 0 else s + 30.0
    clip_dur = max(0.1, e - s)

    if not probe.has_audio:
        return TranscriptResult(
            language="unknown",
            language_probability=0.0,
            display_language="none",
            model_name=model_name,
            duration_seconds=round(clip_dur, 3),
            transcription_ms=round((time.perf_counter() - t0) * 1000.0, 1),
            no_speech_reason="Source recording has no audio track.",
        )

    pcm = extract_audio_pcm_16k(path, s, clip_dur, ffmpeg_bin=ffmpeg_bin)
    rms = float(np.sqrt(np.mean(pcm**2))) if pcm.size else 0.0
    if rms < 0.0005:
        return TranscriptResult(
            language="unknown",
            language_probability=0.0,
            display_language="none",
            model_name=model_name,
            duration_seconds=round(clip_dur, 3),
            transcription_ms=round((time.perf_counter() - t0) * 1000.0, 1),
            no_speech_reason="Audio signal in interval is silent.",
        )

    model, backend_used, load_diags = load_whisper_model(model_name=model_name, device_pref=device)
    translate = language == "translate-en"
    forced = None if translate or language in {"", "auto"} else language

    def _run_transcribe(mdl: Any, lang_arg: str | None, audio=None):
        segs_iter, info_obj = mdl.transcribe(
            pcm if audio is None else audio,
            word_timestamps=True,
            vad_filter=True,
            task="translate" if translate else "transcribe",
            condition_on_previous_text=False,
            temperature=0.0,
            beam_size=3,
            language=lang_arg,
        )
        return list(segs_iter), info_obj

    try:
        raw_segs, info = _run_transcribe(model, forced)
    except Exception as exc:
        if "cuda" in backend_used:
            mark_cuda_unusable()
            load_diags.append(f"CUDA transcribe runtime failure ({exc}); retrying on CPU int8.")
            model, backend_used, retry_diags = load_whisper_model(model_name=model_name, device_pref="cpu")
            load_diags.extend(retry_diags)
            raw_segs, info = _run_transcribe(model, forced)
        else:
            raise

    # Reconsider ambiguous short windows once. A forced language has no LID score.
    retry = False
    primary_prob = float(info.language_probability)
    if not translate and not forced and clip_dur <= 45 and (
        not raw_segs or primary_prob < .75 or info.language not in {"hi", "en"}
        or any(s.avg_logprob < -.65 or s.no_speech_prob > .4 for s in raw_segs)
    ):
        retry = True
        # Misdetected non-Hindi speech should be compared against English before trying Hindi.
        alternate = "en" if info.language != "en" else "hi"

        def quality(items: list[Any]) -> float:
            words = [w for s in items for w in (s.words or [])]
            if not words or any(s.compression_ratio > 2.35 for s in items):
                return -10
            tokens = [w.word.strip().casefold() for w in words]
            if len(tokens) >= 8 and len(set(tokens)) / len(tokens) < .30:
                return -10
            spoken = sum(max(0.2, float(s.end) - float(s.start)) for s in items)
            if spoken > 0 and len(words) / spoken > 9.0:
                return -10
            return float(np.mean([w.probability for w in words])) + float(
                np.mean([s.avg_logprob - .4*s.no_speech_prob for s in items])
            )

        alt, alt_info = _run_transcribe(model, alternate)
        if quality(alt) > max(-.35, quality(raw_segs) + .12):
            raw_segs, info = alt, alt_info
            primary_prob = 0.0
        elif quality(raw_segs) < -.35 or info.language not in {"hi", "en"}:
            raw_segs = []
        load_diags.append("NEEDS_REVIEW: ambiguous speech, compared a second language locally.")
    def _parse_segments(raw_segs):
        parsed_segments: list[RawSegmentInfo] = []
        for seg in raw_segs:
            seg_words = [
                TranscriptWord(
                    start_seconds=float(w.start),
                    end_seconds=float(w.end),
                    word=w.word.strip(),
                    probability=float(getattr(w, "probability", 0.0) or 0.0),
                )
                for w in (seg.words or [])
                if w.word and w.word.strip()
            ]
            parsed_segments.append(
                RawSegmentInfo(
                    start=float(seg.start),
                    end=float(seg.end),
                    text=str(seg.text or ""),
                    no_speech_prob=float(getattr(seg, "no_speech_prob", 0.0) or 0.0),
                    avg_logprob=float(getattr(seg, "avg_logprob", -0.4) or -0.4),
                    compression_ratio=float(getattr(seg, "compression_ratio", 1.0) or 1.0),
                    words=seg_words,
                )
            )
        return parsed_segments

    parsed_segments = _parse_segments(raw_segs)

    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    result = build_transcript_from_segments(
        segments=parsed_segments,
        language="en" if translate else str(getattr(info, "language", None) or forced or "unknown"),
        language_probability=primary_prob,
        duration_seconds=clip_dur,
        backend_used=backend_used,
        model_name=model_name,
        transcription_ms=elapsed_ms,
        forced_language=forced,
        hinglish_transliterate=hinglish,
        profanity_filter=profanity_filter,
        max_words_per_line=max_words_per_line,
        max_chars_per_cue=max_chars_per_cue,
        max_pause_seconds=max_pause_seconds,
        break_on_sentence_end=break_on_sentence_end,
        cue_hold_ms=cue_hold_ms,
        extra_diagnostics=load_diags,
        pcm_16k=pcm,
    )
    if translate:
        result.diagnostics.append("Explicit English translation. Word times are estimates.")
    if retry or translate:
        for cue in result.cues:
            cue.needs_review = True
            cue.review_reason = "Verify translation and timing." if translate else "Confirm language, words and timing against source."
    if os.environ.get("OSC_EDITING_DNA_V2") == "1" and not translate:
        recovered=0
        reference_mode = os.environ.get("OSC_REFERENCE_LAYOUT") == "1"
        windows = review_gaps(result.cues,clip_dur) if reference_mode else uncovered_windows(result.cues,clip_dur)
        for gs, ge in windows:
            sub=pcm[int(gs*16000):int(ge*16000)]
            if not sub.size or float(np.sqrt(np.mean(sub**2)))<.001: continue
            try:
                # Same local model and VAD; re-detect language on the missing window.
                alt_segs, alt_info=_run_transcribe(model, forced, sub)
                alt_lang=str(getattr(alt_info,"language",None) or forced or "unknown")
                sub_result=build_transcript_from_segments(
                    _parse_segments(alt_segs),alt_lang,float(alt_info.language_probability),
                    ge-gs,backend_used=backend_used,model_name=model_name,forced_language=forced,
                    hinglish_transliterate=hinglish,profanity_filter=profanity_filter,
                    max_words_per_line=max_words_per_line,max_chars_per_cue=max_chars_per_cue,
                    max_pause_seconds=max_pause_seconds,break_on_sentence_end=break_on_sentence_end,
                    cue_hold_ms=cue_hold_ms,pcm_16k=sub)
                if reference_mode and not any(not c.needs_review and (c.confidence or 0)>=.72 for c in sub_result.cues):
                    focused=speech_focus(sub)
                    alt_segs,alt_info=_run_transcribe(model,forced,focused)
                    sub_result=build_transcript_from_segments(
                        _parse_segments(alt_segs),str(getattr(alt_info,"language",None) or forced or "unknown"),
                        float(alt_info.language_probability),ge-gs,backend_used=backend_used,model_name=model_name,
                        forced_language=forced,hinglish_transliterate=hinglish,profanity_filter=profanity_filter,
                        max_words_per_line=max_words_per_line,max_chars_per_cue=max_chars_per_cue,
                        max_pause_seconds=max_pause_seconds,break_on_sentence_end=break_on_sentence_end,
                        cue_hold_ms=cue_hold_ms,pcm_16k=sub)
                if reference_mode:
                    recovered+=merge_review_recovery(result,sub_result,gs,ge)
                else:
                    recovered+=append_recovered(result,sub_result,gs,ge)
            except Exception as exc:
                result.diagnostics.append(f"NEEDS_REVIEW: local gap retry failed ({type(exc).__name__}).")
        result.diagnostics.append(f"R1 bounded speech gap retry: {recovered} additional trusted cues; listen and verify remaining gaps.")
        result.transcription_ms=round((time.perf_counter()-t0)*1000,1)
    if not result.cues and (retry or parsed_segments):
        result.no_speech_reason = "NEEDS_REVIEW: no reliable transcript. Check source audio and correct manually."
    return result
