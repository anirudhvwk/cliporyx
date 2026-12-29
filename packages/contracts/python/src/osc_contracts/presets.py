"""Built-in default composition presets aligned with the reference layout spec."""

from .models import (
    CaptionOverlaySpec,
    CreatorPreset,
    CreditPanelSpec,
    FacecamSpec,
    GameplaySpec,
    LogoSpec,
    NormalizedPoint,
    NormalizedRect,
    Resolution,
)


def default_classic_streamer_preset() -> CreatorPreset:
    """Return the default classic-streamer-9x16 preset (1080x1920, upper-right 40% facecam)."""
    return CreatorPreset(
        id="classic-streamer-9x16",
        name="Classic Streamer (9:16)",
        creator_workspace_id=None,
        template_id="classic-streamer-9x16",
        output_aspect_ratio="9:16",
        output_resolution=Resolution(width=1080, height=1920),
        target_fps=30,
        gameplay=GameplaySpec(
            fit_mode="fill-crop",
            source_box=None,
            target_box=None,
            content_fit=None,
            focus_x=0.5,
            focus_y=0.5,
            blur_sigma=24.0,
            background_color="#0A0A0E",
            opacity=1.0,
        ),
        facecam=FacecamSpec(
            enabled=True,
            source_box=NormalizedRect(x=0.72, y=0.04, width=0.24, height=0.24),
            target_box=NormalizedRect(x=0.56, y=0.035, width=0.40, height=0.127),
            aspect_ratio="16:9",
            content_fit="cover",
            border_width_px=5,
            border_color="#FFFFFF",
            border_radius_px=18,
            opacity=1.0,
        ),
        logo=LogoSpec(
            enabled=False,
            asset_path=None,
            position=NormalizedPoint(x=0.04, y=0.04),
            width_norm=0.14,
            opacity=0.9,
        ),
        credit_panel=CreditPanelSpec(
            enabled=False,
            text="@CreatorHandle",
            subtext="Live on Stream",
            box=NormalizedRect(x=0.04, y=0.80, width=0.46, height=0.055),
            background_color="#111827D9",
            text_color="#F9FAFB",
            accent_color="#8B5CF6",
            border_radius_px=16,
            opacity=0.95,
        ),
        captions=CaptionOverlaySpec(
            enabled=True,
            font_name="Arial",
            font_size_px=58,
            primary_color="#FFFFFF",
            highlight_color="#FACC15",
            outline_color="#000000",
            outline_width_px=4,
            shadow_depth_px=2,
            vertical_pos_norm=0.72,
            margin_horizontal_norm=0.08,
            uppercase=False,
            max_words_per_line=4,
            animation_style="highlight",
            profanity_filter=False,
            opacity=1.0,
        ),
    )


def balanced_split_preset() -> CreatorPreset:
    """Return the split-vertical-9x16 preset (Facecam Above Gameplay, full-width 16:9 top panel)."""
    return CreatorPreset(
        id="split-vertical-9x16",
        name="Facecam Above Gameplay (9:16)",
        creator_workspace_id=None,
        template_id="split-vertical-9x16",
        output_aspect_ratio="9:16",
        output_resolution=Resolution(width=1080, height=1920),
        target_fps=30,
        gameplay=GameplaySpec(
            fit_mode="fill-crop",
            source_box=None,
            target_box=NormalizedRect(x=0.0, y=0.3167, width=1.0, height=0.6833),
            content_fit="cover",
            focus_x=0.5,
            focus_y=0.5,
            blur_sigma=24.0,
            erase_source_webcam=False,
            erase_margin_px=10,
            background_color="#0A0E17",
            opacity=1.0,
        ),
        facecam=FacecamSpec(
            enabled=True,
            source_box=NormalizedRect(x=0.72, y=0.04, width=0.24, height=0.24),
            target_box=NormalizedRect(x=0.0, y=0.0, width=1.0, height=0.3167),
            aspect_ratio="16:9",
            content_fit="cover",
            border_width_px=0,
            border_color="#FFFFFF",
            border_radius_px=0,
            opacity=1.0,
        ),
        logo=LogoSpec(
            enabled=False,
            asset_path=None,
            position=NormalizedPoint(x=0.04, y=0.04),
            width_norm=0.14,
            opacity=0.9,
        ),
        credit_panel=CreditPanelSpec(
            enabled=False,
            text="@CreatorHandle",
            subtext="Live on Stream",
            box=NormalizedRect(x=0.04, y=0.80, width=0.46, height=0.055),
            background_color="#111827D9",
            text_color="#F9FAFB",
            accent_color="#8B5CF6",
            border_radius_px=16,
            opacity=0.95,
        ),
        captions=CaptionOverlaySpec(
            enabled=True,
            font_name="Arial",
            font_size_px=58,
            primary_color="#FFFFFF",
            highlight_color="#FACC15",
            outline_color="#000000",
            outline_width_px=4,
            shadow_depth_px=2,
            vertical_pos_norm=0.78,
            margin_horizontal_norm=0.08,
            uppercase=False,
            max_words_per_line=4,
            animation_style="highlight",
            profanity_filter=False,
            opacity=1.0,
        ),
    )


def facecam_below_preset() -> CreatorPreset:
    """Return the facecam-below-9x16 preset (gameplay top, aspect-matched facecam bottom)."""
    base = balanced_split_preset()
    base.id = "facecam-below-9x16"
    base.name = "Facecam Below Gameplay (9:16)"
    base.template_id = "facecam-below-9x16"
    base.gameplay.target_box = NormalizedRect(x=0.0, y=0.0, width=1.0, height=0.6833)
    base.facecam.target_box = NormalizedRect(x=0.0, y=0.6833, width=1.0, height=0.3167)
    base.captions.vertical_pos_norm = 0.60
    return base


def reaction_focus_preset() -> CreatorPreset:
    """Return the reaction-focus-9x16 preset (large upper reaction cam + lower gameplay)."""
    base = balanced_split_preset()
    base.id = "reaction-focus-9x16"
    base.name = "Reaction Focus (9:16)"
    base.template_id = "reaction-focus-9x16"
    base.gameplay.target_box = NormalizedRect(x=0.0, y=0.45, width=1.0, height=0.55)
    base.facecam.target_box = NormalizedRect(x=0.0, y=0.0, width=1.0, height=0.45)
    base.facecam.aspect_ratio = "custom"
    base.captions.vertical_pos_norm = 0.78
    return base


def gameplay_only_preset() -> CreatorPreset:
    """Return the gameplay-only-9x16 preset (full-screen vertical crop, facecam disabled)."""
    base = default_classic_streamer_preset()
    base.id = "gameplay-only-9x16"
    base.name = "Gameplay Only (9:16)"
    base.template_id = "gameplay-only-9x16"
    base.facecam.enabled = False
    base.gameplay.source_box = None
    base.gameplay.fit_mode = "fill-crop"
    base.captions.vertical_pos_norm = 0.78
    return base


def wide_gameplay_preset() -> CreatorPreset:
    """Return the wide gameplay-focus-9x16 preset preserving horizontal HUD above clean backdrop."""
    return CreatorPreset(
        id="gameplay-focus-9x16",
        name="Wide Gameplay (HUD + Backdrop)",
        creator_workspace_id=None,
        template_id="gameplay-focus-9x16",
        output_aspect_ratio="9:16",
        output_resolution=Resolution(width=1080, height=1920),
        target_fps=30,
        gameplay=GameplaySpec(
            fit_mode="blurred-gameplay",
            source_box=None,
            target_box=NormalizedRect(x=0.0, y=0.25, width=1.0, height=0.48),
            content_fit="contain",
            focus_x=0.5,
            focus_y=0.5,
            blur_sigma=26.0,
            background_color="#090D16",
            opacity=1.0,
        ),
        facecam=FacecamSpec(
            enabled=True,
            source_box=NormalizedRect(x=0.72, y=0.04, width=0.24, height=0.24),
            target_box=NormalizedRect(x=0.54, y=0.04, width=0.42, height=0.133),
            aspect_ratio="16:9",
            content_fit="cover",
            border_width_px=5,
            border_color="#FFFFFF",
            border_radius_px=16,
            opacity=1.0,
        ),
        logo=LogoSpec(
            enabled=False,
            asset_path=None,
            position=NormalizedPoint(x=0.04, y=0.04),
            width_norm=0.14,
            opacity=0.9,
        ),
        credit_panel=CreditPanelSpec(
            enabled=False,
            text="@CreatorHandle",
            subtext="Live on Stream",
            box=NormalizedRect(x=0.04, y=0.80, width=0.46, height=0.055),
            background_color="#111827D9",
            text_color="#F9FAFB",
            accent_color="#8B5CF6",
            border_radius_px=16,
            opacity=0.95,
        ),
        captions=CaptionOverlaySpec(
            enabled=True,
            font_name="Arial",
            font_size_px=56,
            primary_color="#FFFFFF",
            highlight_color="#FACC15",
            outline_color="#000000",
            outline_width_px=4,
            shadow_depth_px=2,
            vertical_pos_norm=0.78,
            margin_horizontal_norm=0.08,
            uppercase=False,
            max_words_per_line=4,
            animation_style="highlight",
            profanity_filter=False,
            opacity=1.0,
        ),
    )


def classic_streamer_pro_preset() -> CreatorPreset:
    """Owner-specified Classic Streamer Pro preset (54% centered gameplay, #000000 matte, 37% sharp white-bordered cam anchored 24px/22px)."""
    return CreatorPreset(
        id="classic-streamer-pro",
        name="Classic Streamer Pro (9:16)",
        creator_workspace_id=None,
        template_id="classic-streamer-pro",
        output_aspect_ratio="9:16",
        output_resolution=Resolution(width=1080, height=1920),
        target_fps=30,
        gameplay=GameplaySpec(
            fit_mode="solid-color",
            source_box=None,
            target_box=NormalizedRect(x=0.0, y=0.23, width=1.0, height=0.54),
            content_fit="cover",
            focus_x=0.5,
            focus_y=0.5,
            zoom=1.0,
            blur_sigma=24.0,
            erase_source_webcam=False,
            erase_margin_px=10,
            background_color="#000000",
            opacity=1.0,
        ),
        facecam=FacecamSpec(
            enabled=True,
            source_box=NormalizedRect(x=0.72, y=0.04, width=0.24, height=0.24),
            target_box=NormalizedRect(x=0.6074, y=0.2417, width=0.37, height=0.1167),
            aspect_ratio="source",
            content_fit="cover",
            anchor_to_gameplay=True,
            margin_right_px=24,
            margin_top_px=22,
            aspect_ratio_lock=True,
            border_width_px=4,
            border_color="#FFFFFF",
            border_radius_px=0,
            opacity=1.0,
        ),
        logo=LogoSpec(
            enabled=False,
            asset_path=None,
            position=NormalizedPoint(x=0.04, y=0.04),
            width_norm=0.14,
            opacity=0.9,
        ),
        credit_panel=CreditPanelSpec(
            enabled=False,
            text="@CreatorHandle",
            subtext=None,
            box=NormalizedRect(x=0.26, y=0.92, width=0.48, height=0.045),
            background_color="#000000CC",
            text_color="#FFFFFF",
            accent_color="#FFFFFF",
            border_radius_px=0,
            opacity=0.95,
        ),
        captions=CaptionOverlaySpec(
            enabled=True,
            font_name="Arial",
            font_size_px=56,
            primary_color="#FFFFFF",
            highlight_color="#FACC15",
            outline_color="#000000",
            outline_width_px=4,
            shadow_depth_px=2,
            vertical_pos_norm=0.79,
            margin_horizontal_norm=0.08,
            uppercase=False,
            max_words_per_line=4,
            animation_style="clean",
            profanity_filter=False,
            opacity=1.0,
        ),
    )
