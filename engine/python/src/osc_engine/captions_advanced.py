"""Pillow + NumPy RGBA advanced caption renderer (gradients, multi-layer bloom, shadows, per-word styles & keyframes)."""

from __future__ import annotations

import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

from osc_contracts import (
    CaptionCue,
    CaptionEasing,
    CaptionKeyframe,
    CaptionOverlaySpec,
    CaptionWord,
    CueTimeBase,
)

from .captions import (
    _format_token,
    _pick_keyword_indices,
    apply_caption_preset,
    resolve_caption_font_name,
    resolve_highlight_mode,
)
from .overlays import even_int, parse_hex_rgba, round_half_to_even

_FONT_FILE_MAP: dict[tuple[str, bool], list[str]] = {
    ("arial", True): ["C:/Windows/Fonts/arialbd.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"],
    ("arial", False): ["C:/Windows/Fonts/arial.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"],
    ("arial black", True): ["C:/Windows/Fonts/ariblk.ttf", "C:/Windows/Fonts/arialbd.ttf"],
    ("arial black", False): ["C:/Windows/Fonts/ariblk.ttf", "C:/Windows/Fonts/arialbd.ttf"],
    ("segoe ui", True): ["C:/Windows/Fonts/segoeuib.ttf", "C:/Windows/Fonts/arialbd.ttf"],
    ("segoe ui", False): ["C:/Windows/Fonts/segoeui.ttf", "C:/Windows/Fonts/arial.ttf"],
    ("segoe ui black", True): ["C:/Windows/Fonts/seguibl.ttf", "C:/Windows/Fonts/segoeuib.ttf"],
    ("segoe ui black", False): ["C:/Windows/Fonts/seguibl.ttf", "C:/Windows/Fonts/segoeui.ttf"],
    ("segoe ui semibold", True): ["C:/Windows/Fonts/seguisb.ttf", "C:/Windows/Fonts/segoeuib.ttf"],
    ("segoe ui semibold", False): ["C:/Windows/Fonts/seguisb.ttf", "C:/Windows/Fonts/segoeui.ttf"],
    ("bahnschrift", True): ["C:/Windows/Fonts/bahnschrift.ttf", "C:/Windows/Fonts/segoeuib.ttf"],
    ("bahnschrift", False): ["C:/Windows/Fonts/bahnschrift.ttf", "C:/Windows/Fonts/segoeui.ttf"],
    ("calibri", True): ["C:/Windows/Fonts/calibrib.ttf", "C:/Windows/Fonts/arialbd.ttf"],
    ("calibri", False): ["C:/Windows/Fonts/calibri.ttf", "C:/Windows/Fonts/arial.ttf"],
    ("impact", True): ["C:/Windows/Fonts/impact.ttf", "C:/Windows/Fonts/arialbd.ttf"],
    ("impact", False): ["C:/Windows/Fonts/impact.ttf", "C:/Windows/Fonts/arial.ttf"],
    ("georgia", True): ["C:/Windows/Fonts/georgiab.ttf", "C:/Windows/Fonts/arialbd.ttf"],
    ("georgia", False): ["C:/Windows/Fonts/georgia.ttf", "C:/Windows/Fonts/arial.ttf"],
    ("trebuchet ms", True): ["C:/Windows/Fonts/trebucbd.ttf", "C:/Windows/Fonts/arialbd.ttf"],
    ("trebuchet ms", False): ["C:/Windows/Fonts/trebuc.ttf", "C:/Windows/Fonts/arial.ttf"],
    ("verdana", True): ["C:/Windows/Fonts/verdanab.ttf", "C:/Windows/Fonts/arialbd.ttf"],
    ("verdana", False): ["C:/Windows/Fonts/verdana.ttf", "C:/Windows/Fonts/arial.ttf"],
}


def load_caption_font(font_name: str, weight: str, size_px: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    """Resolve an installed system font safely with clean fallback to Arial / default."""
    safe_name = resolve_caption_font_name(font_name).lower()
    is_bold = weight != "normal"
    candidates = _FONT_FILE_MAP.get((safe_name, is_bold), []) + _FONT_FILE_MAP[("arial", is_bold)]
    for path_str in candidates:
        p = Path(path_str)
        if p.exists():
            try:
                return ImageFont.truetype(str(p), size=max(12, size_px))
            except OSError:
                continue
    return ImageFont.load_default(size=max(12, size_px))


def _ease(progress: float, easing: CaptionEasing) -> float:
    t = max(0.0, min(1.0, progress))
    if easing == "linear":
        return t
    if easing == "ease-in-out":
        return 3 * t * t - 2 * t * t * t
    if easing == "spring":
        if t >= 1.0:
            return 1.0
        return 1.0 - math.exp(-7.5 * t) * math.cos(10.0 * t)
    return 1.0 - (1.0 - t) ** 3


def _eval_word_keyframes(
    keyframes: list[CaptionKeyframe],
    time_norm: float,
) -> tuple[float, float, float]:
    """Interpolate (opacity, scale, offset_y) from sorted CaptionKeyframe items."""
    if not keyframes:
        return (1.0, 1.0, 0.0)
    ordered = sorted(keyframes, key=lambda k: k.time_norm)
    t = max(0.0, min(1.0, time_norm))
    if t <= ordered[0].time_norm:
        k = ordered[0]
        return (
            1.0 if k.opacity is None else float(k.opacity),
            1.0 if k.scale is None else float(k.scale),
            0.0 if k.offset_y is None else float(k.offset_y),
        )
    if t >= ordered[-1].time_norm:
        k = ordered[-1]
        return (
            1.0 if k.opacity is None else float(k.opacity),
            1.0 if k.scale is None else float(k.scale),
            0.0 if k.offset_y is None else float(k.offset_y),
        )
    for idx in range(len(ordered) - 1):
        a = ordered[idx]
        b = ordered[idx + 1]
        if a.time_norm <= t <= b.time_norm:
            span = max(1e-5, b.time_norm - a.time_norm)
            u = (t - a.time_norm) / span
            oa = 1.0 if a.opacity is None else float(a.opacity)
            ob = 1.0 if b.opacity is None else float(b.opacity)
            sa = 1.0 if a.scale is None else float(a.scale)
            sb = 1.0 if b.scale is None else float(b.scale)
            ya = 0.0 if a.offset_y is None else float(a.offset_y)
            yb = 0.0 if b.offset_y is None else float(b.offset_y)
            return (
                oa + (ob - oa) * u,
                sa + (sb - sa) * u,
                ya + (yb - ya) * u,
            )
    return (1.0, 1.0, 0.0)


def _draw_spaced_text_width(
    draw: ImageDraw.ImageDraw,
    tokens: list[str],
    font: ImageFont.FreeTypeFont | ImageFont.ImageFont,
    letter_spacing: float,
) -> tuple[float, list[float], float]:
    """Measure space-separated token widths accounting for explicit letter spacing."""
    space_w = float(draw.textlength(" ", font=font)) + max(0.0, letter_spacing * 0.5)
    widths: list[float] = []
    for tok in tokens:
        tracking = letter_spacing * (len(tok) - 1) if tok.isascii() else 0
        widths.append(max(2.0, float(draw.textlength(tok, font=font)) + tracking))
    total = sum(widths) + space_w * max(0, len(widths) - 1)
    return total, widths, space_w


def _measure_mixed_tokens(
    draw: ImageDraw.ImageDraw,
    tokens: list[str],
    fonts: list[ImageFont.FreeTypeFont | ImageFont.ImageFont],
    base_font: ImageFont.FreeTypeFont | ImageFont.ImageFont,
    letter_spacing: float,
) -> tuple[float, list[float], float]:
    space_w = float(draw.textlength(" ", font=base_font)) + max(0.0, letter_spacing * 0.5)
    widths: list[float] = []
    for tok, fnt in zip(tokens, fonts):
        tracking = letter_spacing * (len(tok) - 1) if tok.isascii() else 0
        widths.append(max(2.0, float(draw.textlength(tok, font=fnt)) + tracking))
    total = sum(widths) + space_w * max(0, len(widths) - 1)
    return total, widths, space_w


def _draw_text_with_spacing(
    draw: ImageDraw.ImageDraw,
    x: float,
    y_baseline: float,
    text: str,
    font: ImageFont.FreeTypeFont | ImageFont.ImageFont,
    fill: tuple[int, int, int, int] | int,
    letter_spacing: float,
    stroke_width: int = 0,
    stroke_fill: tuple[int, int, int, int] | int = 0,
) -> None:
    if abs(letter_spacing) < 0.05 or len(text) <= 1 or not text.isascii():
        draw.text(
            (x, y_baseline),
            text,
            font=font,
            fill=fill,
            anchor="ls",
            stroke_width=stroke_width,
            stroke_fill=stroke_fill,
        )
        return
    cx = x
    for index, ch in enumerate(text):
        draw.text(
            (cx, y_baseline),
            ch,
            font=font,
            fill=fill,
            anchor="ls",
            stroke_width=stroke_width,
            stroke_fill=stroke_fill,
        )
        pair = text[index : index + 2]
        cx += float(draw.textlength(pair, font=font) - draw.textlength(pair[1:], font=font)) + letter_spacing


def _wrap_tokens_measured(
    tokens: list[str],
    font: ImageFont.FreeTypeFont | ImageFont.ImageFont,
    max_words: int,
    max_chars: int,
    max_pixel_width: float,
    letter_spacing: float,
) -> list[list[str]]:
    probe_draw = ImageDraw.Draw(Image.new("L", (4, 4), 0))
    lines: list[list[str]] = []
    cur: list[str] = []
    cur_chars = 0
    word_limit = max(1, max_words)
    char_limit = max(8, max_chars)
    for tok in tokens:
        cand = [*cur, tok]
        w_px, _, _ = _draw_spaced_text_width(probe_draw, cand, font, letter_spacing)
        next_chars = cur_chars + len(tok) + (1 if cur else 0)
        if cur and (len(cand) > word_limit or next_chars > char_limit or w_px > max_pixel_width):
            lines.append(cur)
            cur = [tok]
            cur_chars = len(tok)
        else:
            cur = cand
            cur_chars = next_chars
    if cur:
        lines.append(cur)
    if len(lines) > 1 and len(lines[-1]) == 1 and len(lines[-2]) >= 3:
        tail = [lines[-2][-1], *lines[-1]]
        width, _, _ = _draw_spaced_text_width(probe_draw, tail, font, letter_spacing)
        if len(" ".join(tail)) <= char_limit and width <= max_pixel_width:
            lines[-2].pop()
            lines[-1] = tail
    if len(lines) == 2:
        # Minimize the longer line and avoid a one-word orphan where possible.
        options = []
        for i in range(1, len(tokens)):
            pair = [tokens[:i], tokens[i:]]
            widths = [_draw_spaced_text_width(probe_draw, row, font, letter_spacing)[0] for row in pair]
            if max(widths) <= max_pixel_width and all(len(r) <= word_limit and len(" ".join(r)) <= char_limit for r in pair):
                options.append((abs(widths[1]-widths[0]) + (50 if min(map(len, pair)) == 1 else 0), pair))
        if options:
            return min(options, key=lambda x: x[0])[1]
    return lines


def _make_linear_gradient(
    width: int,
    height: int,
    start_hex: str,
    end_hex: str,
    angle_deg: float,
) -> Image.Image:
    c0 = np.array(parse_hex_rgba(start_hex), dtype=np.float32)
    c1 = np.array(parse_hex_rgba(end_hex), dtype=np.float32)
    rad = math.radians(angle_deg)
    vx, vy = math.cos(rad), math.sin(rad)
    xs = np.linspace(-0.5, 0.5, max(2, width), dtype=np.float32)[None, :]
    ys = np.linspace(-0.5, 0.5, max(2, height), dtype=np.float32)[:, None]
    proj = xs * vx + ys * vy
    t = np.clip((proj - proj.min()) / max(1e-5, proj.max() - proj.min()), 0.0, 1.0)[..., None]
    rgba = np.clip((1.0 - t) * c0 + t * c1, 0, 255).astype(np.uint8)
    return Image.fromarray(rgba, mode="RGBA")


def render_caption_strip_png(
    output_path: Path,
    canvas_w: int,
    strip_h: int,
    lines_tokens: list[list[str]],
    emphasized_global_indices: set[int],
    style: CaptionOverlaySpec,
    anim_progress: float = 1.0,
    underline_progress: float = 1.0,
    cue_color_override: str | None = None,
    word_overrides: list[CaptionWord | None] | None = None,
    word_local_phases: list[float] | None = None,
    active_word_global_idx: int | None = None,
) -> Path:
    """Render one transparent RGBA caption strip image with per-word styling, keyframes, bloom, shadow & bubble."""
    eff_scale = max(0.5, min(2.0, float(style.scale)))
    font_size = max(14, round(style.font_size_px * eff_scale))
    base_font = load_caption_font(style.font_name, style.font_weight, font_size)

    # Entrance animation progress (opacity, slide, bounce, pop)
    p = _ease(anim_progress, style.easing)
    extra_y_offset = 0.0
    extra_alpha = 1.0
    anim_scale = 1.0
    if anim_progress < 1.0:
        if style.animation_style == "slide":
            extra_y_offset = (1.0 - p) * max(14.0, font_size * 0.40)
            extra_alpha = min(1.0, 0.35 + 0.65 * p)
        elif style.animation_style == "bounce":
            anim_scale = max(0.78, 0.86 + 0.14 * p)
            extra_y_offset = (1.0 - p) * 12.0
        elif style.animation_style == "pop":
            anim_scale = 1.0 + 0.07 * math.sin(min(1.0, anim_progress) * math.pi)
        elif style.animation_style == "fade":
            extra_alpha = min(1.0, .28 + .72 * p)

    canvas = Image.new("RGBA", (canvas_w, strip_h), (0, 0, 0, 0))
    probe_draw = ImageDraw.Draw(canvas)
    bbox = base_font.getbbox("Hg")
    glyph_h = max(font_size, (bbox[3] - bbox[1]) if bbox else font_size)
    line_step = round(glyph_h * float(style.line_height))
    total_text_h = line_step * max(1, len(lines_tokens))

    margin_lr = max(round(canvas_w * 0.06), round(canvas_w * style.margin_horizontal_norm))
    anchor_x = max(margin_lr, min(canvas_w - margin_lr, round(canvas_w * style.position_x_norm)))
    center_y = strip_h // 2 + round(extra_y_offset)

    # Resolve per-token fonts, opacities, colors, keyframes
    flat_word_meta: list[tuple[ImageFont.FreeTypeFont | ImageFont.ImageFont, float, float, str | None, bool, bool]] = []
    g_idx = 0
    for line_toks in lines_tokens:
        for _tok in line_toks:
            w_obj = word_overrides[g_idx] if (word_overrides and g_idx < len(word_overrides)) else None
            w_phase = word_local_phases[g_idx] if (word_local_phases and g_idx < len(word_local_phases)) else 1.0
            kf_op, kf_sc, kf_y = (
                _eval_word_keyframes(w_obj.keyframes, w_phase)
                if (w_obj and w_obj.keyframes)
                else (1.0, 1.0, 0.0)
            )
            w_motion_op = 1.0
            w_motion_sc = 1.0
            w_motion_y = 0.0
            if w_obj and w_obj.motion_effect and w_obj.motion_effect != "none" and w_phase < 1.0:
                mp = _ease(min(1.0, w_phase / 0.35), style.easing)
                if w_obj.motion_effect == "pop":
                    w_motion_sc = 1.0 + 0.12 * math.sin(mp * math.pi)
                elif w_obj.motion_effect == "fade":
                    w_motion_op = mp
                elif w_obj.motion_effect == "slide":
                    w_motion_y = (1.0 - mp) * 18.0
                    w_motion_op = mp
                elif w_obj.motion_effect == "bounce":
                    w_motion_sc = 0.84 + 0.16 * mp
                    w_motion_y = (1.0 - mp) * 12.0

            pop_extra = 1.0
            if (
                active_word_global_idx == g_idx
                and style.active_pop_percent > 0
                and resolve_highlight_mode(style) in ("active_color", "active_pop", "karaoke")
            ):
                pop_extra = 1.0 + (style.active_pop_percent / 100.0)

            hero = g_idx in emphasized_global_indices and resolve_highlight_mode(style) == "keyword"
            if hero and not (w_obj and (w_obj.font_size_scale or w_obj.emphasis is False)):
                pop_extra = 1.22 if style.animation_style == "keyword-emphasis" else 1.15
            sz_scale = (float(w_obj.font_size_scale) if (w_obj and w_obj.font_size_scale) else 1.0) * kf_sc * w_motion_sc * pop_extra
            w_font = (
                base_font
                if abs(sz_scale - 1.0) < 0.02
                else load_caption_font(style.font_name, style.font_weight, max(12, round(font_size * sz_scale)))
            )
            if hero and style.animation_style == "keyword-emphasis":
                w_font = load_caption_font("Arial Black", "bold", round(font_size*sz_scale))
            elif hero and style.preset_id == "editorial-gradient" and Path("C:/Windows/Fonts/arialbi.ttf").is_file():
                w_font = ImageFont.truetype("C:/Windows/Fonts/arialbi.ttf", round(font_size*sz_scale))
            w_opacity = (float(w_obj.opacity) if (w_obj and w_obj.opacity is not None) else 1.0) * kf_op * w_motion_op
            w_color = str(w_obj.color) if (w_obj and w_obj.color) else None
            w_emph = (
                bool(w_obj.emphasis)
                if (w_obj and w_obj.emphasis is not None)
                else (g_idx in emphasized_global_indices)
            )
            w_under = bool(w_obj.underline) if (w_obj and w_obj.underline is not None) else False
            flat_word_meta.append((w_font, max(0.0, min(1.0, w_opacity)), kf_y + w_motion_y, w_color, w_emph, w_under))
            g_idx += 1

    # Measure line widths with exact per-word fonts
    measured_lines: list[tuple[list[str], float, list[float], float, int]] = []
    max_line_w = 0.0
    cursor_meta = 0
    for line_toks in lines_tokens:
        line_fonts = [flat_word_meta[cursor_meta + i][0] for i in range(len(line_toks))]
        lw, ws, spw = _measure_mixed_tokens(probe_draw, line_toks, line_fonts, base_font, style.letter_spacing_px)
        measured_lines.append((line_toks, lw, ws, spw, cursor_meta))
        max_line_w = max(max_line_w, lw)
        cursor_meta += len(line_toks)

    # Reserve space for both shadow and rotation. Reflow at a smaller point
    # size before drawing so a long token or manual size override cannot crop.
    inset = 2 * (max(8, style.box.padding_px if style.box.enabled else 0) + style.outline_width_px)
    available = max(32, canvas_w - 2 * margin_lr - inset)
    ratio = min(available / max(1, max_line_w * anim_scale), (strip_h-24)/max(1, total_text_h))
    if ratio < .995 and font_size > 16:
        smaller = style.model_copy(update={"scale": 1.0, "font_size_px": max(16, int(font_size * ratio * .98))})
        return render_caption_strip_png(output_path, canvas_w, strip_h, lines_tokens,
            emphasized_global_indices, smaller, anim_progress, underline_progress, cue_color_override,
            word_overrides, word_local_phases, active_word_global_idx)
    start_y = center_y - total_text_h // 2
    if style.alignment == "left":
        block_x0 = max(margin_lr, anchor_x - round(max_line_w / 2))
    elif style.alignment == "right":
        block_x0 = min(canvas_w - margin_lr - round(max_line_w), anchor_x - round(max_line_w / 2))
    else:
        block_x0 = anchor_x - round(max_line_w / 2)
    block_x0 = max(margin_lr, min(canvas_w - margin_lr - round(max_line_w), block_x0))

    # 1. Optional Speech Bubble / Rounded Pill Card
    if style.box.enabled and max_line_w > 0:
        pad_x = max(8, style.box.padding_px)
        pad_y = max(6, round(style.box.padding_px * 0.72))
        rx0 = max(4, block_x0 - pad_x)
        ry0 = max(4, start_y - pad_y)
        rx1 = min(canvas_w - 4, block_x0 + round(max_line_w) + pad_x)
        ry1 = min(strip_h - 4, start_y + total_text_h + pad_y)
        box_rgba = parse_hex_rgba(style.box.color, style.box.opacity * style.opacity * extra_alpha)
        b_draw = ImageDraw.Draw(canvas)
        b_draw.rounded_rectangle(
            [(rx0, ry0), (rx1, ry1)],
            radius=min(style.box.border_radius_px, max(2, (ry1 - ry0) // 2)),
            fill=box_rgba,
            outline=parse_hex_rgba(style.box.border_color, style.opacity * extra_alpha)
            if style.box.border_width_px > 0
            else None,
            width=style.box.border_width_px,
        )

    # Build pure glyph alpha masks (base glyphs, emphasized glyphs, outline stroke mask, custom color tokens)
    base_mask = Image.new("L", (canvas_w, strip_h), 0)
    emph_mask = Image.new("L", (canvas_w, strip_h), 0)
    stroke_mask = Image.new("L", (canvas_w, strip_h), 0)
    custom_color_masks: dict[str, Image.Image] = {}
    bm_draw = ImageDraw.Draw(base_mask)
    em_draw = ImageDraw.Draw(emph_mask)
    sm_draw = ImageDraw.Draw(stroke_mask)

    outline_w = max(0, int(style.outline_width_px))
    underline_spans: list[tuple[int, int, int]] = []
    hl_mode = resolve_highlight_mode(style)

    for li, (line_toks, lw, ws, spw, meta_offset) in enumerate(measured_lines):
        ly = start_y + li * line_step
        baseline_y = ly + getattr(base_font, "size", font_size)
        if style.alignment == "left":
            lx = float(block_x0)
        elif style.alignment == "right":
            lx = float(block_x0 + (max_line_w - lw))
        else:
            lx = float(block_x0 + (max_line_w - lw) / 2.0)
        x_cur = lx
        line_start_x = round(lx)
        for ti, tok in enumerate(line_toks):
            w_font, w_op, w_oy, w_col, is_emph, w_under = flat_word_meta[meta_offset + ti]
            alpha_val = max(0, min(255, round(255 * w_op)))
            wy_base = baseline_y + w_oy
            if outline_w > 0 and alpha_val > 0:
                _draw_text_with_spacing(
                    sm_draw, x_cur, wy_base, tok, w_font, alpha_val, style.letter_spacing_px,
                    stroke_width=outline_w, stroke_fill=alpha_val,
                )
            if w_col:
                c_mask = custom_color_masks.get(w_col)
                if c_mask is None:
                    c_mask = Image.new("L", (canvas_w, strip_h), 0)
                    custom_color_masks[w_col] = c_mask
                _draw_text_with_spacing(
                    ImageDraw.Draw(c_mask), x_cur, wy_base, tok, w_font, alpha_val, style.letter_spacing_px
                )
            else:
                _draw_text_with_spacing(
                    em_draw if is_emph and hl_mode != "karaoke" else bm_draw,
                    x_cur,
                    wy_base,
                    tok,
                    w_font,
                    alpha_val,
                    style.letter_spacing_px,
                )
            if hl_mode == "karaoke" and word_local_phases and not w_col:
                # Bound each fill to its own line so lower rows cannot erase upper highlights.
                mask = Image.new("L", base_mask.size)
                _draw_text_with_spacing(ImageDraw.Draw(mask), x_cur, wy_base, tok, w_font, alpha_val, style.letter_spacing_px)
                cut = round(x_cur + ws[ti]*word_local_phases[meta_offset+ti])
                if cut > 0:
                    region = (0, 0, min(cut, canvas_w), strip_h)
                    emph_mask.paste(ImageChops.lighter(emph_mask.crop(region), mask.crop(region)), region)
            if w_under or (is_emph and hl_mode in ("active_color", "active_pop", "karaoke")):
                underline_spans.append((round(x_cur), round(x_cur + ws[ti]), round(ly + glyph_h + 8 + w_oy)))
            x_cur += ws[ti] + spw
        if hl_mode not in ("active_color", "active_pop", "karaoke") and style.underline.enabled:
            underline_spans.append((line_start_x, round(lx + lw), ly + glyph_h + 8))

    union_fill_mask = ImageChops.lighter(base_mask, emph_mask)
    for cm in custom_color_masks.values():
        union_fill_mask = ImageChops.lighter(union_fill_mask, cm)
    union_full_mask = ImageChops.lighter(stroke_mask, union_fill_mask)

    # 2. Controlled Drop / Contact Shadow Layer
    if style.shadow.enabled and style.shadow.opacity > 0.01:
        sh_alpha = union_full_mask.copy()
        if style.shadow.spread_px > 0:
            k_sz = max(3, int(style.shadow.spread_px) * 2 + 1)
            sh_alpha = sh_alpha.filter(ImageFilter.MaxFilter(size=k_sz))
        if style.shadow.blur_radius > 0:
            sh_alpha = sh_alpha.filter(ImageFilter.GaussianBlur(radius=float(style.shadow.blur_radius)))
        sh_shifted = ImageChops.offset(sh_alpha, int(style.shadow.offset_x), int(style.shadow.offset_y))
        sh_rgba = parse_hex_rgba(style.shadow.color, style.shadow.opacity * style.opacity * extra_alpha)
        sh_layer = Image.new("RGBA", (canvas_w, strip_h), (sh_rgba[0], sh_rgba[1], sh_rgba[2], 0))
        scaled_a = (np.asarray(sh_shifted, dtype=np.float32) * (sh_rgba[3] / 255.0)).astype(np.uint8)
        sh_layer.putalpha(Image.fromarray(scaled_a, mode="L"))
        canvas = Image.alpha_composite(canvas, sh_layer)

    # 3. Outer Glow & Multi-Layer Bloom (clean inner tight core + wide halo)
    if style.glow.enabled and style.glow.intensity > 0.01 and style.glow.radius_px > 0:
        layers = max(1, min(3, int(style.glow.bloom_layers)))
        falloff_scale = 0.65 if style.glow.falloff == "tight" else (1.3 if style.glow.falloff == "bloom" else 1.0)
        glow_base = parse_hex_rgba(style.glow.color)
        for bi in range(layers):
            rad = max(1.0, float(style.glow.radius_px) * falloff_scale * ((bi + 1) / layers))
            if style.preset_id in {"white-bloom", "neon-cyan"}:
                rad = style.glow.radius_px * (.85 if bi == 0 else 2.1)
            g_mask = union_fill_mask.filter(ImageFilter.GaussianBlur(radius=rad))
            layer_alpha_gain = min(0.85, (style.glow.intensity / layers) * 0.72) * style.opacity * extra_alpha
            if style.preset_id in {"white-bloom", "neon-cyan"}:
                layer_alpha_gain = style.glow.intensity * (1.15 if bi == 0 else .73) * style.opacity * extra_alpha
            g_a = np.clip(np.asarray(g_mask, dtype=np.float32) * layer_alpha_gain, 0, 255).astype(np.uint8)
            g_img = Image.new("RGBA", (canvas_w, strip_h), (glow_base[0], glow_base[1], glow_base[2], 0))
            g_img.putalpha(Image.fromarray(g_a, mode="L"))
            canvas = Image.alpha_composite(canvas, g_img)

    # 4. Crisp Outer Outline Stroke
    if outline_w > 0:
        ol_rgba = parse_hex_rgba(style.outline_color, style.opacity * extra_alpha)
        ol_img = Image.new("RGBA", (canvas_w, strip_h), ol_rgba)
        ol_alpha = Image.fromarray(
            (np.asarray(stroke_mask, dtype=np.float32) * (ol_rgba[3] / 255.0)).astype(np.uint8), mode="L"
        )
        ol_img.putalpha(ol_alpha)
        canvas = Image.alpha_composite(canvas, ol_img)

    # 5. Primary Text Fill (Linear Gradient or Solid) + Emphasized / Active Word + Per-Word Custom Colors
    fill_hex = cue_color_override or style.primary_color
    if style.gradient.enabled:
        bounds = union_fill_mask.getbbox()
        grad_img = Image.new("RGBA", (canvas_w, strip_h))
        if bounds:
            left, top, right, bottom = bounds
            gradient = _make_linear_gradient(
                right - left, bottom - top, style.gradient.start_color,
                style.gradient.end_color, style.gradient.angle_deg,
            )
            grad_img.paste(gradient, (left, top))
        b_alpha = Image.fromarray(
            (np.asarray(base_mask, dtype=np.float32) * (style.opacity * extra_alpha)).astype(np.uint8), mode="L"
        )
        grad_img.putalpha(b_alpha)
        canvas = Image.alpha_composite(canvas, grad_img)
    else:
        p_rgba = parse_hex_rgba(fill_hex, style.opacity * extra_alpha)
        p_img = Image.new("RGBA", (canvas_w, strip_h), p_rgba)
        p_img.putalpha(
            Image.fromarray(
                (np.asarray(base_mask, dtype=np.float32) * (p_rgba[3] / 255.0)).astype(np.uint8), mode="L"
            )
        )
        canvas = Image.alpha_composite(canvas, p_img)

    h_rgba = parse_hex_rgba(style.highlight_color, style.opacity * extra_alpha)
    h_img = Image.new("RGBA", (canvas_w, strip_h), h_rgba)
    h_img.putalpha(
        Image.fromarray(
            (np.asarray(emph_mask, dtype=np.float32) * (h_rgba[3] / 255.0)).astype(np.uint8), mode="L"
        )
    )
    canvas = Image.alpha_composite(canvas, h_img)

    for c_hex, c_mask in custom_color_masks.items():
        c_rgba = parse_hex_rgba(c_hex, style.opacity * extra_alpha)
        c_img = Image.new("RGBA", (canvas_w, strip_h), c_rgba)
        c_img.putalpha(
            Image.fromarray(
                (np.asarray(c_mask, dtype=np.float32) * (c_rgba[3] / 255.0)).astype(np.uint8), mode="L"
            )
        )
        canvas = Image.alpha_composite(canvas, c_img)

    # 6. Optional Inner Outline or Inner Glow accent along core border
    inner_glow = style.glow.enabled and style.glow.inner_glow
    if style.inner_outline_width_px > 0 or inner_glow:
        eroded = union_fill_mask.filter(ImageFilter.MinFilter(size=max(3, style.inner_outline_width_px * 2 + 1)))
        inner_ring = ImageChops.subtract(union_fill_mask, eroded)
        color = style.inner_outline_color if style.inner_outline_width_px else style.glow.color
        gain = 0.85 if style.inner_outline_width_px else min(0.35, style.glow.intensity)
        in_rgba = parse_hex_rgba(color, style.opacity * extra_alpha * gain)
        in_img = Image.new("RGBA", (canvas_w, strip_h), in_rgba)
        in_img.putalpha(
            Image.fromarray(
                (np.asarray(inner_ring, dtype=np.float32) * (in_rgba[3] / 255.0)).astype(np.uint8), mode="L"
            )
        )
        canvas = Image.alpha_composite(canvas, in_img)

    # 7. Optional Underline / Animated Underline Bar (cue-level or per-word underline)
    has_word_underlines = any(meta[5] for meta in flat_word_meta)
    if (style.underline.enabled or has_word_underlines) and underline_spans:
        u_draw = ImageDraw.Draw(canvas)
        u_rgba = parse_hex_rgba(style.underline.color, style.opacity * extra_alpha)
        sweep = _ease(underline_progress, style.easing) if style.underline.animated else 1.0
        th = max(2, int(style.underline.thickness_px))
        for ux0, ux1, uy in underline_spans:
            span_w = round((ux1 - ux0) * sweep)
            if span_w <= 0:
                continue
            uy_clamped = min(strip_h - th - 4, uy)
            u_draw.rounded_rectangle([(ux0, uy_clamped), (ux0 + span_w, uy_clamped + th)], radius=th // 2, fill=u_rgba)

    # 8. Optional Z-Rotation & Scale Pop
    if abs(style.rotation_deg) > 0.2:
        canvas = canvas.rotate(-float(style.rotation_deg), resample=Image.Resampling.BICUBIC, expand=False)
    if abs(anim_scale - 1.0) > 0.015:
        sw = even_int(canvas_w * anim_scale, minimum=64)
        sh = even_int(strip_h * anim_scale, minimum=32)
        scaled = canvas.resize((sw, sh), Image.Resampling.LANCZOS)
        out_canvas = Image.new("RGBA", (canvas_w, strip_h), (0, 0, 0, 0))
        ox = (canvas_w - sw) // 2
        oy = (strip_h - sh) // 2
        out_canvas.paste(scaled, (ox, oy))
        canvas = out_canvas

    canvas.save(output_path, format="PNG")
    return output_path


@dataclass(frozen=True)
class AdvancedCaptionPlan:
    concat_manifest_path: Path
    overlay_y: int
    strip_height: int
    temp_files: list[Path]


def compile_advanced_caption_overlays(
    cues: list[CaptionCue],
    style: CaptionOverlaySpec,
    canvas_w: int,
    canvas_h: int,
    clip_start_seconds: float,
    clip_duration_seconds: float,
    cue_time_base: CueTimeBase,
    work_dir: Path,
    fps: int = 30,
) -> AdvancedCaptionPlan | None:
    """Compile RGBA caption strips + FFmpeg ffconcat manifest over active clip timeline."""
    cap_dir = work_dir / "adv_captions"
    cap_dir.mkdir(parents=True, exist_ok=True)
    strip_h = even_int(min(canvas_h, max(360, round(style.font_size_px * 5.0))), minimum=280)
    raw_center_y = round_half_to_even(canvas_h * style.vertical_pos_norm)
    overlay_y = max(round(canvas_h * 0.04), min(canvas_h - strip_h - round(canvas_h * 0.04), raw_center_y - strip_h // 2))

    blank_path = cap_dir / "blank.png"
    Image.new("RGBA", (canvas_w, strip_h), (0, 0, 0, 0)).save(blank_path, format="PNG")
    temp_files: list[Path] = [blank_path]

    offset = clip_start_seconds if cue_time_base == "source" else 0.0
    max_pixel_w = canvas_w * (1.0 - 2.0 * max(0.06, style.margin_horizontal_norm))

    segments: list[tuple[float, float, Path]] = []
    frame_counter = 0

    for cue in cues:
        cue_style = apply_caption_preset(cue.preset_id, base=style) if cue.preset_id else style
        rel_s = max(0.0, cue.start_seconds - offset)
        rel_e = min(clip_duration_seconds, cue.end_seconds - offset)
        if rel_e <= rel_s:
            continue

        mode = resolve_highlight_mode(cue_style)
        font_sz = max(14, round(cue_style.font_size_px * cue_style.scale))
        font = load_caption_font(cue_style.font_name, cue_style.font_weight, font_sz)

        tokens = [_format_token(tok, cue_style) for tok in cue.text.split()]
        tokens = [t for t in tokens if t]
        if not tokens:
            continue

        words: list[tuple[float, float]] = []
        aligned_word_objs: list[CaptionWord | None] = []
        word_index = 0
        for token in tokens:
            if word_index < len(cue.words) and _format_token(cue.words[word_index].word, cue_style) == token:
                word = cue.words[word_index]
                words.append((max(rel_s, word.start_seconds - offset), min(rel_e, word.end_seconds - offset)))
                aligned_word_objs.append(word)
                word_index += 1
            else:
                words.append((0.0, 0.0))
                aligned_word_objs.append(None)

        paginate = cue_style.max_words_per_line == 1 and len(tokens) > 1 and all(
            end > start for start, end in words
        )
        words_per_line = 4 if cue_style.max_words_per_line == 1 and not paginate else cue_style.max_words_per_line
        lines = _wrap_tokens_measured(
            tokens, font, words_per_line, cue_style.max_chars_per_cue,
            max_pixel_w, cue_style.letter_spacing_px,
        )
        static_emphasis = set(cue.emphasis_words) or (
            _pick_keyword_indices(tokens) if mode == "keyword" else set()
        )
        ranges = sorted(enumerate(words), key=lambda item: (item[1][0], item[0]))
        has_word_motion = any(
            w is not None and ((w.motion_effect and w.motion_effect != "none") or bool(w.keyframes))
            for w in aligned_word_objs
        )
        motion = cue_style.animation_style in ("slide", "bounce", "fade", "pop") or has_word_motion
        cache: dict[tuple, Path] = {}
        for frame in range(math.ceil(rel_s * fps), math.ceil(rel_e * fps)):
            t = frame / fps
            active = next(((idx, start, end) for idx, (start, end) in reversed(ranges)
                           if start <= t < end), None)
            if paginate and active is None:
                continue
            page = active[0] if paginate else None
            frame_lines = [[tokens[page]]] if page is not None else lines
            frame_word_overrides = (
                [aligned_word_objs[page]] if page is not None else aligned_word_objs
            )
            emphasis = set(static_emphasis)
            if active and mode in ("active_color", "active_pop", "karaoke"):
                emphasis.add(active[0])
            if page is not None:
                emphasis = {0} if page in emphasis else set()
            start, end = active[1:] if paginate else (rel_s, rel_e)
            window = min(0.14, (end - start) * 0.35)
            phase = round(min(1.0, (t - start + 0.5 / fps) / window,
                              (end - t) / min(window, 0.12)), 4) if motion else 1.0
            sweep = 1.0
            if active and cue_style.underline.enabled and cue_style.underline.animated:
                sweep = round(min(1.0, (t - active[1] + 0.5 / fps) / 0.14), 4)

            word_phases: list[float] = []
            for wi, (ws, we) in enumerate(words):
                if page is not None and wi != page:
                    continue
                if we > ws:
                    wp = max(0.0, min(1.0, (t - ws) / max(0.04, we - ws)))
                else:
                    wp = phase
                word_phases.append(round(wp, 3))

            active_local = 0 if page is not None else (active[0] if active else None)
            key = (page, active_local, tuple(sorted(emphasis)), phase, sweep, tuple(word_phases) if has_word_motion or mode == "karaoke" else ())
            if key not in cache:
                png = cap_dir / f"cap_{frame_counter:04d}.png"
                frame_counter += 1
                render_caption_strip_png(
                    png,
                    canvas_w,
                    strip_h,
                    frame_lines,
                    emphasis,
                    cue_style,
                    anim_progress=phase,
                    underline_progress=sweep,
                    cue_color_override=cue.color_override,
                    word_overrides=frame_word_overrides,
                    word_local_phases=word_phases,
                    active_word_global_idx=active_local,
                )
                cache[key] = png
                temp_files.append(png)
            png = cache[key]
            if segments and segments[-1][2] == png and segments[-1][1] == t:
                segments[-1] = (segments[-1][0], (frame + 1) / fps, png)
            else:
                segments.append((t, (frame + 1) / fps, png))

    if not segments:
        return None

    segments.sort(key=lambda item: item[0])

    def file_entry(path: Path) -> str:
        url = "file:" + path.resolve().as_posix()
        escaped = url.replace("'", "'\\''")
        return f"file '{escaped}'\noption framerate {fps}"

    manifest_lines = ["ffconcat version 1.0"]
    cursor = 0.0
    last_file = blank_path
    for seg_s, seg_e, png_path in segments:
        if seg_s > cursor + 0.000001:
            manifest_lines.append(file_entry(blank_path))
            manifest_lines.append(f"duration {seg_s - cursor:.6f}")
            cursor = seg_s
        eff_s = max(cursor, seg_s)
        dur = seg_e - eff_s
        if dur <= 0.000001:
            continue
        manifest_lines.append(file_entry(png_path))
        manifest_lines.append(f"duration {dur:.6f}")
        cursor = eff_s + dur
        last_file = png_path

    if cursor < clip_duration_seconds - 0.000001:
        manifest_lines.append(file_entry(blank_path))
        manifest_lines.append(f"duration {clip_duration_seconds - cursor:.6f}")
        last_file = blank_path

    manifest_lines.append(file_entry(last_file))

    manifest_path = cap_dir / "captions.ffconcat"
    manifest_path.write_text("\n".join(manifest_lines) + "\n", encoding="utf-8")
    temp_files.append(manifest_path)

    return AdvancedCaptionPlan(
        concat_manifest_path=manifest_path,
        overlay_y=overlay_y,
        strip_height=strip_h,
        temp_files=temp_files,
    )
