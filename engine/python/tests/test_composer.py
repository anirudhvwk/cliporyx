"""Unit tests for normalized geometry and FFmpeg filtergraph composition."""

from __future__ import annotations

from pathlib import Path

from osc_contracts import (
    ClipJobSpec,
    EncodingSpec,
    EditPlan,
    FacecamSpec,
    GameplaySpec,
    KeepSegment,
    MediaProbeResult,
    NormalizedRect,
    VideoStreamInfo,
    ZoomEvent,
    balanced_split_preset,
    classic_streamer_pro_preset,
    default_classic_streamer_preset,
    facecam_below_preset,
    gameplay_only_preset,
    reaction_focus_preset,
    wide_gameplay_preset,
)
from osc_engine.composer import (
    adapt_preset_for_aspect,
    build_render_plan,
    compute_facecam_geometry,
    compute_gameplay_geometry,
)
from osc_engine.overlays import even_int, round_half_to_even


def _fake_probe(has_audio: bool = True) -> MediaProbeResult:
    return MediaProbeResult(
        path="C:/tmp/input.mp4",
        format_name="mp4",
        duration_seconds=10.0,
        size_bytes=500000,
        bit_rate_bps=1000000,
        has_video=True,
        has_audio=has_audio,
        is_variable_frame_rate=False,
        video_streams=[
            VideoStreamInfo(
                index=0,
                codec_name="h264",
                width=1920,
                height=1080,
                pix_fmt="yuv420p",
                avg_fps=30.0,
                r_fps=30.0,
            )
        ],
        audio_streams=[],
    )


def test_facecam_geometry_even_pixels_and_aspect_ratio() -> None:
    facecam = FacecamSpec(
        enabled=True,
        source_box=NormalizedRect(x=0.72, y=0.04, width=0.24, height=0.24),
        target_box=NormalizedRect(x=0.62, y=0.035, width=0.34, height=0.108),
        aspect_ratio="4:3",
        border_width_px=5,
    )
    geom = compute_facecam_geometry(facecam, 1920, 1080, 1080, 1920)
    assert geom.dst_w % 2 == 0
    assert geom.dst_h % 2 == 0
    assert geom.src_w % 2 == 0
    assert geom.src_h % 2 == 0
    # Upper-right placement check
    assert geom.dst_x > 600
    assert geom.dst_y < 100
    assert abs((geom.dst_w / geom.dst_h) - (4 / 3)) < 0.05


def test_filtergraph_has_no_player_controls_and_handles_no_audio(tmp_path: Path) -> None:
    preset = default_classic_streamer_preset()
    preset.facecam.enabled = False
    spec = ClipJobSpec(
        job_id="plan-test",
        input_path=str(tmp_path / "source.mp4"),
        output_path=str(tmp_path / "out.mp4"),
        start_seconds=1.0,
        end_seconds=4.0,
        preset=preset,
        encoding=EncodingSpec(encoder="libx264"),
    )
    plan = build_render_plan(spec=spec, probe=_fake_probe(has_audio=False), work_dir=tmp_path)
    assert "anullsrc" in plan.filter_complex
    assert plan.expected_width == 1080
    assert plan.expected_height == 1920
    assert "setsar=1" in plan.filter_complex
    assert "play" not in plan.filter_complex.lower()
    assert "pause" not in plan.filter_complex.lower()


def test_facecam_cover_vs_contain_avoids_stretching_and_unifies_rounding() -> None:
    # Regression for exact .5 midpoint: 454 * 3/4 = 340.5 -> 340 under banker's half-to-even
    assert round_half_to_even(340.5) == 340
    assert even_int(340.5) == 340

    # 320x184 (16:9-like) cropped from 1280x720 mapped into a 4:3 target box
    cam_cover = FacecamSpec(
        enabled=True,
        source_box=NormalizedRect(x=0.0, y=0.0, width=0.25, height=184 / 720),
        target_box=NormalizedRect(x=0.06, y=0.045, width=0.42, height=0.17),
        aspect_ratio="4:3",
        content_fit="cover",
    )
    g_cover = compute_facecam_geometry(cam_cover, 1280, 720, 1080, 1920)
    assert (g_cover.src_w, g_cover.src_h) == (320, 184)
    assert (g_cover.dst_w, g_cover.dst_h) == (454, 340)
    # Cover crops horizontal excess (320 -> ~246) instead of squeezing 320 into 4:3
    assert g_cover.fit_src_w < g_cover.src_w
    assert g_cover.fit_src_h == 184
    assert abs((g_cover.fit_src_w / g_cover.fit_src_h) - (g_cover.fit_dst_w / g_cover.fit_dst_h)) < 0.02

    # Contain preserves the full 320x184 inside 4:3 without cropping or stretching
    cam_contain = FacecamSpec(**{**cam_cover.model_dump(), "content_fit": "contain"})
    g_contain = compute_facecam_geometry(cam_contain, 1280, 720, 1080, 1920)
    assert (g_contain.fit_src_w, g_contain.fit_src_h) == (320, 184)
    assert g_contain.fit_dst_w == 454
    assert g_contain.fit_dst_h < 340
    assert abs((g_contain.fit_dst_w / g_contain.fit_dst_h) - (320 / 184)) < 0.02


def test_composition_families_and_multi_aspect_gameplay_geometry() -> None:
    split = balanced_split_preset()
    wide = wide_gameplay_preset()

    # Landscape 1280x720 in Split Vertical: lower gameplay covers [0, 432, 1080, 1488] cleanly
    gs = compute_gameplay_geometry(split.gameplay, 1280, 720, 1080, 1920)
    assert gs.fit_mode_used == "cover"
    assert gs.dst_y > 350 and gs.dst_w == 1080
    assert abs((gs.fit_src_w / gs.fit_src_h) - (gs.fit_dst_w / gs.fit_dst_h)) < 0.02

    # Wide Gameplay contain preserves full 16:9 aspect inside target band
    gw = compute_gameplay_geometry(wide.gameplay, 1280, 720, 1080, 1920)
    assert gw.fit_mode_used == "contain"
    assert gw.fit_dst_w == 1080
    assert abs((gw.fit_dst_w / gw.fit_dst_h) - (16 / 9)) < 0.02

    # Portrait 720x1280 and Square 720x720 sources preserve aspect under default classic fill
    classic = default_classic_streamer_preset()
    g_port = compute_gameplay_geometry(classic.gameplay, 720, 1280, 1080, 1920)
    g_sq = compute_gameplay_geometry(classic.gameplay, 720, 720, 1080, 1920)
    assert abs((g_port.fit_src_w / g_port.fit_src_h) - (1080 / 1920)) < 0.02
    assert abs((g_sq.fit_src_w / g_sq.fit_src_h) - (1080 / 1920)) < 0.02


def test_six_composition_presets_lowres_blur_delogo_optin_and_layout_plan(tmp_path: Path) -> None:
    presets = [
        default_classic_streamer_preset(),
        balanced_split_preset(),
        facecam_below_preset(),
        wide_gameplay_preset(),
        reaction_focus_preset(),
        gameplay_only_preset(),
    ]
    assert len({p.id for p in presets}) == 6
    probe = _fake_probe(has_audio=True)

    for preset in presets:
        spec = ClipJobSpec(
            job_id=f"p-{preset.id}",
            input_path=str(tmp_path / "src.mp4"),
            output_path=str(tmp_path / f"{preset.id}.mp4"),
            start_seconds=0.0,
            end_seconds=3.0,
            preset=preset,
            encoding=EncodingSpec(encoder="libx264"),
        )
        plan = build_render_plan(spec=spec, probe=probe, work_dir=tmp_path / preset.id)
        assert plan.layout_plan["templateId"] == preset.template_id
        assert plan.layout_plan["canvas"] == [1080, 1920]
        # Default presets never turn on delogo automatically
        assert "delogo=" not in plan.filter_complex
        assert plan.layout_plan["delogoRect"] is None

    # Aspect-matched Facecam Above & Below leave zero side gaps (full 1080 width cam, 16:9 height 608)
    above = balanced_split_preset()
    g_cam_above = compute_facecam_geometry(above.facecam, 1280, 720, 1080, 1920)
    assert (g_cam_above.dst_w, g_cam_above.dst_h) == (1080, 608)
    assert g_cam_above.dst_x == 0

    # Wide Gameplay uses quarter-res blur downscale (270x480) by default
    wide_plan = build_render_plan(
        spec=ClipJobSpec(
            job_id="wide-blur",
            input_path=str(tmp_path / "src.mp4"),
            output_path=str(tmp_path / "wide.mp4"),
            start_seconds=0.0,
            end_seconds=3.0,
            preset=wide_gameplay_preset(),
            encoding=EncodingSpec(encoder="libx264"),
        ),
        probe=probe,
        work_dir=tmp_path / "w",
    )
    assert wide_plan.layout_plan["gameplay"]["fastBlurDownscale"] is True
    assert "scale=270:480:flags=bilinear,gblur=" in wide_plan.filter_complex

    # Experimental delogo applies border-aware clamped rect ONLY when explicitly opted in
    delogo_preset = default_classic_streamer_preset()
    delogo_preset.facecam.source_box = NormalizedRect(x=0.0, y=0.0, width=0.25, height=0.25)
    delogo_preset.gameplay.erase_source_webcam = True
    delogo_preset.gameplay.erase_margin_px = 10
    delogo_plan = build_render_plan(
        spec=ClipJobSpec(
            job_id="delogo-opt",
            input_path=str(tmp_path / "src.mp4"),
            output_path=str(tmp_path / "dl.mp4"),
            start_seconds=0.0,
            end_seconds=3.0,
            preset=delogo_preset,
            encoding=EncodingSpec(encoder="libx264"),
        ),
        probe=probe,
        work_dir=tmp_path / "dl",
    )
    assert "delogo=x=1:y=1:" in delogo_plan.filter_complex
    assert delogo_plan.layout_plan["delogoRect"] is not None
    assert len(delogo_plan.layout_plan["warnings"]) >= 1


def test_classic_streamer_pro_anchored_layout_and_gameplay_zoom(tmp_path: Path) -> None:
    pro = classic_streamer_pro_preset()
    pro.facecam.source_box = NormalizedRect(x=0.0, y=0.0, width=318 / 1280, height=178 / 720)
    gp = compute_gameplay_geometry(pro.gameplay, 1280, 720, 1080, 1920)
    assert (gp.dst_x, gp.dst_y, gp.dst_w, gp.dst_h) == (0, 442, 1080, 1038)

    fc = compute_facecam_geometry(pro.facecam, 1280, 720, 1080, 1920, gameplay_geom=gp)
    # 37% of 1080 = 400 px width; anchored 24px right & 22px top relative to gameplay (0, 442, 1080, 1038)
    assert (fc.dst_x, fc.dst_y, fc.dst_w, fc.dst_h) == (656, 464, 400, 224)
    assert pro.facecam.border_width_px == 4
    assert pro.facecam.border_radius_px == 0
    assert pro.gameplay.background_color == "#000000"

    # Gameplay zoom shrinks crop source rectangle while preserving exact aspect ratio
    zoomed = GameplaySpec(
        fit_mode="solid-color",
        target_box=NormalizedRect(x=0.0, y=0.23, width=1.0, height=0.54),
        content_fit="cover",
        zoom=1.5,
    )
    gp_z = compute_gameplay_geometry(zoomed, 1280, 720, 1080, 1920)
    assert gp_z.fit_src_w < gp.fit_src_w
    assert abs((gp_z.fit_src_w / gp_z.fit_src_h) - (gp.fit_src_w / gp.fit_src_h)) < 0.02


def test_facecam_zoom_suppresses_original_source_overlay_only_during_zoom(tmp_path: Path) -> None:
    preset = default_classic_streamer_preset()
    preset.facecam.source_box = NormalizedRect(x=0.72, y=0.04, width=0.24, height=0.24)
    spec = ClipJobSpec(
        job_id="facecam-zoom-suppression",
        input_path=str(tmp_path / "source.mp4"),
        output_path=str(tmp_path / "out.mp4"),
        start_seconds=0.0,
        end_seconds=8.0,
        preset=preset,
        edit_plan=EditPlan(
            intensity="balanced",
            zoom_events=[ZoomEvent(start_seconds=2.0, end_seconds=4.0, target="facecam", scale=1.18)],
        ),
        encoding=EncodingSpec(encoder="libx264"),
    )
    plan = build_render_plan(spec=spec, probe=_fake_probe(), work_dir=tmp_path)
    graph = plan.filter_complex
    active = "gte(t,2.000000)*lt(t,4.000000)"
    assert f"[v_src]delogo=x=1380:y=41:w=466:h=264:show=0:enable='{active}'[v_gp_raw]" in graph
    assert "[v_cam_src]split=2[v_cam_normal_src][v_cam_reaction_src]" in graph
    assert f"overlay=605:67:shortest=1:enable='not({active})'" in graph
    assert f"overlay=605:67:enable='not({active})'" in graph
    assert f"eq=contrast=0.58:brightness=-0.21:enable='{active}'" in graph
    assert "[v_cam_reaction_src]crop=" in graph


def test_facecam_zoom_intervals_follow_multi_segment_output_timeline(tmp_path: Path) -> None:
    preset = default_classic_streamer_preset()
    preset.facecam.source_box = NormalizedRect(x=0.72, y=0.04, width=0.24, height=0.24)
    spec = ClipJobSpec(
        job_id="facecam-zoom-multi-segment",
        input_path=str(tmp_path / "source.mp4"),
        output_path=str(tmp_path / "out.mp4"),
        start_seconds=0.0,
        end_seconds=10.0,
        preset=preset,
        edit_plan=EditPlan(
            intensity="balanced",
            keep_segments=[
                KeepSegment(start_seconds=0.0, end_seconds=4.0),
                KeepSegment(start_seconds=6.0, end_seconds=10.0),
            ],
            zoom_events=[ZoomEvent(start_seconds=4.5, end_seconds=6.0, target="facecam", scale=1.18)],
        ),
        encoding=EncodingSpec(encoder="libx264"),
    )
    plan = build_render_plan(spec=spec, probe=_fake_probe(), work_dir=tmp_path)
    graph = plan.filter_complex
    active = "gte(t,4.500000)*lt(t,6.000000)"
    assert "[v_concat]fps=30,setsar=1,format=rgba,split=2[v_src][v_cam_src]" in graph
    assert "[v_src]delogo=" in graph
    assert f"enable='{active}'[v_gp_raw]" in graph
    assert "[v_gp_raw]crop=" in graph
    assert "[v_cam_normal_src]crop=" in graph
    assert f"enable='not({active})'" in graph
    assert f"eq=contrast=0.58:brightness=-0.21:enable='{active}'" in graph


def test_native_square_1x1_and_normal_facecam_shadow(tmp_path: Path) -> None:
    base = classic_streamer_pro_preset()
    base.facecam.source_box = NormalizedRect(x=0.72, y=0.04, width=0.24, height=0.24)
    sq = adapt_preset_for_aspect(base, "1:1")
    assert sq.output_aspect_ratio == "1:1"
    assert (sq.output_resolution.width, sq.output_resolution.height) == (1080, 1080)

    spec = ClipJobSpec(
        job_id="square-1x1-reaction",
        input_path=str(tmp_path / "source.mp4"),
        output_path=str(tmp_path / "out_sq.mp4"),
        start_seconds=0.0,
        end_seconds=8.0,
        preset=sq,
        edit_plan=EditPlan(
            intensity="balanced",
            reaction_background="blurred-camera",
            zoom_events=[ZoomEvent(start_seconds=2.0, end_seconds=4.0, target="facecam", scale=1.18)],
        ),
        encoding=EncodingSpec(encoder="libx264"),
    )
    plan = build_render_plan(spec=spec, probe=_fake_probe(), work_dir=tmp_path)
    assert plan.expected_width == 1080
    assert plan.expected_height == 1080
    assert plan.layout_plan["canvas"] == [1080, 1080]
    assert "scale=180:180:force_original_aspect_ratio=increase,crop=180:180" in plan.filter_complex
    assert (tmp_path / "facecam_shadow.png").is_file()
    assert (tmp_path / "reaction_shadow.png").is_file()
