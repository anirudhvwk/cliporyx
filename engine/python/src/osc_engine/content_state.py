"""Bounded local footage inspection. State names are hypotheses, not game outcomes."""
from __future__ import annotations

import os
import subprocess
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path

import cv2
import numpy as np


@dataclass
class Inspection:
    samples: int = 0
    ocr_ms: float = 0
    ocr_status: str = "not_requested"

    intervals: list[tuple[str, float, float]] = field(default_factory=list)
    events: list[tuple[float, float, float]] = field(default_factory=list)

    # States that make a whole candidate unusable without manual override.
    HARD_BLOCKERS = frozenset({
        "invalid_video", "black_screen", "desktop_or_obs", "replay_viewer", "loading",
        "match_results", "intro_card",
    })
    # States that should demote a window below clean gameplay before final ranking.
    SOFT_DEMOTERS = frozenset({
        "possible_buy_menu", "menu_or_scoreboard", "scoreboard", "loadout",
        "idle_or_lobby", "spectator", "waiting", "desktop_ui", "obs_interface",
    })
    ALL_OCR_LABELS = frozenset({
        "desktop_or_obs", "replay_viewer", "spectator", "possible_buy_menu", "loading",
        "match_results", "scoreboard", "loadout", "intro_card", "idle_or_lobby", "victory_banner", "zone_warning",
    })

    @property
    def blockers(self) -> list[str]:
        return sorted({name for name, _, _ in self.intervals if name in self.HARD_BLOCKERS})

    @property
    def non_gameplay_states(self) -> set[str]:
        return {
            name for name, _, _ in self.intervals
            if name in self.HARD_BLOCKERS or name in self.SOFT_DEMOTERS
        }

    @property
    def states(self) -> set[str]:
        return {name for name, _, _ in self.intervals}

    def evidence(self) -> list[str]:
        return [f"{state} {s:.2f}-{e:.2f}s" for state, s, e in self.intervals[:16]]

    def batch(self, start: float, end: float) -> list[float]:
        """Timestamped lead, peak, recovery for one bounded sampled-frame request."""
        peak = self.events[0][0] if self.events else (start + end) / 2
        return sorted({round(max(start, min(end - .04, peak + d)), 3) for d in (-1.25, 0, 1.25)})


def frame_state(bgr: np.ndarray, gray: np.ndarray) -> str:
    # Core excludes edge overlays, embedded cams and letterboxing.
    core = gray[50:130, 64:256]
    if core.mean() < 9 and np.mean(core < 16) > .965:
        return "black_screen"
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    neutral = np.mean(hsv[:, :, 1] < 43)
    if neutral > .69 and np.mean(gray < 55) > .84 and gray.std() > 10:
        # Flat low-chroma dock backgrounds with many sharp text edges.
        if np.mean(cv2.absdiff(gray[:, 1:], gray[:, :-1]) > 18) > .018:
            return "desktop_or_obs"
    rows = np.abs(np.diff(gray.astype(np.int16), axis=0)).mean(axis=1)
    # Persistent scrub track plus transport strip. Never use desaturation alone.
    if rows[136:143].max() > 12 and rows[149:153].max() > 12 and (
        (neutral > .65 and gray.std() < 27) or rows[136:143].max() > 28
    ):
        return "replay_viewer"
    if np.mean(gray < 30) > .9 and core.mean() < 22:
        return "loading"
    if rows[125:132].max() > 28 and np.mean(rows[120:133] > 12) > .45:
        return "menu_or_scoreboard"
    if np.mean(hsv[:, :, 1] < 55) > .18 and np.mean((hsv[:, :, 0] > 90) & (hsv[:, :, 0] < 130)) > .60 and np.mean(gray < 55) > .7:
        return "possible_buy_menu"
    return "unclassified"


def inspect_interval(path: str | Path, start: float, duration: float, *,
                     crop: tuple[int, int, int, int] | None = None,
                     fps: int = 12, ffmpeg: str = "ffmpeg", ocr: bool = False) -> Inspection:
    """Stream at constant memory. Timestamps are relative to the input file."""
    report = Inspection()
    filters = [f"fps={fps}"]
    if crop:
        x, y, w, h = crop
        filters.append(f"crop={w}:{h}:{x}:{y}")
    filters.append("scale=320:180:flags=area")
    cmd = [ffmpeg, "-nostdin", "-loglevel", "error", "-ss", str(max(0, start)),
           "-i", str(Path(path).resolve()), "-t", str(max(.01, duration)), "-an",
           "-vf", ",".join(filters), "-pix_fmt", "bgr24", "-f", "rawvideo", "-"]
    current, since, prev, still = "", 0, None, 0

    def record(state: str, i: int, j: int) -> None:
        if len(report.intervals) >= 512:
            if "invalid_video" not in report.states:
                report.intervals.append(("invalid_video", start, start + duration))
            return
        if state and state != "unclassified" and (j-i)/fps >= (
            .15 if state == "black_screen" else .32
        ):
            report.intervals.append((state, round(start+i/fps, 3), round(start+j/fps, 3)))

    with subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        assert proc.stdout
        while True:
            buf = proc.stdout.read(320*180*3)
            if len(buf) != 320*180*3:
                break
            frame = np.frombuffer(buf, np.uint8).reshape(180, 320, 3)
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            i = report.samples
            state = frame_state(frame, gray)
            if state != current:
                record(current, since, i)
                current, since = state, i
            if prev is not None:
                delta = cv2.absdiff(gray, prev)
                motion, hud = float(delta[30:150].mean()), float(delta[153:].mean())
                if motion > 50:
                    record("transition", i, i + round(.34 * fps))
                if motion < 1.25:
                    still += 1
                else:
                    if still >= fps*2:
                        record("waiting", i-still, i)
                    still = 0
                if state == "unclassified" and 3 < motion < 48:
                    report.events.append((round(start+i/fps, 3), round(motion, 2), round(hud, 2)))
                    report.events.sort(key=lambda e: e[1] + .4*e[2], reverse=True)
                    del report.events[8:]
            prev = gray
            report.samples += 1
        record(current, since, report.samples)
        if still >= fps*2:
            record("waiting", report.samples-still, report.samples)
        if proc.wait() or not report.samples or report.samples/fps < duration - .25:
            report.intervals.append(("invalid_video", start, start+duration))
    if ocr:
        report.ocr_status = "skipped_hard_blocker" if report.blockers else "unavailable"
        if os.name == "nt" and not report.blockers:
            _read_interfaces(path, report, start, duration, crop)
    return report


def _read_interfaces(path, report, start, duration, crop):
    """Optional Windows OCR. Only a bounded set of state labels leaves the helper."""
    began = time.monotonic()
    cap = cv2.VideoCapture(str(path))
    report.ocr_status = "unavailable"
    try:
        with tempfile.TemporaryDirectory(prefix="osc_ocr_") as folder:
            times = [start + duration * f for f in (.15, .52, .86)]
            if report.events:
                times[1] = report.events[0][0]
            for i, t in enumerate(times):
                cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
                ok, frame = cap.read()
                if not ok:
                    continue
                if crop:
                    x, y, w, h = crop
                    frame = frame[y:y+h, x:x+w]
                if frame.size:
                    cv2.imwrite(str(Path(folder)/f"{i}.png"), frame)
            script = Path(__file__).with_name("interface_ocr.ps1")
            proc = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-File",
                                   str(script), folder], capture_output=True, timeout=12)
            if proc.returncode == 0:
                report.ocr_status = "ran"
                for line in proc.stdout.decode("ascii", errors="ignore").splitlines():
                    idx, _, state = line.partition("|")
                    if idx in {"0", "1", "2"} and state in report.ALL_OCR_LABELS:
                        t = round(times[int(idx)], 3)
                        report.intervals.append((state, t, t))
    except (OSError, subprocess.TimeoutExpired, cv2.error):
        report.ocr_status = "unavailable"
    finally:
        cap.release()
        report.ocr_ms = round(1000*(time.monotonic()-began), 2)
