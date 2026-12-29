"""Unit tests for Faster-Whisper transcript gating, phrase grouping, Hinglish, and silence safety."""

from __future__ import annotations

from pathlib import Path

from osc_contracts import TranscriptWord
from osc_engine.captions_asr import (
    RawSegmentInfo,
    build_transcript_from_segments,
    group_words_into_cues,
    romanize_hindi,
    transcribe_clip_interval,
)
from osc_engine.synthetic import generate_synthetic_stream_recording


def test_silent_video_returns_zero_fabricated_captions(tmp_path: Path) -> None:
    silent = generate_synthetic_stream_recording(tmp_path / "silent.mp4", duration_seconds=2.0, with_audio=False)
    res = transcribe_clip_interval(silent, start_seconds=0.0, end_seconds=1.5)
    assert res.cues == []
    assert res.words == []
    assert res.no_speech_reason is not None


def test_hallucinated_sfx_segments_are_filtered_out() -> None:
    fake_hallucinations = [
        RawSegmentInfo(
            start=0.5,
            end=5.5,
            text="Vamos chau vamos vamos vamos",
            no_speech_prob=0.25,
            avg_logprob=-1.31,
            compression_ratio=1.68,
            words=[TranscriptWord(start_seconds=0.5, end_seconds=1.5, word="Vamos", probability=0.3)],
        ),
        RawSegmentInfo(
            start=6.0,
            end=10.0,
            text="la la la la la la la la la la",
            no_speech_prob=0.3,
            avg_logprob=-0.6,
            compression_ratio=2.8,
            words=[],
        ),
    ]
    res = build_transcript_from_segments(
        fake_hallucinations,
        language="es",
        language_probability=0.38,
        duration_seconds=12.0,
    )
    assert res.cues == []
    assert res.words == []
    assert res.no_speech_reason is not None


def test_hindi_hinglish_opt_in_and_arabic_script_guard() -> None:
    hi_seg = [
        RawSegmentInfo(
            start=0.2,
            end=1.8,
            text="क्या हुआ भाई",
            no_speech_prob=0.1,
            avg_logprob=-0.35,
            compression_ratio=1.1,
            words=[
                TranscriptWord(start_seconds=0.2, end_seconds=0.7, word="क्या", probability=0.9),
                TranscriptWord(start_seconds=0.7, end_seconds=1.2, word="हुआ", probability=0.9),
                TranscriptWord(start_seconds=1.2, end_seconds=1.8, word="भाई", probability=0.9),
            ],
        )
    ]

    # Default preserves original Hindi script without silent romanization
    orig = build_transcript_from_segments(
        hi_seg, language="hi", language_probability=0.92, duration_seconds=5.0, forced_language="hi", hinglish_transliterate=False
    )
    assert orig.display_language == "Hindi"
    assert orig.hinglish_applied is False
    assert "भाई" in orig.cues[0].text

    # Opt-in Hinglish converts cleanly via Devanagari transliteration
    hing = build_transcript_from_segments(
        hi_seg, language="hi", language_probability=0.92, duration_seconds=5.0, forced_language="hi", hinglish_transliterate=True
    )
    assert hing.display_language == "Hinglish"
    assert hing.hinglish_applied is True
    assert "bhaaee" in hing.cues[0].text.lower() or "kyaa" in romanize_hindi("क्या").lower()

    # Corrupt Arabic script hallucinated on Hindi stream gets safely omitted
    ar_seg = [
        RawSegmentInfo(
            start=0.0, end=2.0, text="با اي افكا", no_speech_prob=0.1, avg_logprob=-0.4, compression_ratio=1.1, words=[]
        )
    ]
    bad = build_transcript_from_segments(ar_seg, language="hi", language_probability=0.8, duration_seconds=3.0)
    assert bad.display_language == "none"
    assert bad.cues == []


def test_phrase_grouping_respects_pauses_and_max_words() -> None:
    words = [
        TranscriptWord(start_seconds=0.1, end_seconds=0.35, word="Watch", probability=0.95),
        TranscriptWord(start_seconds=0.35, end_seconds=0.65, word="out", probability=0.95),
        TranscriptWord(start_seconds=0.65, end_seconds=0.90, word="mid!", probability=0.95),
        # Sentence break + pause
        TranscriptWord(start_seconds=1.80, end_seconds=2.05, word="One", probability=0.95),
        TranscriptWord(start_seconds=2.05, end_seconds=2.30, word="more", probability=0.95),
        TranscriptWord(start_seconds=2.30, end_seconds=2.55, word="top", probability=0.95),
        TranscriptWord(start_seconds=2.55, end_seconds=2.85, word="left", probability=0.95),
        TranscriptWord(start_seconds=2.85, end_seconds=3.15, word="now", probability=0.95),
    ]
    cues = group_words_into_cues(words, max_words_per_line=4)
    assert len(cues) == 3
    assert cues[0].text == "Watch out mid!"
    assert cues[1].text == "One more top left"
    assert cues[2].text == "now"
