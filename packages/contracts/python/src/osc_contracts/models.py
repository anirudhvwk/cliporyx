"""Pydantic v2 contract models aligned with packages/contracts/schemas/*.json."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from pydantic.alias_generators import to_camel

HexColor = Annotated[
    str,
    StringConstraints(pattern=r"^#([0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$"),
]

TemplateId = Literal[
    "classic-streamer-9x16",
    "classic-streamer-pro",
    "split-vertical-9x16",
    "facecam-below-9x16",
    "gameplay-focus-9x16",
    "reaction-focus-9x16",
    "gameplay-only-9x16",
]
OutputAspectRatio = Literal["9:16", "16:9", "1:1"]
GameplayFitMode = Literal["fill-crop", "blurred-gameplay", "solid-color"]
ContentFitMode = Literal["cover", "contain"]
FacecamAspectRatio = Literal["source", "16:9", "4:3", "1:1", "custom"]
CaptionAnimationStyle = Literal[
    "none",
    "pop",
    "highlight",
    "clean",
    "keyword-emphasis",
    "active-word",
    "bold-editorial",
    "soft-background",
    "minimal-subtitle",
    "karaoke",
    "fade",
    "slide",
    "bounce",
    "underline",
]
CaptionHighlightMode = Literal["none", "active_color", "keyword", "karaoke"]
CaptionFontWeight = Literal["normal", "bold"]
CaptionAlignment = Literal["left", "center", "right"]
CaptionEasing = Literal["linear", "ease-out", "ease-in-out", "spring"]
CaptionGlowFalloff = Literal["smooth", "tight", "bloom"]
CaptionLayerDepth = Literal["above-facecam", "below-facecam"]
CaptionRegionAnchor = Literal["canvas", "gameplay", "lower-matte", "safe-area"]
CaptionWordMotionEffect = Literal["none", "pop", "fade", "slide", "bounce"]
FacecamFallbackReason = Literal[
    "none",
    "no_facecam_detected",
    "low_confidence",
    "competing_clusters",
    "manual_override",
    "model_unavailable",
    "edge_refined",
]
HighlightDensity = Literal["low", "normal", "high"]
EditingIntensity = Literal["restrained", "balanced", "energetic"]
DirectorProvider = Literal["local-deterministic", "gemini-api", "openai-compatible"]
PlatformSafeProfile = Literal[
    "generic-9x16", "generic-1x1",
    "youtube-shorts",
    "tiktok",
    "instagram-reels",
    "facebook-reels",
    "universal-9x16",
]
HighlightContentState = Literal[
    "gameplay",
    "obs_interface",
    "desktop_ui",
    "menu_screen",
    "loading_or_black",
    "afk_static",
    "transition",
    "redundant",
    "mixed",
]
HighlightReviewFlag = Literal[
    "obs_or_desktop_ui",
    "menu_or_static_screen",
    "loading_or_black",
    "low_activity_afk",
    "redundant_footage",
    "verify_boundary",
    "manual_override_available",
]
CueTimeBase = Literal["clip", "source"]
EncoderChoice = Literal["auto", "h264_nvenc", "libx264"]
EncoderPresetSpeed = Literal["fast", "medium", "slow"]
JobStage = Literal["probing", "preparing", "rendering", "verifying", "completed", "failed"]
ClipSourcePlatform = Literal[
    "local", "youtube", "twitch", "kick", "studio", "desktop", "mcp", "manual"
]
ClipRequestStatus = Literal[
    "NEW_REQUEST", "QUEUED", "PROCESSING", "READY_FOR_REVIEW", "APPROVED", "DELIVERED"
]
ApprovalStatus = Literal["PENDING", "CHANGES_REQUESTED", "APPROVED", "REJECTED"]


class OscModel(BaseModel):
    """Base contract model using camelCase JSON aliases and strict field checking."""

    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        extra="forbid",
    )


class NormalizedPoint(OscModel):
    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)


class NormalizedRect(OscModel):
    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)
    width: float = Field(gt=0.0, le=1.0)
    height: float = Field(gt=0.0, le=1.0)

    @model_validator(mode="after")
    def validate_within_unit_bounds(self) -> "NormalizedRect":
        if self.x + self.width > 1.0001:
            raise ValueError("x + width must not exceed 1.0")
        if self.y + self.height > 1.0001:
            raise ValueError("y + height must not exceed 1.0")
        return self


class Resolution(OscModel):
    width: int = Field(ge=128, le=3840)
    height: int = Field(ge=128, le=3840)


class GameplaySpec(OscModel):
    fit_mode: GameplayFitMode = "fill-crop"
    source_box: NormalizedRect | None = None
    target_box: NormalizedRect | None = None
    content_fit: ContentFitMode | None = None
    focus_x: float = Field(default=0.5, ge=0.0, le=1.0)
    focus_y: float = Field(default=0.5, ge=0.0, le=1.0)
    zoom: float = Field(default=1.0, ge=1.0, le=2.5)
    blur_sigma: float = Field(default=24.0, ge=1.0, le=80.0)
    erase_source_webcam: bool = False
    erase_margin_px: int = Field(default=10, ge=0, le=40)
    background_color: HexColor = "#0A0A0E"
    opacity: float = Field(default=1.0, ge=0.0, le=1.0)


class FacecamSpec(OscModel):
    enabled: bool = True
    source_box: NormalizedRect | None = None
    target_box: NormalizedRect = Field(
        default_factory=lambda: NormalizedRect(x=0.56, y=0.035, width=0.40, height=0.127)
    )
    aspect_ratio: FacecamAspectRatio = "16:9"
    content_fit: ContentFitMode = "cover"
    anchor_to_gameplay: bool = False
    margin_right_px: int | None = Field(default=None, ge=0, le=240)
    margin_top_px: int | None = Field(default=None, ge=0, le=240)
    aspect_ratio_lock: bool = True
    border_width_px: int = Field(default=5, ge=0, le=32)
    border_color: HexColor = "#FFFFFF"
    border_radius_px: int = Field(default=18, ge=0, le=120)
    opacity: float = Field(default=1.0, ge=0.0, le=1.0)


class LogoSpec(OscModel):
    enabled: bool = False
    asset_path: str | None = None
    position: NormalizedPoint = Field(default_factory=lambda: NormalizedPoint(x=0.04, y=0.04))
    width_norm: float = Field(default=0.14, gt=0.0, le=0.8)
    opacity: float = Field(default=0.9, ge=0.0, le=1.0)


class CreditPanelSpec(OscModel):
    enabled: bool = False
    text: str = Field(default="", max_length=80)
    subtext: str | None = Field(default=None, max_length=80)
    box: NormalizedRect = Field(
        default_factory=lambda: NormalizedRect(x=0.04, y=0.80, width=0.46, height=0.055)
    )
    background_color: HexColor = "#111827D9"
    text_color: HexColor = "#F9FAFB"
    accent_color: HexColor = "#8B5CF6"
    border_radius_px: int = Field(default=16, ge=0, le=64)
    opacity: float = Field(default=0.95, ge=0.0, le=1.0)


class CaptionBoxSpec(OscModel):
    enabled: bool = False
    color: HexColor = "#0F172AE0"
    opacity: float = Field(default=0.88, ge=0.0, le=1.0)
    padding_px: int = Field(default=16, ge=0, le=40)
    border_radius_px: int = Field(default=12, ge=0, le=48)
    border_width_px: int = Field(default=0, ge=0, le=8)
    border_color: HexColor = "#FFFFFF"


class CaptionGradientSpec(OscModel):
    enabled: bool = False
    start_color: HexColor = "#FFFFFF"
    end_color: HexColor = "#A855F7"
    angle_deg: float = Field(default=90.0, ge=0.0, le=360.0)


class CaptionShadowSpec(OscModel):
    enabled: bool = True
    color: HexColor = "#000000"
    offset_x: int = Field(default=0, ge=-24, le=24)
    offset_y: int = Field(default=2, ge=-24, le=24)
    blur_radius: int = Field(default=4, ge=0, le=32)
    spread_px: int = Field(default=0, ge=0, le=16)
    opacity: float = Field(default=0.75, ge=0.0, le=1.0)


class CaptionGlowSpec(OscModel):
    enabled: bool = False
    color: HexColor = "#A855F7"
    radius_px: int = Field(default=10, ge=0, le=40)
    intensity: float = Field(default=0.8, ge=0.0, le=2.0)
    falloff: CaptionGlowFalloff = "smooth"
    bloom_layers: int = Field(default=2, ge=1, le=3)
    inner_glow: bool = False


class CaptionUnderlineSpec(OscModel):
    enabled: bool = False
    animated: bool = False
    color: HexColor = "#38BDF8"
    thickness_px: int = Field(default=5, ge=1, le=12)


class CaptionOverlaySpec(OscModel):
    enabled: bool = True
    font_name: str = Field(default="Arial", min_length=1)
    font_size_px: int = Field(default=58, ge=16, le=160)
    primary_color: HexColor = "#FFFFFF"
    highlight_color: HexColor = "#FACC15"
    outline_color: HexColor = "#000000"
    outline_width_px: int = Field(default=4, ge=0, le=16)
    shadow_depth_px: int = Field(default=2, ge=0, le=16)
    vertical_pos_norm: float = Field(default=0.72, ge=0.05, le=0.95)
    margin_horizontal_norm: float = Field(default=0.08, ge=0.0, le=0.35)
    uppercase: bool = False
    max_words_per_line: int = Field(default=4, ge=1, le=12)
    max_chars_per_cue: int = Field(default=28, ge=8, le=80)
    max_pause_seconds: float = Field(default=0.60, ge=0.1, le=3.0)
    break_on_sentence_end: bool = True
    cue_hold_ms: int = Field(default=150, ge=0, le=1500)
    font_weight: CaptionFontWeight = "bold"
    active_pop_percent: int = Field(default=0, ge=0, le=35)
    highlight_mode: CaptionHighlightMode | None = None
    box: CaptionBoxSpec = Field(default_factory=CaptionBoxSpec)
    preset_id: str | None = None
    letter_spacing_px: float = Field(default=0.0, ge=-4.0, le=24.0)
    line_height: float = Field(default=1.15, ge=0.85, le=2.0)
    alignment: CaptionAlignment = "center"
    position_x_norm: float = Field(default=0.5, ge=0.05, le=0.95)
    region_anchor: CaptionRegionAnchor | None = "canvas"
    region_offset_y: float = Field(default=0.0, ge=-0.5, le=0.5)
    layer_depth: CaptionLayerDepth = "above-facecam"
    rotation_deg: float = Field(default=0.0, ge=-45.0, le=45.0)
    scale: float = Field(default=1.0, ge=0.5, le=2.0)
    easing: CaptionEasing = "ease-out"
    inner_outline_width_px: int = Field(default=0, ge=0, le=8)
    inner_outline_color: HexColor = "#FFFFFF"
    gradient: CaptionGradientSpec = Field(default_factory=CaptionGradientSpec)
    shadow: CaptionShadowSpec = Field(default_factory=CaptionShadowSpec)
    glow: CaptionGlowSpec = Field(default_factory=CaptionGlowSpec)
    underline: CaptionUnderlineSpec = Field(default_factory=CaptionUnderlineSpec)
    animation_style: CaptionAnimationStyle = "highlight"
    profanity_filter: bool = False
    opacity: float = Field(default=1.0, ge=0.0, le=1.0)


class CreatorPreset(OscModel):
    id: str = Field(min_length=1)
    name: str = Field(min_length=1)
    creator_workspace_id: str | None = None
    template_id: TemplateId = "classic-streamer-9x16"
    output_aspect_ratio: OutputAspectRatio = "9:16"
    output_resolution: Resolution = Field(
        default_factory=lambda: Resolution(width=1080, height=1920)
    )
    target_fps: int = Field(default=30, ge=15, le=120)
    gameplay: GameplaySpec = Field(default_factory=GameplaySpec)
    facecam: FacecamSpec = Field(default_factory=FacecamSpec)
    logo: LogoSpec = Field(default_factory=LogoSpec)
    credit_panel: CreditPanelSpec = Field(default_factory=CreditPanelSpec)
    captions: CaptionOverlaySpec = Field(default_factory=CaptionOverlaySpec)


class CaptionKeyframe(OscModel):
    time_norm: float = Field(ge=0.0, le=1.0)
    opacity: float | None = Field(default=None, ge=0.0, le=1.0)
    scale: float | None = Field(default=None, ge=0.5, le=2.5)
    offset_y: float | None = Field(default=None, ge=-120.0, le=120.0)


class CaptionWord(OscModel):
    start_seconds: float = Field(ge=0.0)
    end_seconds: float = Field(ge=0.0)
    word: str = Field(min_length=1)
    color: HexColor | None = None
    font_size_scale: float | None = Field(default=None, ge=0.5, le=2.5)
    opacity: float | None = Field(default=None, ge=0.0, le=1.0)
    emphasis: bool | None = None
    underline: bool | None = None
    motion_effect: CaptionWordMotionEffect | None = None
    keyframes: list[CaptionKeyframe] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_times(self) -> "CaptionWord":
        if self.end_seconds < self.start_seconds:
            raise ValueError("CaptionWord endSeconds must be >= startSeconds")
        return self


class CaptionCue(OscModel):
    start_seconds: float = Field(ge=0.0)
    end_seconds: float = Field(ge=0.0)
    text: str
    emphasis_words: list[int] = Field(default_factory=list)
    preset_id: str | None = None
    color_override: HexColor | None = None
    confidence: float | None = Field(default=None, ge=0.0, le=1.0)
    needs_review: bool = False
    review_reason: str | None = None
    words: list[CaptionWord] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_times(self) -> "CaptionCue":
        if self.end_seconds < self.start_seconds:
            raise ValueError("CaptionCue endSeconds must be >= startSeconds")
        return self


class EncodingSpec(OscModel):
    encoder: EncoderChoice = "auto"
    preset: EncoderPresetSpeed = "medium"
    crf: int = Field(default=20, ge=0, le=51)
    audio_bitrate_kbps: int = Field(default=192, ge=64, le=320)
    audio_sample_rate_hz: Literal[44100, 48000] = 48000


class ClipJobMetadata(OscModel):
    request_id: str | None = None
    creator_workspace_id: str | None = None
    title: str | None = None


class KeepSegment(OscModel):
    start_seconds: float = Field(ge=0.0)
    end_seconds: float = Field(gt=0.0)
    reason: str = "highlight"
    transition_out: Literal["none", "fade", "crossfade"] = "none"
    transition_duration_seconds: float = Field(default=0.0, ge=0.0, le=0.6)
    confidence: float = Field(default=0.85, ge=0.0, le=1.0)

    @model_validator(mode="after")
    def validate_times(self) -> "KeepSegment":
        if self.end_seconds <= self.start_seconds:
            raise ValueError("KeepSegment endSeconds must be greater than startSeconds")
        return self


class ZoomEvent(OscModel):
    start_seconds: float = Field(ge=0.0)
    end_seconds: float = Field(gt=0.0)
    target: Literal["gameplay", "facecam"] = "gameplay"
    scale: float = Field(default=1.15, ge=1.0, le=1.5)
    anchor_x: float = Field(default=0.5, ge=0.0, le=1.0)
    anchor_y: float = Field(default=0.5, ge=0.0, le=1.0)
    easing: Literal["linear", "ease-in-out", "spring"] = "ease-in-out"
    reason: str = "emphasis"
    confidence: float = Field(default=0.8, ge=0.0, le=1.0)
    evidence: str = ""

    @model_validator(mode="after")
    def validate_times(self) -> "ZoomEvent":
        if self.end_seconds <= self.start_seconds:
            raise ValueError("ZoomEvent endSeconds must be greater than startSeconds")
        return self


class SfxEvent(OscModel):
    time_seconds: float = Field(ge=0.0)
    kind: Literal["whoosh", "pop", "riser", "impact"] = "whoosh"
    label: str = "Transition Whoosh"
    volume_db: float = Field(default=-16.0, ge=-36.0, le=0.0)
    reason: str = "pacing"


class SpeedSegment(OscModel):
    start_seconds: float = Field(ge=0.0)
    end_seconds: float = Field(gt=0.0)
    rate: float = Field(default=1.0, ge=0.65, le=1.5)
    reason: str = "pacing"

    @model_validator(mode="after")
    def validate_times(self) -> "SpeedSegment":
        if self.end_seconds <= self.start_seconds:
            raise ValueError("SpeedSegment endSeconds must be greater than startSeconds")
        return self


class ColorGradeSpec(OscModel):
    enabled: bool = False
    brightness: float = Field(default=0.0, ge=-0.3, le=0.3)
    contrast: float = Field(default=1.0, ge=0.7, le=1.5)
    saturation: float = Field(default=1.0, ge=0.5, le=1.6)
    gamma: float = Field(default=1.0, ge=0.7, le=1.5)


class AudioTreatmentSpec(OscModel):
    normalize_loudness: bool = False
    target_lufs: float = Field(default=-14.0, ge=-24.0, le=-9.0)
    music_track_path: str | None = None
    music_volume_db: float = Field(default=-22.0, ge=-36.0, le=0.0)
    duck_music_under_speech: bool = True


class DirectorRecommendation(OscModel):
    provider_used: DirectorProvider = "local-deterministic"
    model_used: str = "deterministic-heuristic-v2.4"
    external_transfer_allowed: bool = False
    intensity: EditingIntensity = "balanced"
    recommended_template_id: TemplateId = "classic-streamer-pro"
    recommended_caption_preset_id: str = "clean-pro"
    recommended_caption_vertical_pos_norm: float = Field(default=0.79, ge=0.1, le=0.92)
    emphasis_word_indices_by_cue: dict[str, list[int]] = Field(default_factory=dict)
    rationale: str = ""
    fallback_reason: str | None = None
    capability_mode: Literal["local-deterministic-av", "text-and-metadata-only", "sampled-frame-multimodal"] = "local-deterministic-av"
    hud_protection_applied: bool = False
    hud_protection_notes: str = ""
    requested_model: str | None = None
    reported_model: str | None = None
    reported_provider: str | None = None
    routing_strategy: str | None = None
    circuit_state: str | None = None
    cache_hit: bool = False
    attempts_made: int = 0


class EditPlan(OscModel):
    policy_version: str = "1.0.0"
    policy_evidence: list[str] = Field(default_factory=list)
    source_attribution: Literal["source-baked", "cliporyx-generated", "mixed", "unverified"] = "unverified"
    user_overrides: list[str] = Field(default_factory=list)
    reaction_background: Literal["context", "blurred-camera"] = "context"
    schema_version: Literal["1.0.0"] = "1.0.0"
    intensity: EditingIntensity = "balanced"
    remove_dead_space: bool = False
    keep_segments: list[KeepSegment] = Field(default_factory=list)
    zoom_events: list[ZoomEvent] = Field(default_factory=list)
    speed_segments: list[SpeedSegment] = Field(default_factory=list)
    protected_hud_regions: list[NormalizedRect] = Field(default_factory=list)
    sfx_events: list[SfxEvent] = Field(default_factory=list)
    color_grade: ColorGradeSpec = Field(default_factory=ColorGradeSpec)
    audio: AudioTreatmentSpec = Field(default_factory=AudioTreatmentSpec)
    recommendation: DirectorRecommendation = Field(default_factory=DirectorRecommendation)


class VisualQCFinding(OscModel):
    check_id: str = Field(min_length=1)
    severity: Literal["pass", "warn", "fail"]
    message: str
    auto_fixable: bool = False
    auto_fix_applied: bool = False
    metric_value: float | None = None


class VisualQCReport(OscModel):
    profile: PlatformSafeProfile = "generic-9x16"
    passed: bool = True
    needs_human_review: bool = False
    auto_corrections_applied: list[str] = Field(default_factory=list)
    metrics: dict[str, float | int | bool | str] = Field(default_factory=dict)
    findings: list[VisualQCFinding] = Field(default_factory=list)
    recompression_report: dict[str, float | int | bool | str] | None = None


class ClipJobSpec(OscModel):
    schema_version: Literal["1.0.0"] = "1.0.0"
    job_id: str = Field(min_length=1)
    input_path: str = Field(min_length=1)
    output_path: str = Field(min_length=1)
    start_seconds: float = Field(default=0.0, ge=0.0)
    end_seconds: float | None = Field(default=None, gt=0.0)
    preset: CreatorPreset
    cue_time_base: CueTimeBase = "clip"
    caption_cues: list[CaptionCue] = Field(default_factory=list)
    edit_plan: EditPlan | None = None
    encoding: EncodingSpec = Field(default_factory=EncodingSpec)
    metadata: ClipJobMetadata | None = None

    @model_validator(mode="after")
    def validate_trim_range(self) -> "ClipJobSpec":
        if self.end_seconds is not None and self.end_seconds <= self.start_seconds:
            raise ValueError("endSeconds must be greater than startSeconds")
        return self


class VideoStreamInfo(OscModel):
    index: int = Field(ge=0)
    codec_name: str
    width: int = Field(ge=1)
    height: int = Field(ge=1)
    pix_fmt: str | None = None
    avg_fps: float = Field(ge=0.0)
    r_fps: float = Field(ge=0.0)


class AudioStreamInfo(OscModel):
    index: int = Field(ge=0)
    codec_name: str
    sample_rate_hz: int = Field(ge=0)
    channels: int = Field(ge=0)


class MediaProbeResult(OscModel):
    path: str
    format_name: str
    duration_seconds: float = Field(ge=0.0)
    size_bytes: int = Field(ge=0)
    bit_rate_bps: int | None = Field(default=None, ge=0)
    has_video: bool
    has_audio: bool
    is_variable_frame_rate: bool
    video_streams: list[VideoStreamInfo]
    audio_streams: list[AudioStreamInfo]


class RequesterInfo(OscModel):
    id: str | None = None
    display_name: str | None = None
    role: str | None = None


class ClipRequest(OscModel):
    request_id: str = Field(min_length=1)
    source_platform: ClipSourcePlatform
    source_ref: str = Field(min_length=1)
    start_seconds: float = Field(ge=0.0)
    end_seconds: float = Field(gt=0.0)
    duration_seconds: float = Field(gt=0.0)
    requester: RequesterInfo | None = None
    creator_workspace_id: str = Field(min_length=1)
    preset_id: str = Field(min_length=1)
    status: ClipRequestStatus = "NEW_REQUEST"
    output_location: str | None = None
    approval_status: ApprovalStatus = "PENDING"
    assigned_editor_id: str | None = None
    created_at: datetime
    updated_at: datetime

    @model_validator(mode="after")
    def validate_times(self) -> "ClipRequest":
        if self.end_seconds <= self.start_seconds:
            raise ValueError("endSeconds must be greater than startSeconds")
        return self


class SuggestedComposition(OscModel):
    facecam_enabled: bool | None = None
    recommended_preset_id: str = "classic-streamer-9x16"
    recommended_gameplay_source_box: NormalizedRect | None = None
    recommended_facecam_aspect: FacecamAspectRatio | None = None
    notes: str = ""


class FacecamDetectionResult(OscModel):
    status: Literal["detected", "not_detected", "uncertain"]
    confidence: float = Field(ge=0.0, le=1.0)
    source_box: NormalizedRect | None = None
    source_pixels: dict[str, int] | None = None
    natural_aspect_ratio: float | None = None
    placement: str | None = None
    sample_timestamps: list[float] = Field(default_factory=list)
    cluster_frames_matched: int = Field(default=0, ge=0)
    sample_count: int = Field(default=0, ge=0)
    model_available: bool = True
    analysis_ms: float = Field(default=0.0, ge=0.0)
    reason: str = ""
    fallback_reason: FacecamFallbackReason = "none"
    edge_score: float | None = Field(default=None, ge=0.0, le=1.0)
    stream_cache_used: bool = False
    suggested_composition: SuggestedComposition = Field(default_factory=SuggestedComposition)


class TranscriptWord(OscModel):
    start_seconds: float = Field(ge=0.0)
    end_seconds: float = Field(ge=0.0)
    word: str = Field(min_length=1)
    probability: float = Field(default=1.0, ge=0.0, le=1.0)


class TranscriptResult(OscModel):
    language: str = "unknown"
    language_probability: float = Field(default=0.0, ge=0.0, le=1.0)
    display_language: Literal["English", "Hindi", "Hinglish", "none"] = "none"
    hinglish_applied: bool = False
    backend_used: str = "cpu/int8"
    model_name: str = "base"
    duration_seconds: float = Field(default=0.0, ge=0.0)
    transcription_ms: float = Field(default=0.0, ge=0.0)
    words: list[TranscriptWord] = Field(default_factory=list)
    cues: list[CaptionCue] = Field(default_factory=list)
    no_speech_reason: str | None = None
    diagnostics: list[str] = Field(default_factory=list)


class HighlightSignalBreakdown(OscModel):
    audio_energy_z: float = 0.0
    speech_density: float = 0.0
    reaction_score: float = 0.0
    scene_change_density: float = 0.0


class HighlightCandidate(OscModel):
    rank: int = Field(ge=1)
    start_seconds: float = Field(ge=0.0)
    end_seconds: float = Field(gt=0.0)
    duration_seconds: float = Field(gt=0.0)
    peak_seconds: float = Field(ge=0.0)
    heuristic_score: float = Field(ge=0.0, le=1.0)
    signals: HighlightSignalBreakdown = Field(default_factory=HighlightSignalBreakdown)
    signal_contributions: dict[str, float] = Field(default_factory=dict)
    content_state: HighlightContentState = "gameplay"
    content_state_confidence: float = Field(default=1.0, ge=0.0, le=1.0)
    review_flags: list[HighlightReviewFlag] = Field(default_factory=list)
    reasons: list[str] = Field(default_factory=list)
    category: str = "gameplay_highlight"
    hook_assessment: str = ""
    payoff_assessment: str = ""
    rejection_risks: list[str] = Field(default_factory=list)
    selection_reason: str = ""
    semantic_provider: str | None = None
    semantic_model: str | None = None
    disclaimer: str = "Heuristic audio/scene activity signal only; inspect clip content before approval."

    @model_validator(mode="after")
    def validate_bounds(self) -> "HighlightCandidate":
        if self.end_seconds <= self.start_seconds:
            raise ValueError("HighlightCandidate endSeconds must exceed startSeconds")
        return self


class HighlightSuggestionResult(OscModel):
    media_path: str
    source_duration_seconds: float = Field(ge=0.0)
    analysis_ms: float = Field(default=0.0, ge=0.0)
    target_duration_seconds: float = Field(gt=0.0)
    min_duration_seconds: float = Field(gt=0.0)
    max_duration_seconds: float = Field(gt=0.0)
    density: HighlightDensity = "normal"
    dedupe_iou: float = Field(default=0.4, ge=0.1, le=0.95)
    flagged_count: int = Field(default=0, ge=0)
    candidates: list[HighlightCandidate] = Field(default_factory=list)
    diagnostics: list[str] = Field(default_factory=list)


class JobProgressEvent(OscModel):
    job_id: str = Field(min_length=1)
    stage: JobStage
    percent: float = Field(ge=0.0, le=100.0)
    message: str
    output_path: str | None = None
    error_code: str | None = None
