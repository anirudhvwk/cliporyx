"""Versioned Editing DNA V1 policy loader and runtime enforcement helpers."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any


_BUILTIN_DNA_V1: dict[str, Any] = {
    "version": "1.0.0",
    "scope": "persistent editorial decision policy",
    "status": "knowledge and policy only; no model training demonstrated",
    "owner_preferences": {
        "pubg": [
            "strong hooks",
            "complete clutches and fights",
            "suspense",
            "exceptional gameplay",
            "energetic speech",
            "engaging conversation",
            "meaningful payoff",
        ],
        "reactions": [
            "preserve successful reaction detection and event context",
            "do not attribute source-baked edits to Cliporyx",
        ],
        "round_finish": [
            "retain liked zoom in/out",
            "sharp extracted facecam",
            "smooth easing",
            "soft ambient shadows",
        ],
        "gameplay_only": [
            "subtle adaptive zoom",
            "centered gameplay",
            "blurred contextual fill",
            "optional centered caption below gameplay",
        ],
        "normal_facecam": [
            "right-side sharp camera",
            "natural proportions",
            "soft shadow",
            "centered zoomed gameplay",
        ],
        "reaction_facecam": [
            "enlarge only when justified",
            "smooth transition",
            "restore normal camera",
            "suppress duplicate",
        ],
        "formats": ["9:16", "1:1"],
        "captions": [
            "professional, prominent, accurate, naturally animated and movable",
            "inside or below gameplay",
            "avoid duplicate burned text",
            "omit when unnecessary",
        ],
    },
    "policy": {
        "continuity": "Do not end mid-fight, mid-speech, mid-heal or before payoff. Group by same match, map, player and event unless a motivated transition is explicit.",
        "zoom": "Optional and evidence-led. Protect HUD and preserve user overrides.",
        "camera": "Require detected or user-confirmed ROI. Low confidence requires review, not crop invention.",
        "captions": "Use only when useful and check burned-in text. Mark uncertain ASR for review.",
        "layout": "Independent recipes for native 9:16 and 1:1. Keep gameplay, camera and caption positioning independently editable.",
        "attribution": "Record whether transitions and graphics originate in source footage or Cliporyx.",
        "approval": "Technical decode and automated QC never equal artistic approval.",
    },
}


@dataclass(frozen=True)
class EditingDnaPolicy:
    version: str
    source_path: str | None
    owner_preferences: dict[str, list[str]]
    policy_rules: dict[str, str]
    supported_formats: tuple[str, ...]
    layout_recipes: dict[str, Any]

    def prompt_constraints_summary(self) -> dict[str, Any]:
        """Compact, sanitized policy summary safe to include in AI Director prompts."""
        return {
            "policyVersion": self.version,
            "supportedFormats": list(self.supported_formats),
            "rules": dict(self.policy_rules),
            "layoutRecipes": self.layout_recipes,
            "preferences": {
                "gameplayOnly": self.owner_preferences.get("gameplay_only", []),
                "normalFacecam": self.owner_preferences.get("normal_facecam", []),
                "reactionFacecam": self.owner_preferences.get("reaction_facecam", []),
                "captions": self.owner_preferences.get("captions", []),
            },
        }


def _find_dna_file() -> Path | None:
    env_path = os.environ.get("OSC_EDITING_DNA_PATH", "").strip()
    if env_path:
        p = Path(env_path)
        if p.is_file():
            return p
    candidate = Path(__file__).resolve().parent / "resources" / ("editing-dna-v2.json" if os.environ.get("OSC_EDITING_DNA_V2") == "1" else "editing-dna-v1.json")
    return candidate if candidate.is_file() else None


@lru_cache(maxsize=2)
def load_editing_dna_policy(dna_path: str | None = None) -> EditingDnaPolicy:
    """Load and validate Editing DNA V1 policy from disk, with deterministic builtin fallback."""
    resolved = Path(dna_path) if dna_path else _find_dna_file()
    raw: dict[str, Any] = dict(_BUILTIN_DNA_V1)
    source_str: str | None = None
    if resolved is not None and resolved.is_file():
        try:
            loaded = json.loads(resolved.read_text(encoding="utf-8"))
            if isinstance(loaded, dict) and isinstance(loaded.get("version"), str):
                raw = loaded
                source_str = str(resolved)
        except Exception:
            source_str = None

    prefs = raw.get("owner_preferences") if isinstance(raw.get("owner_preferences"), dict) else {}
    norm_prefs = {
        str(k): [str(item) for item in v]
        for k, v in prefs.items()
        if isinstance(v, list)
    }
    policy = raw.get("policy") if isinstance(raw.get("policy"), dict) else {}
    norm_policy = {str(k): str(v) for k, v in policy.items()}
    formats_raw = norm_prefs.get("formats", ["9:16", "1:1"])
    formats = tuple(f for f in formats_raw if f in ("9:16", "1:1", "16:9")) or ("9:16", "1:1")

    return EditingDnaPolicy(
        version=str(raw.get("version") or "1.0.0"),
        source_path=source_str,
        owner_preferences=norm_prefs,
        policy_rules=norm_policy,
        supported_formats=formats,
        layout_recipes=raw.get("layout_recipes", {}),
    )
