"""Pillow-based crisp RGBA masks, facecam borders, and creator credit panel assets."""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

from osc_contracts import CreditPanelSpec


def parse_hex_rgba(hex_color: str, extra_opacity: float = 1.0) -> tuple[int, int, int, int]:
    """Parse #RRGGBB or #RRGGBBAA into an (R, G, B, A) 0-255 tuple."""
    raw = hex_color.lstrip("#")
    r = int(raw[0:2], 16)
    g = int(raw[2:4], 16)
    b = int(raw[4:6], 16)
    a = int(raw[6:8], 16) if len(raw) == 8 else 255
    scaled_a = max(0, min(255, round(a * max(0.0, min(1.0, extra_opacity)))))
    return (r, g, b, scaled_a)


def round_half_to_even(value: float) -> int:
    """Round float to int using banker's half-to-even rounding (synced with TS roundHalfToEven)."""
    return int(round(value))


def even_int(value: float, minimum: int = 2) -> int:
    """Round a numeric value to the nearest positive even integer (yuv420p safe)."""
    rounded = max(minimum, round_half_to_even(value))
    return rounded if rounded % 2 == 0 else rounded + 1


def load_ui_font(size_px: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    """Load a crisp cross-platform sans-serif font, falling back to Pillow's built-in font."""
    candidates = [
        Path("C:/Windows/Fonts/segoeui.ttf"),
        Path("C:/Windows/Fonts/segoeuib.ttf"),
        Path("C:/Windows/Fonts/arial.ttf"),
        Path("C:/Windows/Fonts/arialbd.ttf"),
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"),
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
        Path("/System/Library/Fonts/Helvetica.ttc"),
    ]
    for font_path in candidates:
        if font_path.exists():
            try:
                return ImageFont.truetype(str(font_path), size=size_px)
            except OSError:
                continue
    return ImageFont.load_default(size=size_px)


def create_rounded_rect_mask_png(
    output_path: Path,
    width: int,
    height: int,
    radius_px: int,
) -> Path:
    """Create a grayscale alpha mask image (white inside rounded rect, black outside)."""
    scale = 2
    img = Image.new("L", (width * scale, height * scale), 0)
    draw = ImageDraw.Draw(img)
    r = max(0, min(radius_px * scale, min(width, height) * scale // 2))
    draw.rounded_rectangle(
        [(0, 0), (width * scale - 1, height * scale - 1)],
        radius=r,
        fill=255,
    )
    resized = img.resize((width, height), Image.Resampling.LANCZOS)
    resized.save(output_path, format="PNG")
    return output_path


def create_rounded_border_png(
    output_path: Path,
    width: int,
    height: int,
    border_width_px: int,
    radius_px: int,
    border_hex_color: str,
    opacity: float = 1.0,
) -> Path:
    """Create a transparent PNG containing only the crisp rounded border outline."""
    scale = 2
    img = Image.new("RGBA", (width * scale, height * scale), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    bw = max(1, border_width_px) * scale
    r = max(0, min(radius_px * scale, min(width, height) * scale // 2))
    rgba = parse_hex_rgba(border_hex_color, opacity)

    # Draw outer rounded border stroke inset neatly so corners remain sharp.
    draw.rounded_rectangle(
        [(0, 0), (width * scale - 1, height * scale - 1)],
        radius=r,
        outline=rgba,
        width=bw,
    )
    resized = img.resize((width, height), Image.Resampling.LANCZOS)
    resized.save(output_path, format="PNG")
    return output_path


def create_credit_panel_png(
    output_path: Path,
    width: int,
    height: int,
    credit: CreditPanelSpec,
) -> Path:
    """Render an optional creator credit badge PNG with accent bar and text."""
    scale = 2
    w_s = width * scale
    h_s = height * scale
    img = Image.new("RGBA", (w_s, h_s), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    bg_rgba = parse_hex_rgba(credit.background_color, credit.opacity)
    text_rgba = parse_hex_rgba(credit.text_color, credit.opacity)
    accent_rgba = parse_hex_rgba(credit.accent_color, credit.opacity)
    radius = max(0, min(credit.border_radius_px * scale, h_s // 2))

    draw.rounded_rectangle([(0, 0), (w_s - 1, h_s - 1)], radius=radius, fill=bg_rgba)

    # Accent pill on the left edge of the creator credit panel
    accent_pad = max(8, round(h_s * 0.18))
    accent_w = max(8, round(h_s * 0.10))
    draw.rounded_rectangle(
        [(accent_pad, accent_pad), (accent_pad + accent_w, h_s - accent_pad)],
        radius=accent_w // 2,
        fill=accent_rgba,
    )

    text_x = accent_pad + accent_w + max(12, round(h_s * 0.18))
    has_subtext = bool(credit.subtext and credit.subtext.strip())
    main_size = round(h_s * (0.34 if has_subtext else 0.44))
    main_font = load_ui_font(max(14, main_size))

    if has_subtext:
        sub_size = round(h_s * 0.24)
        sub_font = load_ui_font(max(12, sub_size))
        draw.text((text_x, round(h_s * 0.16)), credit.text, fill=text_rgba, font=main_font)
        sub_rgba = (text_rgba[0], text_rgba[1], text_rgba[2], round(text_rgba[3] * 0.80))
        draw.text((text_x, round(h_s * 0.56)), credit.subtext or "", fill=sub_rgba, font=sub_font)
    else:
        draw.text((text_x, round(h_s * 0.26)), credit.text, fill=text_rgba, font=main_font)

    resized = img.resize((width, height), Image.Resampling.LANCZOS)
    resized.save(output_path, format="PNG")
    return output_path


def create_card_shadow(output: Path, width: int, height: int, blur: int) -> int:
    margin = blur * 3
    size = (width + 2 * margin, height + 2 * margin)
    alpha = Image.new("L", size, 0)
    ImageDraw.Draw(alpha).rectangle((margin, margin, margin + width - 1, margin + height - 1), fill=204)
    shadow = Image.new("RGBA", size)
    shadow.putalpha(alpha.filter(ImageFilter.GaussianBlur(blur)))
    shadow.save(output)
    return margin