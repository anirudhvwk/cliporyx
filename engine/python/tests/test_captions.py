"""Unit tests for ASS caption generation and Windows FFmpeg filter path escaping."""

from __future__ import annotations

from pathlib import Path

from osc_contracts import CaptionCue, CaptionOverlaySpec, CaptionWord
from osc_engine.captions import (
    CAPTION_PRESET_CATALOG,
    apply_caption_preset,
    build_ass_subtitles,
    escape_ass_text,
    escape_ffmpeg_filter_path,
    format_ass_timestamp,
    get_caption_renderer_capabilities,
    hex_to_ass_color,
    needs_advanced_caption_renderer,
    validate_ass_document,
)
from osc_engine.captions_asr import TranscriptWord, group_words_into_cues


def test_hex_to_ass_color_converts_bgr_and_alpha() -> None:
    assert hex_to_ass_color("#FF0000") == "&H000000FF"
    assert hex_to_ass_color("#00FF00") == "&H0000FF00"
    assert hex_to_ass_color("#0000FF") == "&H00FF0000"
    assert hex_to_ass_color("#FFFFFF80") == "&H7FFFFFFF"
    assert hex_to_ass_color("#FFFFFF00") == "&HFFFFFFFF"
    assert hex_to_ass_color("#FFFFFF", extra_opacity=0.0) == "&HFFFFFFFF"


def test_format_ass_timestamp() -> None:
    assert format_ass_timestamp(0.0) == "0:00:00.00"
    assert format_ass_timestamp(65.25) == "0:01:05.25"
    assert format_ass_timestamp(3661.5) == "1:01:01.50"


def test_escape_ffmpeg_filter_path_handles_windows_drive_colon() -> None:
    escaped = escape_ffmpeg_filter_path(Path("C:/tmp/my[clip]/captions.ass"))
    assert r"\:" in escaped
    assert r"\[" in escaped
    assert r"\]" in escaped
    assert "\\" not in escaped.replace(r"\:", "").replace(r"\[", "").replace(r"\]", "")


def test_build_ass_subtitles_shifts_source_timebase_and_highlights_words() -> None:
    style = CaptionOverlaySpec(
        enabled=True,
        uppercase=True,
        max_words_per_line=3,
        animation_style="highlight",
    )
    cues = [
        CaptionCue(
            start_seconds=10.0,
            end_seconds=12.0,
            text="massive clutch win",
            words=[
                CaptionWord(start_seconds=10.0, end_seconds=10.6, word="massive"),
                CaptionWord(start_seconds=10.6, end_seconds=11.3, word="clutch"),
                CaptionWord(start_seconds=11.3, end_seconds=12.0, word="win"),
            ],
        )
    ]
    ass_text = build_ass_subtitles(
        cues=cues,
        style=style,
        canvas_width=1080,
        canvas_height=1920,
        clip_start_seconds=10.0,
        clip_duration_seconds=3.0,
        cue_time_base="source",
    )
    assert "PlayResX: 1080" in ass_text
    assert "PlayResY: 1920" in ass_text
    assert "MASSIVE" in ass_text
    assert "CLUTCH" in ass_text
    assert "0:00:00.00,0:00:00.60" in ass_text
    assert r"\c&H" in ass_text


def test_caption_styles_clean_keyword_active_profanity_and_escaping() -> None:
    cue = CaptionCue(
        start_seconds=0.5,
        end_seconds=2.5,
        text="Oh {shit} what a clutch play",
        words=[
            CaptionWord(start_seconds=0.5, end_seconds=0.9, word="Oh"),
            CaptionWord(start_seconds=0.85, end_seconds=1.3, word="shit"),
            CaptionWord(start_seconds=1.3, end_seconds=1.7, word="what"),
            CaptionWord(start_seconds=1.7, end_seconds=2.0, word="a"),
            CaptionWord(start_seconds=2.0, end_seconds=2.3, word="clutch"),
            CaptionWord(start_seconds=2.3, end_seconds=2.5, word="play"),
        ],
    )

    # 1. Clean style: sanitized braces, no color switching, single dialogue event
    clean_ass = build_ass_subtitles(
        [cue],
        CaptionOverlaySpec(animation_style="clean", profanity_filter=True, max_words_per_line=4),
        1080,
        1920,
        0.0,
        4.0,
    )
    clean_events = [l for l in clean_ass.splitlines() if l.startswith("Dialogue:")]
    assert len(clean_events) == 1
    assert "{" not in clean_events[0]
    assert r"\fscx" not in clean_events[0]
    assert "(*****" in clean_events[0].lower()

    # 2. Keyword Emphasis: highlights 'clutch' cleanly without word-by-word jumping
    kw_ass = build_ass_subtitles(
        [cue],
        CaptionOverlaySpec(animation_style="keyword-emphasis", profanity_filter=True, max_words_per_line=4),
        1080,
        1920,
        0.0,
        4.0,
    )
    kw_events = [l for l in kw_ass.splitlines() if l.startswith("Dialogue:")]
    assert len(kw_events) == 1
    assert r"\c&H0015CCFA" in kw_events[0]  # default #FACC15 highlight BGR

    # 3. Active Word: overlaps resolved into strictly monotonic non-overlapping timestamps
    act_ass = build_ass_subtitles(
        [cue],
        CaptionOverlaySpec(animation_style="active-word", profanity_filter=True, max_words_per_line=4),
        1080,
        1920,
        0.0,
        4.0,
    )
    act_events = [l for l in act_ass.splitlines() if l.startswith("Dialogue:")]
    assert len(act_events) == 6
    prev_end = ""
    for line in act_events:
        parts = line.split(",")
        start_s, end_s = parts[1], parts[2]
        assert start_s >= prev_end
        assert end_s > start_s
        prev_end = end_s


def test_captions_20_all_presets_karaoke_adversarial_injection_and_validator() -> None:
    # Check all 6 core caption presets + karaoke emit structurally valid ASS documents
    words = [
        CaptionWord(start_seconds=0.1, end_seconds=0.45, word="Hold"),
        CaptionWord(start_seconds=0.45, end_seconds=0.95, word="{chat}"),
        CaptionWord(start_seconds=0.95, end_seconds=1.55, word=r"back\slash"),
        CaptionWord(start_seconds=1.55, end_seconds=2.20, word="superlongunbreakabletoken"),
    ]
    cue = CaptionCue(
        start_seconds=0.1,
        end_seconds=2.2,
        text="Hold {chat} back\\slash superlongunbreakabletoken",
        words=words,
    )

    for key in ("clean", "keyword-emphasis", "active-word", "bold-editorial", "soft-background", "minimal-subtitle", "karaoke"):
        spec = apply_caption_preset(key)
        ass_doc = build_ass_subtitles([cue], spec, 1080, 1920, 0.0, 3.0)
        assert validate_ass_document(ass_doc, clip_duration_seconds=3.0) == []
        events = [l for l in ass_doc.splitlines() if l.startswith("Dialogue:")]
        assert len(events) >= 1
        # Adversarial override tokens never leak raw into dialogue text
        for ev in events:
            assert "{chat}" not in ev.lower()
            assert "back\\slash" not in ev.lower()

        if key == "soft-background":
            assert ",3," in ass_doc  # BorderStyle=3 opaque box
        if key == "bold-editorial":
            assert r"\fscx106" in ass_doc and r"\fscx100" in ass_doc
        if key == "karaoke":
            assert r"\k" in ass_doc

    assert len(CAPTION_PRESET_CATALOG) >= 7
    assert escape_ass_text("hello\n{\\fs99}world") == "hello (/fs99)world"

    # Malformed style / overlapping events / karaoke mismatch caught by validate_ass_document
    bad_style_ass = "[Script Info]\n[V4+ Styles]\nStyle: Bad,Arial,40\n[Events]\nDialogue: 0,0:00:00.00,0:00:01.00,Bad,,0,0,0,,hi\n"
    assert validate_ass_document(bad_style_ass)

    overlap_ass = (
        "[V4+ Styles]\n"
        "Style: Default,Arial,40,&H00FFFFFF,&H0000FFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,4,2,2,80,80,200,1\n"
        "[Events]\n"
        "Dialogue: 0,0:00:00.00,0:00:02.00,Default,,0,0,0,,first\n"
        "Dialogue: 0,0:00:01.00,0:00:02.50,Default,,0,0,0,,second\n"
    )
    assert any("Overlapping" in p for p in validate_ass_document(overlap_ass))

    # Missing/bad font falls back to Arial cleanly
    spec_bad_font = apply_caption_preset("clean")
    spec_bad_font.font_name = "Bad;Font{99}"
    ass_safe_font = build_ass_subtitles([cue], spec_bad_font, 1080, 1920, 0.0, 3.0)
    assert "Style: Default,Arial," in ass_safe_font

    # Pause & sentence grouping rules respected cleanly
    tx_words = [
        TranscriptWord(start_seconds=0.0, end_seconds=0.4, word="First", probability=0.95),
        TranscriptWord(start_seconds=0.4, end_seconds=0.8, word="sentence.", probability=0.95),
        TranscriptWord(start_seconds=0.9, end_seconds=1.3, word="Next", probability=0.95),
        TranscriptWord(start_seconds=2.5, end_seconds=2.9, word="pause", probability=0.95),
    ]
    grouped = group_words_into_cues(
        tx_words,
        max_words_per_line=6,
        max_chars_per_cue=40,
        pause_threshold_s=0.6,
        break_on_sentence_end=True,
        cue_hold_ms=150,
    )
    assert [c.text for c in grouped] == ["First sentence.", "Next", "pause"]

    # Wordless manual cue in karaoke mode still emits valid proportional \k tags
    spec_karaoke = apply_caption_preset("karaoke")
    manual_cue = CaptionCue(start_seconds=0.5, end_seconds=2.5, text="Manual karaoke line")
    ass_karaoke = build_ass_subtitles([manual_cue], spec_karaoke, 1080, 1920, 0.0, 4.0)
    assert validate_ass_document(ass_karaoke, clip_duration_seconds=4.0, highlight_mode="karaoke") == []

    # Checkpoint B/C: 12 Pro caption presets + 7 existing + honest 3D capability gating + complex script fallback
    pro_keys = [
        "clean-pro", "purple-active-word", "single-word-bold", "streamer-reaction",
        "cinematic-gold", "cinematic-purple", "white-bloom", "neon-cyan",
        "minimal-cinema", "editorial-gradient", "underline-emphasis", "speech-bubble",
    ]
    for k in pro_keys:
        assert k in CAPTION_PRESET_CATALOG
        s = apply_caption_preset(k)
        assert s.preset_id == k

    caps = get_caption_renderer_capabilities()
    assert caps["true3dRotationXY"] is False
    assert caps["meshExtrusion"] is False
    assert caps["presetCount"] >= 19

    # Gradient/bloom routes to advanced-rgba, but Devanagari routes safely back to HarfBuzz/libass
    grad_spec = apply_caption_preset("editorial-gradient")
    latin_cue = CaptionCue(start_seconds=0.2, end_seconds=1.8, text="Insane play")
    hindi_cue = CaptionCue(start_seconds=0.2, end_seconds=1.8, text="नमस्ते भाई")
    assert needs_advanced_caption_renderer(grad_spec, [latin_cue]) is True
    assert needs_advanced_caption_renderer(grad_spec, [hindi_cue]) is False
    assert needs_advanced_caption_renderer(apply_caption_preset("clean"), [latin_cue]) is False

