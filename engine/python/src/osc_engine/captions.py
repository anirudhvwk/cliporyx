"""Styled ASS subtitle generation, 6 built-in caption presets, sanitization, and structural validation.

Supports six data-driven caption presets + optional karaoke mode:
- clean: Clean White natural phrase lines with crisp outline and shadow.
- keyword-emphasis: selective accent highlight on high-salience keywords.
- active-word / highlight: word-by-word non-overlapping color spotlight.
- bold-editorial: bold uppercase editorial style with controlled active pop.
- soft-background: high-legibility ASS BorderStyle=3 translucent padded box.
- minimal-subtitle: clean compact lower-third normal-weight subtitle.
- karaoke: word-by-word ASS \\k fill transition.
"""

from __future__ import annotations

import copy
import re
from pathlib import Path
from typing import Any

from osc_contracts import CaptionBoxSpec, CaptionCue, CaptionHighlightMode, CaptionOverlaySpec, CueTimeBase

STOPWORDS = frozenset(
    {
        "a", "an", "and", "are", "as", "at", "be", "been", "but", "by", "can", "did", "do",
        "for", "from", "get", "got", "had", "has", "have", "he", "her", "here", "him", "his",
        "how", "i", "if", "in", "into", "is", "it", "its", "just", "me", "my", "no", "not",
        "now", "of", "on", "or", "our", "out", "she", "so", "that", "the", "their", "them",
        "then", "there", "these", "they", "this", "to", "too", "up", "us", "was", "we",
        "use", "doesnt", "any", "for", "was", "are", "were", "what", "when", "where", "which", "who", "will", "with", "you", "your",
        "hai", "haan", "hain", "ho", "ka", "ke", "ki", "ko", "kya", "mai", "main", "me",
        "mein", "na", "nahi", "ne", "par", "pe", "se", "to", "toh", "woh", "ye", "yeh",
    }
)

EMPHASIS_WORDS = frozenset(
    {
        "clutch", "ace", "insane", "crazy", "wild", "massive", "huge", "impossible",
        "unbelievable", "omg", "wtf", "bro", "win", "won", "dead", "down", "headshot",
        "reloading", "wait", "watch", "careful", "run", "go", "spike", "cleanup",
        "last", "standing", "boom", "busted", "police", "crash",
    }
)

MASK_WORDS = frozenset(
    {
        "fuck", "fucking", "fucked", "fucker", "motherfucker", "shit", "shitty", "bullshit",
        "bitch", "bitches", "pussy", "dick", "cock", "cunt", "nigga", "niggas", "nigger",
        "whore", "slut", "porn", "sex", "sexy", "ass", "asshole", "bastard", "boobs", "tits",
        "chutiya", "madarchod", "bhenchod", "behenchod", "bc", "mc", "gandu", "randi", "lund",
        "bsdk",
    }
)

CAPTION_PRESET_CATALOG: dict[str, dict[str, Any]] = {
    "clean": {
        "label": "Clean White",
        "fontName": "Arial",
        "fontSizePx": 58,
        "fontWeight": "bold",
        "primaryColor": "#FFFFFF",
        "highlightColor": "#FACC15",
        "outlineColor": "#000000",
        "outlineWidthPx": 4,
        "shadowDepthPx": 2,
        "verticalPosNorm": 0.72,
        "uppercase": False,
        "maxWordsPerLine": 5,
        "maxCharsPerCue": 28,
        "maxPauseSeconds": 0.65,
        "breakOnSentenceEnd": True,
        "cueHoldMs": 150,
        "activePopPercent": 0,
        "highlightMode": "none",
        "box": {"enabled": False, "color": "#0F172AE0", "opacity": 0.88, "paddingPx": 16},
        "animationStyle": "clean",
    },
    "keyword-emphasis": {
        "label": "Keyword Emphasis",
        "fontName": "Arial",
        "fontSizePx": 58,
        "fontWeight": "bold",
        "primaryColor": "#FFFFFF",
        "highlightColor": "#FACC15",
        "outlineColor": "#000000",
        "outlineWidthPx": 4,
        "shadowDepthPx": 2,
        "verticalPosNorm": 0.72,
        "uppercase": False,
        "maxWordsPerLine": 4,
        "maxCharsPerCue": 26,
        "maxPauseSeconds": 0.60,
        "breakOnSentenceEnd": True,
        "cueHoldMs": 150,
        "activePopPercent": 0,
        "highlightMode": "keyword",
        "box": {"enabled": False, "color": "#0F172AE0", "opacity": 0.88, "paddingPx": 16},
        "animationStyle": "keyword-emphasis",
    },
    "active-word": {
        "label": "Active Word Highlight",
        "fontName": "Arial",
        "fontSizePx": 58,
        "fontWeight": "bold",
        "primaryColor": "#FFFFFF",
        "highlightColor": "#FACC15",
        "outlineColor": "#000000",
        "outlineWidthPx": 4,
        "shadowDepthPx": 2,
        "verticalPosNorm": 0.72,
        "uppercase": False,
        "maxWordsPerLine": 4,
        "maxCharsPerCue": 24,
        "maxPauseSeconds": 0.60,
        "breakOnSentenceEnd": True,
        "cueHoldMs": 150,
        "activePopPercent": 0,
        "highlightMode": "active_color",
        "box": {"enabled": False, "color": "#0F172AE0", "opacity": 0.88, "paddingPx": 16},
        "animationStyle": "active-word",
    },
    "bold-editorial": {
        "label": "Bold Editorial",
        "fontName": "Impact",
        "fontSizePx": 74,
        "fontWeight": "bold",
        "primaryColor": "#FFFFFF",
        "highlightColor": "#FACC15",
        "outlineColor": "#000000",
        "outlineWidthPx": 6,
        "shadowDepthPx": 3,
        "verticalPosNorm": 0.70,
        "uppercase": True,
        "maxWordsPerLine": 3,
        "maxCharsPerCue": 18,
        "maxPauseSeconds": 0.50,
        "breakOnSentenceEnd": True,
        "cueHoldMs": 120,
        "activePopPercent": 6,
        "highlightMode": "active_color",
        "box": {"enabled": False, "color": "#0F172AE0", "opacity": 0.88, "paddingPx": 16},
        "animationStyle": "bold-editorial",
    },
    "soft-background": {
        "label": "Soft Background",
        "fontName": "Arial",
        "fontSizePx": 56,
        "fontWeight": "bold",
        "primaryColor": "#FFFFFF",
        "highlightColor": "#38BDF8",
        "outlineColor": "#0F172A",
        "outlineWidthPx": 14,
        "shadowDepthPx": 0,
        "verticalPosNorm": 0.74,
        "uppercase": False,
        "maxWordsPerLine": 4,
        "maxCharsPerCue": 24,
        "maxPauseSeconds": 0.60,
        "breakOnSentenceEnd": True,
        "cueHoldMs": 150,
        "activePopPercent": 0,
        "highlightMode": "active_color",
        "box": {"enabled": True, "color": "#0F172AE0", "opacity": 0.86, "paddingPx": 14},
        "animationStyle": "soft-background",
    },
    "minimal-subtitle": {
        "label": "Minimal Subtitle",
        "fontName": "Arial",
        "fontSizePx": 44,
        "fontWeight": "normal",
        "primaryColor": "#F8FAFC",
        "highlightColor": "#F8FAFC",
        "outlineColor": "#000000",
        "outlineWidthPx": 2,
        "shadowDepthPx": 1,
        "verticalPosNorm": 0.82,
        "uppercase": False,
        "maxWordsPerLine": 6,
        "maxCharsPerCue": 36,
        "maxPauseSeconds": 0.75,
        "breakOnSentenceEnd": True,
        "cueHoldMs": 180,
        "activePopPercent": 0,
        "highlightMode": "none",
        "box": {"enabled": False, "color": "#0F172AE0", "opacity": 0.88, "paddingPx": 12},
        "animationStyle": "minimal-subtitle",
    },
    "karaoke": {
        "label": "Karaoke Fill",
        "fontName": "Impact",
        "fontSizePx": 68,
        "fontWeight": "bold",
        "primaryColor": "#FFFFFF",
        "highlightColor": "#38BDF8",
        "outlineColor": "#000000",
        "outlineWidthPx": 5,
        "shadowDepthPx": 2,
        "verticalPosNorm": 0.72,
        "uppercase": True,
        "maxWordsPerLine": 4,
        "maxCharsPerCue": 24,
        "maxPauseSeconds": 0.60,
        "breakOnSentenceEnd": True,
        "cueHoldMs": 150,
        "activePopPercent": 0,
        "highlightMode": "karaoke",
        "box": {"enabled": False, "color": "#0F172AE0", "opacity": 0.88, "paddingPx": 16},
        "animationStyle": "karaoke",
    },
    # Phase 2.4 Pro Library (12 distinct presets — refined for Command 06 visual differentiation & 4:2:0 contrast)
    "editorial-clean-white": {
        "label": "Editorial Clean White",
        "presetId": "editorial-clean-white",
        "fontName": "Segoe UI",
        "fontWeight": "bold",
        "fontSizePx": 58,
        "uppercase": True,
        "primaryColor": "#FFFFFF",
        "outlineWidthPx": 0,
        "shadowDepthPx": 3,
        "shadow": {"enabled": True, "color": "#000000", "blurRadius": 3, "offsetX": 0, "offsetY": 3},
        "glow": {"enabled": False},
        "box": {"enabled": False},
        "animationStyle": "clean",
        "highlightMode": "none",
        "verticalPosNorm": 0.64,
        "maxWordsPerLine": 5,
        "maxCharsPerCue": 30,
    },
    "clean-pro": {
        "label": "Clean Pro",
        "presetId": "clean-pro",
        "fontName": "Segoe UI Semibold",
        "fontSizePx": 60,
        "fontWeight": "bold",
        "primaryColor": "#F8FAFC",
        "highlightColor": "#FDE047",
        "outlineColor": "#090D16",
        "outlineWidthPx": 3,
        "shadowDepthPx": 3,
        "letterSpacingPx": -0.6,
        "shadow": {"enabled": True, "color": "#000000", "offsetX": 0, "offsetY": 4, "blurRadius": 6, "spreadPx": 0, "opacity": 0.82},
        "glow": {"enabled": False, "color": "#FFFFFF", "radiusPx": 6, "intensity": 0.4, "falloff": "tight", "bloomLayers": 1, "innerGlow": False},
        "gradient": {"enabled": False, "startColor": "#FFFFFF", "endColor": "#E2E8F0", "angleDeg": 90.0},
        "underline": {"enabled": False, "animated": False, "color": "#38BDF8", "thicknessPx": 4},
        "verticalPosNorm": 0.75,
        "uppercase": False,
        "maxWordsPerLine": 4,
        "maxCharsPerCue": 28,
        "highlightMode": "active_color",
        "box": {"enabled": False, "color": "#0F172AE0", "opacity": 0.88, "paddingPx": 14, "borderRadiusPx": 12, "borderWidthPx": 0, "borderColor": "#FFFFFF"},
        "animationStyle": "clean",
    },
    "purple-active-word": {
        "label": "Purple Active Word",
        "presetId": "purple-active-word",
        "fontName": "Segoe UI Black",
        "fontSizePx": 76,
        "fontWeight": "bold",
        "primaryColor": "#FFFFFF",
        "highlightColor": "#C084FC",
        "outlineColor": "#05070B",
        "outlineWidthPx": 6,
        "shadowDepthPx": 4,
        "letterSpacingPx": -0.8,
        "shadow": {"enabled": True, "color": "#05070B", "offsetX": 0, "offsetY": 6, "blurRadius": 8, "spreadPx": 1, "opacity": 0.90},
        "glow": {"enabled": True, "color": "#9333EA", "radiusPx": 6, "intensity": 0.45, "falloff": "tight", "bloomLayers": 2, "innerGlow": False},
        "gradient": {"enabled": False, "startColor": "#FFFFFF", "endColor": "#C084FC", "angleDeg": 90.0},
        "underline": {"enabled": False, "animated": False, "color": "#A855F7", "thicknessPx": 4},
        "verticalPosNorm": 0.72,
        "uppercase": False,
        "maxWordsPerLine": 3,
        "maxCharsPerCue": 24,
        "activePopPercent": 8,
        "highlightMode": "active_color",
        "box": {"enabled": False, "color": "#0F172AE0", "opacity": 0.88, "paddingPx": 14, "borderRadiusPx": 12, "borderWidthPx": 0, "borderColor": "#FFFFFF"},
        "animationStyle": "active-word",
    },
    "single-word-bold": {
        "label": "Single Word Bold",
        "presetId": "single-word-bold",
        "fontName": "Arial Black",
        "fontSizePx": 92,
        "fontWeight": "bold",
        "primaryColor": "#FFFFFF",
        "highlightColor": "#FFE600",
        "outlineColor": "#000000",
        "outlineWidthPx": 6,
        "shadowDepthPx": 4,
        "shadow": {"enabled": True, "color": "#000000", "offsetX": 0, "offsetY": 6, "blurRadius": 8, "spreadPx": 1, "opacity": 0.90},
        "glow": {"enabled": False, "color": "#FACC15", "radiusPx": 8, "intensity": 0.45, "falloff": "tight", "bloomLayers": 1, "innerGlow": False},
        "gradient": {"enabled": False, "startColor": "#FFFFFF", "endColor": "#FACC15", "angleDeg": 90.0},
        "underline": {"enabled": False, "animated": False, "color": "#FACC15", "thicknessPx": 5},
        "verticalPosNorm": 0.70,
        "uppercase": True,
        "maxWordsPerLine": 1,
        "maxCharsPerCue": 16,
        "activePopPercent": 10,
        "highlightMode": "active_color",
        "easing": "spring",
        "box": {"enabled": False, "color": "#0F172AE0", "opacity": 0.88, "paddingPx": 14, "borderRadiusPx": 12, "borderWidthPx": 0, "borderColor": "#FFFFFF"},
        "animationStyle": "bounce",
    },
    "streamer-reaction": {
        "label": "Streamer Reaction",
        "presetId": "streamer-reaction",
        "fontName": "Impact",
        "fontSizePx": 84,
        "fontWeight": "bold",
        "primaryColor": "#FFFFFF",
        "highlightColor": "#FF8A00",
        "outlineColor": "#000000",
        "outlineWidthPx": 6,
        "shadowDepthPx": 4,
        "letterSpacingPx": 1.2,
        "rotationDeg": -2.0,
        "shadow": {"enabled": True, "color": "#000000", "offsetX": 2, "offsetY": 6, "blurRadius": 8, "spreadPx": 2, "opacity": 0.90},
        "glow": {"enabled": True, "color": "#F97316", "radiusPx": 8, "intensity": 0.52, "falloff": "tight", "bloomLayers": 2, "innerGlow": False},
        "gradient": {"enabled": False, "startColor": "#FFFFFF", "endColor": "#FB923C", "angleDeg": 90.0},
        "underline": {"enabled": False, "animated": False, "color": "#F97316", "thicknessPx": 5},
        "verticalPosNorm": 0.72,
        "uppercase": True,
        "maxWordsPerLine": 3,
        "maxCharsPerCue": 18,
        "activePopPercent": 5,
        "highlightMode": "active_color",
        "box": {"enabled": False, "color": "#0F172AE0", "opacity": 0.88, "paddingPx": 14, "borderRadiusPx": 12, "borderWidthPx": 0, "borderColor": "#FFFFFF"},
        "animationStyle": "pop",
    },
    "cinematic-gold": {
        "label": "Cinematic Gold",
        "presetId": "cinematic-gold",
        "fontName": "Segoe UI Black",
        "fontSizePx": 74,
        "fontWeight": "bold",
        "primaryColor": "#FFFBEB",
        "highlightColor": "#F59E0B",
        "outlineColor": "#140F07",
        "outlineWidthPx": 4,
        "shadowDepthPx": 3,
        "letterSpacingPx": 2.0,
        "shadow": {"enabled": True, "color": "#000000", "offsetX": 0, "offsetY": 5, "blurRadius": 10, "spreadPx": 1, "opacity": 0.88},
        "glow": {"enabled": True, "color": "#F59E0B", "radiusPx": 9, "intensity": 0.58, "falloff": "smooth", "bloomLayers": 2, "innerGlow": False},
        "gradient": {"enabled": True, "startColor": "#FFFBEB", "endColor": "#F59E0B", "angleDeg": 90.0},
        "underline": {"enabled": False, "animated": False, "color": "#F59E0B", "thicknessPx": 4},
        "verticalPosNorm": 0.66,
        "uppercase": True,
        "maxWordsPerLine": 4,
        "maxCharsPerCue": 30,
        "highlightMode": "none",
        "box": {"enabled": False, "color": "#0F172AE0", "opacity": 0.88, "paddingPx": 14, "borderRadiusPx": 12, "borderWidthPx": 0, "borderColor": "#FFFFFF"},
        "animationStyle": "fade",
    },
    "cinematic-purple": {
        "label": "Cinematic Purple",
        "presetId": "cinematic-purple",
        "fontName": "Trebuchet MS",
        "fontSizePx": 64,
        "fontWeight": "bold",
        "primaryColor": "#FAF5FF",
        "highlightColor": "#E879F9",
        "outlineColor": "#170F2E",
        "outlineWidthPx": 3,
        "shadowDepthPx": 3,
        "letterSpacingPx": 1.8,
        "shadow": {"enabled": True, "color": "#09090B", "offsetX": 0, "offsetY": 4, "blurRadius": 8, "spreadPx": 0, "opacity": 0.86},
        "glow": {"enabled": True, "color": "#A855F7", "radiusPx": 10, "intensity": 0.68, "falloff": "bloom", "bloomLayers": 2, "innerGlow": False},
        "gradient": {"enabled": True, "startColor": "#FAF5FF", "endColor": "#A855F7", "angleDeg": 90.0},
        "underline": {"enabled": False, "animated": False, "color": "#E879F9", "thicknessPx": 4},
        "verticalPosNorm": 0.64,
        "uppercase": False,
        "maxWordsPerLine": 4,
        "maxCharsPerCue": 30,
        "highlightMode": "none",
        "box": {"enabled": False, "color": "#0F172AE0", "opacity": 0.88, "paddingPx": 14, "borderRadiusPx": 12, "borderWidthPx": 0, "borderColor": "#FFFFFF"},
        "animationStyle": "fade",
    },
    "white-bloom": {
        "label": "White Bloom",
        "presetId": "white-bloom",
        "fontName": "Segoe UI Black",
        "fontSizePx": 70,
        "fontWeight": "bold",
        "primaryColor": "#FFFFFF",
        "highlightColor": "#E0F2FE",
        "outlineColor": "#05070C",
        "outlineWidthPx": 3,
        "shadowDepthPx": 2,
        "letterSpacingPx": 2.2,
        "shadow": {"enabled": True, "color": "#020617", "offsetX": 0, "offsetY": 4, "blurRadius": 8, "spreadPx": 1, "opacity": 0.82},
        "glow": {"enabled": True, "color": "#FFFFFF", "radiusPx": 12, "intensity": 0.72, "falloff": "bloom", "bloomLayers": 2, "innerGlow": False},
        "gradient": {"enabled": False, "startColor": "#FFFFFF", "endColor": "#E2E8F0", "angleDeg": 90.0},
        "underline": {"enabled": False, "animated": False, "color": "#FFFFFF", "thicknessPx": 4},
        "verticalPosNorm": 0.65,
        "uppercase": True,
        "maxWordsPerLine": 4,
        "maxCharsPerCue": 28,
        "highlightMode": "none",
        "box": {"enabled": False, "color": "#0F172AE0", "opacity": 0.88, "paddingPx": 14, "borderRadiusPx": 12, "borderWidthPx": 0, "borderColor": "#FFFFFF"},
        "animationStyle": "fade",
    },
    "neon-cyan": {
        "label": "Neon Cyan",
        "presetId": "neon-cyan",
        "fontName": "Segoe UI Black",
        "fontSizePx": 70,
        "fontWeight": "bold",
        "primaryColor": "#E0F2FE",
        "highlightColor": "#22D3EE",
        "outlineColor": "#042F2E",
        "outlineWidthPx": 4,
        "shadowDepthPx": 2,
        "letterSpacingPx": 0.8,
        "shadow": {"enabled": True, "color": "#042F2E", "offsetX": 0, "offsetY": 4, "blurRadius": 6, "spreadPx": 0, "opacity": 0.84},
        "glow": {"enabled": True, "color": "#06B6D4", "radiusPx": 11, "intensity": 0.78, "falloff": "bloom", "bloomLayers": 2, "innerGlow": True},
        "gradient": {"enabled": False, "startColor": "#ECFEFF", "endColor": "#06B6D4", "angleDeg": 90.0},
        "underline": {"enabled": False, "animated": False, "color": "#22D3EE", "thicknessPx": 4},
        "verticalPosNorm": 0.67,
        "uppercase": True,
        "maxWordsPerLine": 3,
        "maxCharsPerCue": 26,
        "highlightMode": "active_color",
        "box": {"enabled": False, "color": "#0F172AE0", "opacity": 0.88, "paddingPx": 14, "borderRadiusPx": 12, "borderWidthPx": 0, "borderColor": "#FFFFFF"},
        "animationStyle": "active-word",
    },
    "minimal-cinema": {
        "label": "Minimal Cinema",
        "presetId": "minimal-cinema",
        "fontName": "Georgia",
        "fontSizePx": 48,
        "fontWeight": "normal",
        "primaryColor": "#F1F5F9",
        "highlightColor": "#F8FAFC",
        "outlineColor": "#09090B",
        "outlineWidthPx": 2,
        "shadowDepthPx": 1,
        "letterSpacingPx": 2.4,
        "shadow": {"enabled": True, "color": "#000000", "offsetX": 0, "offsetY": 2, "blurRadius": 4, "spreadPx": 0, "opacity": 0.65},
        "glow": {"enabled": False, "color": "#FFFFFF", "radiusPx": 4, "intensity": 0.3, "falloff": "tight", "bloomLayers": 1, "innerGlow": False},
        "gradient": {"enabled": False, "startColor": "#F8FAFC", "endColor": "#CBD5E1", "angleDeg": 90.0},
        "underline": {"enabled": False, "animated": False, "color": "#F8FAFC", "thicknessPx": 3},
        "verticalPosNorm": 0.80,
        "uppercase": False,
        "maxWordsPerLine": 6,
        "maxCharsPerCue": 36,
        "highlightMode": "none",
        "opacity": 0.94,
        "box": {"enabled": False, "color": "#0F172AE0", "opacity": 0.88, "paddingPx": 12, "borderRadiusPx": 12, "borderWidthPx": 0, "borderColor": "#FFFFFF"},
        "animationStyle": "fade",
    },
    "editorial-gradient": {
        "label": "Editorial Gradient",
        "presetId": "editorial-gradient",
        "fontName": "Segoe UI Black",
        "fontSizePx": 74,
        "fontWeight": "bold",
        "primaryColor": "#FFFFFF",
        "highlightColor": "#F472B6",
        "outlineColor": "#090D16",
        "outlineWidthPx": 5,
        "shadowDepthPx": 3,
        "letterSpacingPx": -0.5,
        "shadow": {"enabled": True, "color": "#05070C", "offsetX": 0, "offsetY": 5, "blurRadius": 8, "spreadPx": 1, "opacity": 0.86},
        "glow": {"enabled": False, "color": "#38BDF8", "radiusPx": 8, "intensity": 0.45, "falloff": "smooth", "bloomLayers": 1, "innerGlow": False},
        "gradient": {"enabled": True, "startColor": "#93C5FD", "endColor": "#F472B6", "angleDeg": 45.0},
        "underline": {"enabled": False, "animated": False, "color": "#F472B6", "thicknessPx": 4},
        "verticalPosNorm": 0.68,
        "uppercase": False,
        "maxWordsPerLine": 4,
        "maxCharsPerCue": 28,
        "highlightMode": "keyword",
        "box": {"enabled": False, "color": "#0F172AE0", "opacity": 0.88, "paddingPx": 14, "borderRadiusPx": 12, "borderWidthPx": 0, "borderColor": "#FFFFFF"},
        "animationStyle": "slide",
    },
    "underline-emphasis": {
        "label": "Underline Emphasis",
        "presetId": "underline-emphasis",
        "fontName": "Segoe UI",
        "fontSizePx": 66,
        "fontWeight": "bold",
        "primaryColor": "#FFFFFF",
        "highlightColor": "#38BDF8",
        "outlineColor": "#09090B",
        "outlineWidthPx": 4,
        "shadowDepthPx": 2,
        "shadow": {"enabled": True, "color": "#000000", "offsetX": 0, "offsetY": 3, "blurRadius": 5, "spreadPx": 0, "opacity": 0.80},
        "glow": {"enabled": False, "color": "#38BDF8", "radiusPx": 8, "intensity": 0.5, "falloff": "tight", "bloomLayers": 1, "innerGlow": False},
        "gradient": {"enabled": False, "startColor": "#FFFFFF", "endColor": "#BAE6FD", "angleDeg": 90.0},
        "underline": {"enabled": True, "animated": True, "color": "#38BDF8", "thicknessPx": 5},
        "verticalPosNorm": 0.68,
        "uppercase": False,
        "maxWordsPerLine": 4,
        "maxCharsPerCue": 30,
        "highlightMode": "active_color",
        "box": {"enabled": False, "color": "#0F172AE0", "opacity": 0.88, "paddingPx": 14, "borderRadiusPx": 12, "borderWidthPx": 0, "borderColor": "#FFFFFF"},
        "animationStyle": "underline",
    },
    "speech-bubble": {
        "label": "Speech Bubble",
        "presetId": "speech-bubble",
        "fontName": "Segoe UI",
        "fontSizePx": 58,
        "fontWeight": "bold",
        "primaryColor": "#FFFFFF",
        "highlightColor": "#FACC15",
        "outlineColor": "#0F172A",
        "outlineWidthPx": 2,
        "shadowDepthPx": 0,
        "shadow": {"enabled": True, "color": "#000000", "offsetX": 0, "offsetY": 6, "blurRadius": 10, "spreadPx": 0, "opacity": 0.58},
        "glow": {"enabled": False, "color": "#A855F7", "radiusPx": 8, "intensity": 0.4, "falloff": "smooth", "bloomLayers": 1, "innerGlow": False},
        "gradient": {"enabled": False, "startColor": "#FFFFFF", "endColor": "#E2E8F0", "angleDeg": 90.0},
        "underline": {"enabled": False, "animated": False, "color": "#FACC15", "thicknessPx": 4},
        "verticalPosNorm": 0.71,
        "uppercase": False,
        "maxWordsPerLine": 4,
        "maxCharsPerCue": 29,
        "highlightMode": "active_color",
        "box": {"enabled": True, "color": "#1E293BEB", "opacity": 0.94, "paddingPx": 18, "borderRadiusPx": 24, "borderWidthPx": 2, "borderColor": "#A855F7"},
        "animationStyle": "soft-background",
    },
}

_SAFE_FONT_NAME_RE = re.compile(r"^[A-Za-z0-9 _.-]{1,64}$")
_OVERRIDE_BLOCK_RE = re.compile(r"\{[^}]*\}")


def apply_caption_preset(
    preset_key: str,
    base: CaptionOverlaySpec | None = None,
) -> CaptionOverlaySpec:
    """Return a resolved CaptionOverlaySpec matching a named preset in CAPTION_PRESET_CATALOG."""
    if preset_key not in CAPTION_PRESET_CATALOG:
        raise KeyError(f"Unknown caption preset '{preset_key}'")
    merged = CaptionOverlaySpec().model_dump(by_alias=True)
    if base:
        for key in ("enabled", "profanityFilter", "marginHorizontalNorm", "regionAnchor", "regionOffsetY",
                    "positionXNorm", "layerDepth", "scale", "opacity", "alignment"):
            merged[key] = base.model_dump(by_alias=True)[key]
    preset_fields = copy.deepcopy(CAPTION_PRESET_CATALOG[preset_key])
    preset_fields.pop("label", None)
    for k, v in preset_fields.items():
        if isinstance(v, dict) and isinstance(merged.get(k), dict):
            merged[k].update(v)
        else:
            merged[k] = v
    return CaptionOverlaySpec.model_validate(merged)


def get_caption_renderer_capabilities() -> dict[str, Any]:
    """Return honest runtime capabilities for caption rendering paths (strict 3D gating)."""
    from PIL import features

    return {
        "ffmpegAss": True,
        "advancedRgba": True,
        "pillowFreetype": bool(features.check("freetype2")),
        "pillowRaqm": bool(features.check("raqm")),
        "libassHarfbuzzShaping": True,
        "true3dRotationXY": False,
        "meshExtrusion": False,
        "perCharacterPhysics": False,
        "presetCount": len(CAPTION_PRESET_CATALOG),
    }


def _contains_complex_script(cues: list[CaptionCue]) -> bool:
    """Detect Devanagari / Arabic / Indic scripts where libass HarfBuzz shaping is required."""
    for cue in cues:
        for ch in cue.text:
            cp = ord(ch)
            if (0x0900 <= cp <= 0x0D7F) or (0x0600 <= cp <= 0x06FF):
                return True
    return False


def resolve_caption_vertical_pos(
    style: CaptionOverlaySpec,
    gameplay_dst_y_norm: float = 0.0,
    gameplay_dst_h_norm: float = 1.0,
) -> float:
    """Resolve persistent layout-relative vertical position (vertical center in [0.08, 0.92])."""
    anchor = style.region_anchor or "canvas"
    off = float(getattr(style, "region_offset_y", 0.0) or 0.0)
    if anchor == "gameplay":
        base = gameplay_dst_y_norm + gameplay_dst_h_norm * 0.78
        return max(0.08, min(0.92, round(base + off, 4)))
    if anchor == "lower-matte":
        gp_bottom = gameplay_dst_y_norm + gameplay_dst_h_norm
        if gp_bottom < 0.88:
            base = (gp_bottom + 0.94) * 0.5
        else:
            base = 0.82
        return max(0.08, min(0.92, round(base + off, 4)))
    if anchor == "safe-area":
        return max(0.12, min(0.84, round(0.76 + off, 4)))
    return max(0.06, min(0.94, round(float(style.vertical_pos_norm) + off, 4)))


def needs_advanced_caption_renderer(
    style: CaptionOverlaySpec,
    cues: list[CaptionCue] | None = None,
) -> bool:
    """Select advanced RGBA overlay path ONLY when requested typography/lighting exceeds ASS cleanly."""
    cue_list = cues or []
    if _contains_complex_script(cue_list):
        # Always route complex scripts (Hindi/Devanagari/Arabic) through libass HarfBuzz shaper when raqm is absent.
        from PIL import features

        if not features.check("raqm"):
            return False

    if style.animation_style in ("keyword-emphasis", "bold-editorial", "karaoke", "soft-background"):
        return True
    if style.gradient.enabled:
        return True
    if style.glow.enabled and (style.glow.bloom_layers > 1 or style.glow.inner_glow or style.glow.radius_px > 0):
        return True
    if style.inner_outline_width_px > 0:
        return True
    if style.shadow.enabled and (style.shadow.offset_x != 0 or style.shadow.blur_radius > 4 or style.shadow.spread_px > 0
        or style.shadow.color.upper() not in ("#000000", "#020617")):
        return True
    if style.box.enabled and (style.box.border_radius_px > 0 or style.box.border_width_px > 0):
        return True
    if style.underline.enabled or abs(style.rotation_deg) > 0.01:
        return True
    if style.animation_style in ("slide", "bounce"):
        return True
    if abs(style.position_x_norm - 0.5) > 0.02 or abs(style.scale - 1.0) > 0.02:
        return True
    if any(c.preset_id or c.color_override for c in cue_list):
        return True
    for c in cue_list:
        for w in c.words:
            if (
                w.color is not None
                or w.font_size_scale is not None
                or w.opacity is not None
                or w.emphasis is not None
                or w.underline is not None
                or w.motion_effect is not None
                or bool(w.keyframes)
            ):
                return True
    return False


def resolve_highlight_mode(style: CaptionOverlaySpec) -> CaptionHighlightMode:
    if style.highlight_mode is not None:
        return style.highlight_mode
    mapping: dict[str, CaptionHighlightMode] = {
        "none": "none",
        "clean": "none",
        "minimal-subtitle": "none",
        "keyword-emphasis": "keyword",
        "highlight": "active_color",
        "active-word": "active_color",
        "bold-editorial": "active_color",
        "soft-background": "active_color",
        "underline": "active_color",
        "pop": "none",
        "fade": "none",
        "slide": "active_color",
        "bounce": "active_color",
        "karaoke": "karaoke",
    }
    return mapping.get(style.animation_style, "active_color")


def resolve_caption_font_name(font_name: str) -> str:
    """Normalize font family safely and fall back to Arial when missing/invalid."""
    raw = (font_name or "").strip()
    if not raw or not _SAFE_FONT_NAME_RE.match(raw):
        return "Arial"
    return raw


def mask_profanity_word(word: str) -> str:
    """Mask explicit profanity in burned-in captions while leaving audio unchanged."""
    core = re.sub(r"[^a-z]", "", word.lower())
    if core in MASK_WORDS or any(core.startswith(p) for p in ("fuck", "motherf", "shit", "nigg")):
        return word[:1] + "*" * max(2, len(word) - 1)
    return word


def hex_to_ass_color(hex_color: str, extra_opacity: float = 1.0) -> str:
    """Convert #RRGGBB or #RRGGBBAA into ASS &HAABBGGRR (where AA=00 is opaque)."""
    raw = hex_color.lstrip("#")
    r = int(raw[0:2], 16)
    g = int(raw[2:4], 16)
    b = int(raw[4:6], 16)
    alpha_255 = int(raw[6:8], 16) if len(raw) == 8 else 255
    effective_alpha = max(0.0, min(1.0, (alpha_255 / 255.0) * extra_opacity))
    ass_alpha = round((1.0 - effective_alpha) * 255)
    return f"&H{ass_alpha:02X}{b:02X}{g:02X}{r:02X}"


def format_ass_timestamp(seconds: float) -> str:
    """Format non-negative seconds as H:MM:SS.cc for ASS dialogue lines."""
    clamped = max(0.0, seconds)
    total_cs = round(clamped * 100)
    cs = total_cs % 100
    total_s = total_cs // 100
    s = total_s % 60
    total_m = total_s // 60
    m = total_m % 60
    h = total_m // 60
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def escape_ass_text(text: str) -> str:
    """Neutralize ASS control/override characters inside untrusted ASR text safely."""
    cleaned = (
        str(text)
        .replace("\\", "/")
        .replace("{", "(")
        .replace("}", ")")
        .replace("\r", " ")
        .replace("\n", " ")
        .replace("\t", " ")
    )
    return re.sub(r"\s+", " ", cleaned).strip()


def escape_ffmpeg_filter_path(path: Path) -> str:
    """Escape a local file path for use inside single-quoted FFmpeg filter options."""
    posix = path.resolve().as_posix()
    return (
        posix.replace("\\", "\\\\")
        .replace(":", r"\:")
        .replace("'", r"\'")
        .replace("[", r"\[")
        .replace("]", r"\]")
    )


def _format_token(raw: str, style: CaptionOverlaySpec) -> str:
    tok = escape_ass_text(raw)
    if style.profanity_filter:
        tok = mask_profanity_word(tok)
    if style.uppercase:
        tok = tok.upper()
    return tok


def _pick_keyword_indices(tokens: list[str]) -> set[int]:
    """Select up to 2 high-salience emphasis tokens per phrase cleanly."""
    if not tokens:
        return set()
    scored: list[tuple[float, int]] = []
    for i, raw in enumerate(tokens):
        clean = re.sub(r"\W+", "", raw.lower())
        if not clean or clean in STOPWORDS:
            continue
        pts = len(clean) * 0.25
        if clean in EMPHASIS_WORDS or "!" in raw:
            pts += 3.0
        if raw.isupper() and len(clean) >= 2:
            pts += 1.0
        scored.append((pts, i))
    if not scored:
        return set()
    scored.sort(key=lambda item: (item[0], -item[1]), reverse=True)
    return {idx for _, idx in scored[: min(2, max(1, len(tokens) // 3 or 1))]}


def _wrap_words(words: list[str], max_words_per_line: int, max_chars_per_cue: int = 36) -> list[list[str]]:
    if not words:
        return []
    lines: list[list[str]] = []
    cur: list[str] = []
    for w in words:
        prospective = " ".join([*cur, w])
        if cur and (len(cur) >= max(1, max_words_per_line) or len(prospective) > max_chars_per_cue):
            lines.append(cur)
            cur = [w]
        else:
            cur.append(w)
    if cur:
        lines.append(cur)
    return lines


def _build_dialogue_events(
    cue: CaptionCue,
    style: CaptionOverlaySpec,
    clip_start: float,
    clip_duration: float,
    cue_time_base: CueTimeBase,
) -> list[str]:
    offset = clip_start if cue_time_base == "source" else 0.0
    rel_start = max(0.0, cue.start_seconds - offset)
    rel_end = min(clip_duration, cue.end_seconds - offset)
    if rel_end <= rel_start:
        return []

    mode = resolve_highlight_mode(style)
    primary_ass = hex_to_ass_color(style.primary_color, style.opacity)
    highlight_ass = hex_to_ass_color(style.highlight_color, style.opacity)
    pop_scale = 100 + max(0, int(style.active_pop_percent))

    # A partially retimed edit remains phrase text on the ASS path. Using
    # only its timed subset would silently omit inserted words.
    def token_identity(token: str) -> str:
        return token.strip("(){}[]'\".,!?;:").casefold()

    if [token_identity(w.word) for w in cue.words] != [token_identity(t) for t in cue.text.split()]:
        cue = cue.model_copy(update={"words": []})

    if style.preset_id == "editorial-clean-white" and cue.words:
        chunks = []
        line_length = 0
        line_words = 0
        for word in cue.words:
            token = _format_token(word.word, style)
            wrap = line_words >= style.max_words_per_line or line_length + len(token) + 1 > style.max_chars_per_cue
            if wrap:
                line_length = line_words = 0
            separator = r"\N" if wrap else (" " if chunks else "")
            onset = max(0, round((word.start_seconds - offset - rel_start) * 1000))
            chunks.append(separator + rf"{{\alpha&HFF&\t({onset},{onset+95},\alpha&H00&)}}" + token)
            line_length += len(token) + 1
            line_words += 1
        return [f"Dialogue: 0,{format_ass_timestamp(rel_start)},{format_ass_timestamp(rel_end)},Default,,0,0,0,,{''.join(chunks)}"]

    # Karaoke mode (\k<cs> progressive fill)
    if mode == "karaoke" and cue.words:
        valid_words = [
            w
            for w in cue.words
            if min(clip_duration, w.end_seconds - offset) > max(0.0, w.start_seconds - offset)
        ]
        if valid_words:
            chunks = [
                valid_words[idx : idx + max(1, style.max_words_per_line)]
                for idx in range(0, len(valid_words), max(1, style.max_words_per_line))
            ]
            events: list[str] = []
            for ci, chunk in enumerate(chunks):
                c_start = max(rel_start, chunk[0].start_seconds - offset)
                next_c_start = (
                    max(c_start, chunks[ci + 1][0].start_seconds - offset)
                    if ci + 1 < len(chunks)
                    else rel_end
                )
                c_end = min(rel_end, next_c_start)
                if format_ass_timestamp(c_end) <= format_ass_timestamp(c_start):
                    continue
                k_parts: list[str] = []
                total_cs = max(1, round((c_end - c_start) * 100))
                rem_cs = total_cs
                for wi, w in enumerate(chunk):
                    tok = _format_token(w.word, style)
                    if not tok:
                        continue
                    w_st = max(c_start, w.start_seconds - offset)
                    w_en = (
                        max(w_st, chunk[wi + 1].start_seconds - offset)
                        if wi + 1 < len(chunk)
                        else c_end
                    )
                    if wi == len(chunk) - 1:
                        cs = max(1, rem_cs)
                    else:
                        cs = max(1, min(rem_cs - max(0, len(chunk) - 1 - wi), round((w_en - w_st) * 100)))
                        rem_cs -= cs
                    k_parts.append(f"{{\\k{cs}}}{tok}")
                if k_parts:
                    events.append(
                        f"Dialogue: 0,{format_ass_timestamp(c_start)},{format_ass_timestamp(c_end)},Default,,0,0,0,,{' '.join(k_parts)}"
                    )
            if events:
                return events

    # Active-word mode ("active-word" / "highlight" / "bold-editorial" / "soft-background")
    if mode == "active_color" and cue.words:
        events = []
        valid_words = [
            w
            for w in cue.words
            if min(clip_duration, w.end_seconds - offset) > max(0.0, w.start_seconds - offset)
        ]
        if valid_words:
            chunks = [
                valid_words[idx : idx + max(1, style.max_words_per_line)]
                for idx in range(0, len(valid_words), max(1, style.max_words_per_line))
            ]
            for ci, chunk in enumerate(chunks):
                next_chunk_start = (
                    max(0.0, chunks[ci + 1][0].start_seconds - offset)
                    if ci + 1 < len(chunks)
                    else rel_end
                )
                for active_idx, active_word in enumerate(chunk):
                    w_start = max(0.0, active_word.start_seconds - offset)
                    raw_end = min(clip_duration, active_word.end_seconds - offset)
                    next_word_start = (
                        max(w_start, chunk[active_idx + 1].start_seconds - offset)
                        if active_idx + 1 < len(chunk)
                        else min(rel_end, next_chunk_start)
                    )
                    w_end = min(
                        clip_duration,
                        raw_end,
                        next_word_start,
                    )
                    if format_ass_timestamp(w_end) <= format_ass_timestamp(w_start):
                        continue
                    rendered_tokens: list[str] = []
                    for idx, token_word in enumerate(chunk):
                        token = _format_token(token_word.word, style)
                        if not token:
                            continue
                        if idx == active_idx:
                            if pop_scale > 100:
                                rendered_tokens.append(
                                    f"{{\\c{highlight_ass}\\fscx{pop_scale}\\fscy{pop_scale}}}{token}"
                                )
                            else:
                                rendered_tokens.append(f"{{\\c{highlight_ass}}}{token}")
                        else:
                            if pop_scale > 100:
                                rendered_tokens.append(
                                    f"{{\\c{primary_ass}\\fscx100\\fscy100}}{token}"
                                )
                            else:
                                rendered_tokens.append(f"{{\\c{primary_ass}}}{token}")
                    line = " ".join(rendered_tokens)
                    if line:
                        events.append(
                            f"Dialogue: 0,{format_ass_timestamp(w_start)},{format_ass_timestamp(w_end)},Default,,0,0,0,,{line}"
                        )
            if events:
                return events

    text = escape_ass_text(cue.text)
    if not text:
        return []
    tokens = [_format_token(tok, style) for tok in text.split()]
    tokens = [t for t in tokens if t]
    if not tokens:
        return []
    lines = _wrap_words(tokens, style.max_words_per_line, style.max_chars_per_cue)

    # Proportional karaoke timing fallback when cue has no word-level timestamps
    if mode == "karaoke":
        total_cs = max(len(tokens), round((rel_end - rel_start) * 100.0))
        weights = [max(1, len(t)) for t in tokens]
        w_sum = max(1, sum(weights))
        k_vals: list[int] = []
        used = 0
        for idx_t, w_t in enumerate(weights):
            if idx_t == len(weights) - 1:
                k_vals.append(max(1, total_cs - used))
            else:
                v = max(1, round(total_cs * (w_t / w_sum)))
                remaining = len(weights) - idx_t - 1
                v = min(v, max(1, total_cs - used - remaining))
                used += v
                k_vals.append(v)
        k_lines: list[str] = []
        cur = 0
        for line in lines:
            k_parts: list[str] = []
            for tok in line:
                k_parts.append(f"{{\\k{k_vals[cur]}}}{tok}")
                cur += 1
            k_lines.append(" ".join(k_parts))
        return [
            f"Dialogue: 0,{format_ass_timestamp(rel_start)},{format_ass_timestamp(rel_end)},Default,,0,0,0,,{r'\N'.join(k_lines)}"
        ]

    # Keyword Emphasis mode (honors explicit manual emphasis_words override if set on cue)
    if mode == "keyword" or cue.emphasis_words:
        kw_indices = (
            set(i for i in cue.emphasis_words if 0 <= i < len(tokens))
            if cue.emphasis_words
            else _pick_keyword_indices(tokens)
        )
        rendered_lines: list[str] = []
        cursor = 0
        for line in lines:
            parts: list[str] = []
            for tok in line:
                if cursor in kw_indices:
                    parts.append(f"{{\\c{highlight_ass}}}{tok}{{\\c{primary_ass}}}")
                else:
                    parts.append(tok)
                cursor += 1
            rendered_lines.append(" ".join(parts))
        return [
            f"Dialogue: 0,{format_ass_timestamp(rel_start)},{format_ass_timestamp(rel_end)},Default,,0,0,0,,{r'\N'.join(rendered_lines)}"
        ]

    formatted_lines = r"\N".join(" ".join(line) for line in lines)
    tags: list[str] = []
    if abs(style.rotation_deg) > 0.1:
        tags.append(f"\\frz{-style.rotation_deg:.1f}")
    if style.underline.enabled:
        tags.append("\\u1")
    if style.animation_style == "pop":
        tags.append(r"\fscx108\fscy108\t(0,90,\fscx100\fscy100)")
    elif style.animation_style == "fade":
        tags.append(r"\fad(120,90)")
    prefix = f"{{{''.join(tags)}}}" if tags else ""
    return [
        f"Dialogue: 0,{format_ass_timestamp(rel_start)},{format_ass_timestamp(rel_end)},Default,,0,0,0,,{prefix}{formatted_lines}"
    ]


def _ass_time_to_seconds(ts: str) -> float:
    h, m, rest = ts.strip().split(":")
    return int(h) * 3600.0 + int(m) * 60.0 + float(rest)


def validate_ass_document(
    ass_text: str,
    clip_duration_seconds: float | None = None,
    highlight_mode: CaptionHighlightMode | None = None,
) -> list[str]:
    """Validate ASS structure, 23-field style lines, brace balance, escaping, and non-overlapping timestamps."""
    problems: list[str] = []
    styles: list[list[str]] = []
    events: list[tuple[float, float, str]] = []
    section: str | None = None

    for raw in ass_text.splitlines():
        line = raw.strip()
        if not line:
            continue
        if line.startswith("[") and line.endswith("]"):
            section = line
            continue
        if section == "[V4+ Styles]" and line.startswith("Style:"):
            fields = [part.strip() for part in line[len("Style:") :].split(",")]
            styles.append(fields)
        elif section == "[Events]" and line.startswith("Dialogue:"):
            payload = line[len("Dialogue:") :]
            parts = payload.split(",", 9)
            if len(parts) < 10:
                problems.append("Malformed Dialogue line with fewer than 10 fields")
                continue
            try:
                s = _ass_time_to_seconds(parts[1])
                e = _ass_time_to_seconds(parts[2])
            except Exception:
                problems.append(f"Unparseable Dialogue timestamps: {parts[1]} -> {parts[2]}")
                continue
            events.append((s, e, parts[9]))

    if len(styles) != 1 or len(styles[0]) != 23:
        problems.append(f"Expected exactly 1 Style line with 23 fields (found {len(styles)})")
    elif not styles[0][1]:
        problems.append("ASS Style font name is empty")

    for idx, (s, e, txt) in enumerate(events):
        if s < 0.0 or e <= s:
            problems.append(f"Invalid Dialogue span {s:.3f}..{e:.3f}")
        if clip_duration_seconds is not None and e > clip_duration_seconds + 0.02:
            problems.append(f"Dialogue end {e:.3f}s exceeds clip duration {clip_duration_seconds:.3f}s")
        if idx > 0:
            prev_e = events[idx - 1][1]
            if s < prev_e - 0.015:
                problems.append(f"Overlapping Dialogue events at {prev_e:.3f}s -> {s:.3f}s")

        if txt.count("{") != txt.count("}"):
            problems.append("Unbalanced ASS override braces in Dialogue event")
        visible = _OVERRIDE_BLOCK_RE.sub("", txt)
        if any(ch in visible for ch in ("{", "}", "\\", "\r", "\n")):
            # Allow deliberate line break \N only after escaping bare backslashes
            visible_without_nl = visible.replace(r"\N", " ")
            if any(ch in visible_without_nl for ch in ("{", "}", "\\", "\r", "\n")):
                problems.append(f"Unsanitized ASS control character leaked into visible text: {visible!r}")
        if not visible.replace(r"\N", "").strip():
            problems.append("Dialogue event has empty visible text")

        if highlight_mode == "karaoke":
            ksum = sum(int(m) for m in re.findall(r"\\k(\d+)", txt))
            if ksum <= 0 or abs(ksum / 100.0 - (e - s)) > 0.08:
                problems.append(f"Karaoke duration mismatch: sum={ksum / 100.0:.2f}s vs span={e - s:.2f}s")

    return problems


def build_ass_subtitles(
    cues: list[CaptionCue],
    style: CaptionOverlaySpec,
    canvas_width: int,
    canvas_height: int,
    clip_start_seconds: float,
    clip_duration_seconds: float,
    cue_time_base: CueTimeBase = "clip",
) -> str:
    """Compile CaptionCue items and style settings into a validated ASS subtitle document."""
    mode = resolve_highlight_mode(style)
    box_spec: CaptionBoxSpec = style.box if isinstance(style.box, CaptionBoxSpec) else CaptionBoxSpec()
    boxed = bool(box_spec.enabled)
    font_name = resolve_caption_font_name(style.font_name)
    bold_flag = -1 if style.font_weight == "bold" else 0

    if mode == "karaoke":
        # Libass swaps Primary/Secondary for karaoke wipe fill: Primary=sung fill, Secondary=unsung base.
        primary = hex_to_ass_color(style.highlight_color, style.opacity)
        secondary = hex_to_ass_color(style.primary_color, style.opacity)
    else:
        primary = hex_to_ass_color(style.primary_color, style.opacity)
        secondary = hex_to_ass_color(style.highlight_color, style.opacity)

    border_style = 3 if boxed else 1
    if boxed:
        outline = hex_to_ass_color(box_spec.color, box_spec.opacity * style.opacity)
        outline_w = max(4, int(box_spec.padding_px))
        shadow_d = 0
    else:
        outline = hex_to_ass_color(style.outline_color, style.opacity)
        outline_w = int(style.outline_width_px)
        shadow_d = int(style.shadow_depth_px)

    back = hex_to_ass_color("#00000080", style.opacity)

    # Respect 9:16 safe areas horizontally (>= 6%) and center vertical_pos_norm cleanly
    margin_lr = max(round(canvas_width * 0.06), round(canvas_width * style.margin_horizontal_norm))
    est_half_h = round(style.font_size_px * float(style.line_height) * 0.55)
    raw_margin_v = round(canvas_height * (1.0 - style.vertical_pos_norm) - est_half_h)
    margin_v = max(round(canvas_height * 0.06), min(round(canvas_height * 0.88), raw_margin_v))

    spacing_val = round(float(style.letter_spacing_px), 2)
    align_map = {"left": 1, "center": 2, "right": 3}
    ass_align = align_map.get(style.alignment, 2)

    header = "\n".join(
        [
            "[Script Info]",
            "ScriptType: v4.00+",
            f"PlayResX: {canvas_width}",
            f"PlayResY: {canvas_height}",
            "ScaledBorderAndShadow: yes",
            "WrapStyle: 2",
            "",
            "[V4+ Styles]",
            "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
            (
                f"Style: Default,{font_name},{style.font_size_px},"
                f"{primary},{secondary},{outline},{back},"
                f"{bold_flag},0,0,0,100,100,{spacing_val},0,{border_style},{outline_w},{shadow_d},"
                f"{ass_align},{margin_lr},{margin_lr},{margin_v},1"
            ),
            "",
            "[Events]",
            "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
        ]
    )

    events: list[str] = []
    for cue in cues:
        events.extend(
            _build_dialogue_events(
                cue=cue,
                style=style,
                clip_start=clip_start_seconds,
                clip_duration=clip_duration_seconds,
                cue_time_base=cue_time_base,
            )
        )

    ass_doc = header + ("\n" + "\n".join(events) if events else "") + "\n"
    issues = validate_ass_document(ass_doc, clip_duration_seconds=clip_duration_seconds, highlight_mode=mode)
    if issues:
        raise ValueError(f"Generated invalid ASS subtitles: {'; '.join(issues)}")
    return ass_doc
