"""CLI entrypoint for osc-engine (capabilities, probe, render, detect-facecam)."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from osc_contracts import (
    CaptionCue,
    ClipJobSpec,
    CreatorPreset,
    EditPlan,
    FacecamDetectionResult,
    JobProgressEvent,
)

from .ai_director import direct_clip_edit, qualify_ai_provider
from .captions import CAPTION_PRESET_CATALOG, apply_caption_preset
from .captions_advanced import render_caption_strip_png
from .captions_asr import extract_audio_pcm_16k, transcribe_clip_interval
from .facecam_detector import detect_facecam
from .highlights import suggest_highlights
from .probe import detect_encoder_capabilities, probe_media
from .renderer import render_clip, render_single_preview_frame
from .visual_qc import evaluate_visual_qc


def _emit_ndjson(event: JobProgressEvent) -> None:
    print(json.dumps(event.model_dump(mode="json", by_alias=True)), flush=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="osc-engine",
        description="Cliporyx shared media probing, analysis, and vertical rendering CLI.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    subparsers.add_parser("capabilities", help="Detect available FFmpeg video encoders.")

    probe_p = subparsers.add_parser("probe", help="Inspect a media file via ffprobe.")
    probe_p.add_argument("input_path", help="Path to local video/audio file.")

    render_p = subparsers.add_parser("render", help="Render a ClipJobSpec JSON file.")
    render_p.add_argument("job_spec_path", help="Path to ClipJobSpec JSON file.")
    render_p.add_argument("--layout-out", default=None, help="Optional JSON output path for resolved layout plan.")

    fc_p = subparsers.add_parser("detect-facecam", help="Detect persistent streamer facecam overlay.")
    fc_p.add_argument("input_path", help="Path to local video file.")
    fc_p.add_argument("--start", type=float, default=None, help="Optional interval start seconds.")
    fc_p.add_argument("--end", type=float, default=None, help="Optional interval end seconds.")
    fc_p.add_argument("--samples", type=int, default=11, help="Number of frames to sample.")
    fc_p.add_argument(
        "--allow-download",
        action="store_true",
        help="Allow downloading verified MIT YuNet weights into user cache if missing.",
    )
    fc_p.add_argument(
        "--manual-source-box",
        default=None,
        help="Optional JSON NormalizedRect preserving manual facecam priority.",
    )

    tx_p = subparsers.add_parser("transcribe", help="Transcribe speech in a clip interval.")
    tx_p.add_argument("input_path", help="Path to local video/audio file.")
    tx_p.add_argument("--start", type=float, default=None, help="Clip interval start seconds.")
    tx_p.add_argument("--end", type=float, default=None, help="Clip interval end seconds.")
    tx_p.add_argument("--model", default="base", choices=("tiny", "base", "small", "medium"), help="Whisper model size.")
    tx_p.add_argument("--language", default="auto", help="auto, en, hi, or explicit translate-en.")
    tx_p.add_argument("--hinglish", action="store_true", help="Convert Hindi Devanagari to Hinglish Latin.")
    tx_p.add_argument("--profanity-filter", action="store_true", help="Mask explicit words in caption text.")
    tx_p.add_argument("--max-words", type=int, default=4, help="Max words per caption phrase.")
    tx_p.add_argument("--max-chars", type=int, default=28, help="Max characters per caption phrase.")
    tx_p.add_argument("--max-pause", type=float, default=0.6, help="Silence gap (s) forcing phrase break.")
    tx_p.add_argument("--no-sentence-break", action="store_true", help="Disable sentence punctuation phrase breaks.")
    tx_p.add_argument("--cue-hold-ms", type=int, default=150, help="Trailing cue hold in milliseconds.")

    hl_p = subparsers.add_parser("suggest-highlights", help="Rank local highlight clip suggestions.")
    hl_p.add_argument("input_path", help="Path to local video file.")
    hl_p.add_argument("--target-duration", type=float, default=28.0, help="Desired clip duration in seconds.")
    hl_p.add_argument("--min-duration", type=float, default=15.0, help="Minimum candidate duration.")
    hl_p.add_argument("--max-duration", type=float, default=45.0, help="Maximum candidate duration.")
    hl_p.add_argument("--candidates", type=int, default=5, help="Maximum number of suggestions.")
    hl_p.add_argument("--density", default="normal", choices=("low", "normal", "high"), help="Clip suggestion density.")
    hl_p.add_argument("--dedupe-iou", type=float, default=0.4, help="Maximum allowed temporal IoU overlap.")
    hl_p.add_argument("--speech", action="store_true", help="Refine top candidates with local speech signals.")

    de_p = subparsers.add_parser("direct-edit", help="Generate structured EditPlan via local deterministic or opt-in AI Director.")
    de_p.add_argument("input_path", help="Path to local video file.")
    de_p.add_argument("--start", type=float, default=0.0, help="Clip interval start seconds.")
    de_p.add_argument("--end", type=float, default=None, help="Clip interval end seconds.")
    de_p.add_argument("--preset-json", default=None, help="Optional CreatorPreset JSON file.")
    de_p.add_argument("--cues-json", default=None, help="Optional CaptionCue[] JSON file.")
    de_p.add_argument("--facecam-json", default=None, help="Optional FacecamDetectionResult JSON file.")
    de_p.add_argument("--intensity", default="balanced", choices=("restrained", "balanced", "energetic"))
    de_p.add_argument("--provider", default="local-deterministic", choices=("local-deterministic", "gemini-api", "openai-compatible"))
    de_p.add_argument("--model", default=None)
    de_p.add_argument("--allow-external-transfer", action="store_true")
    de_p.add_argument("--remove-dead-space", action="store_true")
    de_p.add_argument("--color-enhance", action="store_true")
    de_p.add_argument("--no-loudnorm", action="store_true")
    de_p.add_argument("--music-path", default=None)

    qc_p = subparsers.add_parser("visual-qc", help="Run automatic visual quality checks and bounded auto-fixes.")
    qc_p.add_argument("input_path", help="Path to source media file.")
    qc_p.add_argument("--preset-json", required=True, help="Path to CreatorPreset JSON file.")
    qc_p.add_argument("--cues-json", default=None, help="Optional CaptionCue[] JSON file.")
    qc_p.add_argument("--edit-plan-json", default=None, help="Optional EditPlan JSON file.")
    qc_p.add_argument("--rendered-mp4", default=None, help="Optional rendered MP4 path for A/V & decode verification.")
    qc_p.add_argument(
        "--profile",
        default="generic-9x16",
        choices=("generic-9x16", "generic-1x1", "youtube-shorts", "tiktok", "instagram-reels", "facebook-reels", "universal-9x16"),
    )
    qc_p.add_argument("--auto-fix", action="store_true")
    qc_p.add_argument("--stress-test", action="store_true")

    rf_p = subparsers.add_parser("render-frame", help="Render one exact PNG preview frame using the production filtergraph.")
    rf_p.add_argument("job_spec_path", help="Path to ClipJobSpec JSON file.")
    rf_p.add_argument("--time", type=float, default=0.0, help="Clip-relative timestamp in seconds.")
    rf_p.add_argument("--out", required=True, help="Output PNG path.")

    ta_p = subparsers.add_parser("timeline-assets", help="Generate cached timeline thumbnails and audio waveform peaks.")
    ta_p.add_argument("input_path", help="Path to source media file.")
    ta_p.add_argument("--start", type=float, default=0.0, help="Interval start seconds.")
    ta_p.add_argument("--end", type=float, default=None, help="Interval end seconds.")
    ta_p.add_argument("--out-dir", required=True, help="Output directory for thumbnails & waveform.json.")
    ta_p.add_argument("--thumbs", type=int, default=10, help="Number of timeline filmstrip thumbnails.")
    ta_p.add_argument("--bins", type=int, default=180, help="Number of waveform peak bins.")

    qp_p = subparsers.add_parser("qualify-provider", help="Safely test AI Director provider readiness with synthetic metadata.")
    qp_p.add_argument("--provider", default="local-deterministic", choices=("local-deterministic", "gemini-api", "openai-compatible"))
    qp_p.add_argument("--allow-external-transfer", action="store_true")
    qp_p.add_argument("--model", default=None)
    qp_p.add_argument("--base-url", default=None)

    cp_p = subparsers.add_parser("caption-previews", help="Render actual PNG preview strips for all caption presets.")
    cp_p.add_argument("--out-dir", required=True, help="Output directory for caption preset PNG previews.")

    args = parser.parse_args(argv)

    if args.command == "capabilities":
        caps = detect_encoder_capabilities()
        print(
            json.dumps(
                {
                    "hasLibx264": caps.has_libx264,
                    "hasH264Nvenc": caps.has_h264_nvenc,
                    "preferredEncoder": caps.preferred_encoder,
                },
                indent=2,
            )
        )
        return 0

    if args.command == "probe":
        result = probe_media(args.input_path)
        print(json.dumps(result.model_dump(mode="json", by_alias=True), indent=2))
        return 0

    if args.command == "render":
        raw = Path(args.job_spec_path).read_text(encoding="utf-8")
        spec = ClipJobSpec.model_validate_json(raw)
        if args.layout_out:
            from .composer import build_render_plan
            probe = probe_media(spec.input_path)
            plan = build_render_plan(spec, probe, Path(args.output_path if hasattr(args, "output_path") else args.job_spec_path).parent)
            Path(args.layout_out).write_text(json.dumps(plan.layout_plan, indent=2), encoding="utf-8")
        render_clip(spec, on_progress=_emit_ndjson)
        return 0

    if args.command == "detect-facecam":
        manual_box = json.loads(args.manual_source_box) if args.manual_source_box else None
        res = detect_facecam(
            input_path=args.input_path,
            start_seconds=args.start,
            end_seconds=args.end,
            sample_count=args.samples,
            allow_model_download=bool(args.allow_download),
            manual_source_box=manual_box,
        )
        print(json.dumps(res.model_dump(mode="json", by_alias=True), indent=2))
        return 0

    if args.command == "transcribe":
        res = transcribe_clip_interval(
            input_path=args.input_path,
            start_seconds=args.start,
            end_seconds=args.end,
            model_name=args.model,
            language=args.language,
            hinglish=bool(args.hinglish),
            profanity_filter=bool(args.profanity_filter),
            max_words_per_line=args.max_words,
            max_chars_per_cue=args.max_chars,
            max_pause_seconds=args.max_pause,
            break_on_sentence_end=not bool(args.no_sentence_break),
            cue_hold_ms=args.cue_hold_ms,
        )
        print(json.dumps(res.model_dump(mode="json", by_alias=True), indent=2))
        return 0

    if args.command == "suggest-highlights":
        res = suggest_highlights(
            input_path=args.input_path,
            target_duration_seconds=args.target_duration,
            min_duration_seconds=args.min_duration,
            max_duration_seconds=args.max_duration,
            candidate_count=args.candidates,
            include_speech=bool(args.speech),
            strict_quality=True,
            density=args.density,
            dedupe_iou=args.dedupe_iou,
        )
        print(json.dumps(res.model_dump(mode="json", by_alias=True), indent=2))
        return 0

    if args.command == "direct-edit":
        preset = (
            CreatorPreset.model_validate_json(Path(args.preset_json).read_text(encoding="utf-8"))
            if args.preset_json
            else None
        )
        cues = (
            [CaptionCue.model_validate(x) for x in json.loads(Path(args.cues_json).read_text(encoding="utf-8"))]
            if args.cues_json
            else None
        )
        fc = (
            FacecamDetectionResult.model_validate_json(Path(args.facecam_json).read_text(encoding="utf-8"))
            if args.facecam_json
            else None
        )
        plan = direct_clip_edit(
            input_path=args.input_path,
            start_seconds=args.start,
            end_seconds=args.end,
            preset=preset,
            intensity=args.intensity,
            provider=args.provider,
            model=args.model,
            allow_external_transfer=bool(args.allow_external_transfer),
            cues=cues,
            facecam_result=fc,
            remove_dead_space=bool(args.remove_dead_space),
            normalize_loudness=not bool(args.no_loudnorm),
            music_track_path=args.music_path,
            color_enhance=bool(args.color_enhance),
        )
        print(json.dumps(plan.model_dump(mode="json", by_alias=True), indent=2))
        return 0

    if args.command == "visual-qc":
        probe = probe_media(args.input_path)
        preset = CreatorPreset.model_validate_json(Path(args.preset_json).read_text(encoding="utf-8"))
        cues = (
            [CaptionCue.model_validate(x) for x in json.loads(Path(args.cues_json).read_text(encoding="utf-8"))]
            if args.cues_json
            else None
        )
        ep = (
            EditPlan.model_validate_json(Path(args.edit_plan_json).read_text(encoding="utf-8"))
            if args.edit_plan_json
            else None
        )
        report, updated_preset = evaluate_visual_qc(
            preset=preset,
            source_probe=probe,
            cues=cues,
            edit_plan=ep,
            rendered_mp4_path=args.rendered_mp4,
            profile=args.profile,
            auto_fix=bool(args.auto_fix),
            run_stress_test=bool(args.stress_test),
        )
        print(
            json.dumps(
                {
                    "report": report.model_dump(mode="json", by_alias=True),
                    "preset": updated_preset.model_dump(mode="json", by_alias=True),
                },
                indent=2,
            )
        )
        return 0

    if args.command == "render-frame":
        spec = ClipJobSpec.model_validate_json(Path(args.job_spec_path).read_text(encoding="utf-8"))
        out = render_single_preview_frame(spec, args.time, args.out)
        print(json.dumps({"outputPath": str(out), "timeSeconds": args.time}))
        return 0

    if args.command == "timeline-assets":
        import numpy as np
        import subprocess
        out_dir = Path(args.out_dir).resolve()
        out_dir.mkdir(parents=True, exist_ok=True)
        probe = probe_media(args.input_path)
        s = max(0.0, float(args.start))
        e = min(probe.duration_seconds, float(args.end)) if args.end is not None else probe.duration_seconds
        dur = max(0.2, e - s)
        n_thumbs = max(2, min(24, int(args.thumbs)))
        thumb_files: list[str] = []
        for idx in range(n_thumbs):
            t_pos = s + dur * (idx + 0.5) / n_thumbs
            tf = out_dir / f"thumb_{idx:02d}.jpg"
            subprocess.run(
                [
                    "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                    "-ss", f"{t_pos:.3f}", "-i", str(Path(args.input_path).resolve()),
                    "-frames:v", "1", "-vf", "scale=160:-2", "-q:v", "6", str(tf),
                ],
                check=False,
                shell=False,
                timeout=15,
            )
            if tf.is_file():
                thumb_files.append(tf.name)
        n_bins = max(20, min(400, int(args.bins)))
        waveform: list[float] = []
        if probe.has_audio:
            try:
                pcm = extract_audio_pcm_16k(args.input_path, s, dur)
                if pcm.size > 0:
                    step = max(1, pcm.size // n_bins)
                    for i in range(0, min(pcm.size, step * n_bins), step):
                        seg = pcm[i : i + step]
                        waveform.append(round(float(np.max(np.abs(seg))), 4))
            except Exception:
                waveform = []
        manifest = {"startSeconds": s, "endSeconds": e, "thumbnails": thumb_files, "waveform": waveform}
        (out_dir / "timeline.json").write_text(json.dumps(manifest), encoding="utf-8")
        print(json.dumps(manifest))
        return 0

    if args.command == "qualify-provider":
        res = qualify_ai_provider(
            provider=args.provider,
            allow_external_transfer=bool(args.allow_external_transfer),
            model=args.model,
            base_url=args.base_url,
        )
        print(json.dumps(res, indent=2))
        return 0

    if args.command == "caption-previews":
        out_dir = Path(args.out_dir).resolve()
        out_dir.mkdir(parents=True, exist_ok=True)
        generated: list[dict[str, str]] = []
        for pid, pdata in CAPTION_PRESET_CATALOG.items():
            spec = apply_caption_preset(pid)
            png_path = out_dir / f"{pid}.png"
            sample_tokens = ["INSANE"] if spec.max_words_per_line == 1 else ["Massive", "clutch", "win!"]
            emph = ({1} if len(sample_tokens) > 1 else {0}) if spec.highlight_mode != "none" else set()
            render_caption_strip_png(
                png_path,
                640,
                220,
                [sample_tokens],
                emph,
                spec.model_copy(update={"font_size_px": min(54, max(28, round(spec.font_size_px * 0.65))), "scale": 1.0}),
            )
            generated.append({"id": pid, "label": str(pdata.get("label", pid)), "file": png_path.name})
        print(json.dumps({"count": len(generated), "previews": generated}, indent=2))
        return 0

    return 1


if __name__ == "__main__":
    sys.exit(main())
