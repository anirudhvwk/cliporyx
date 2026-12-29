"""Reproducible highlight evaluation dataset, human annotation store, and ranking/calibration metrics."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field

from .highlights import temporal_iou

AnnotationVerdict = Literal[
    "approved",
    "rejected",
    "missed",
    "boundary_issue",
    "category_issue",
    "hook_issue",
]


class HighlightGroundTruthInterval(BaseModel):
    interval_id: str
    media_id: str
    split: Literal["dev_calibration", "held_out_eval"] = "held_out_eval"
    start_seconds: float = Field(ge=0.0)
    end_seconds: float = Field(gt=0.0)
    is_highlight: bool = True
    category: str = "gameplay_highlight"
    hook_quality: float = Field(default=0.8, ge=0.0, le=1.0)
    source_kind: Literal["synthetic", "authorized_local_recording"] = "synthetic"
    notes: str = ""


class HighlightHumanAnnotation(BaseModel):
    annotation_id: str
    media_id: str
    candidate_start_seconds: float = Field(ge=0.0)
    candidate_end_seconds: float = Field(gt=0.0)
    verdict: AnnotationVerdict
    expected_start_seconds: float | None = Field(default=None, ge=0.0)
    expected_end_seconds: float | None = Field(default=None, gt=0.0)
    expected_category: str | None = None
    owner_rating: int | None = Field(default=None, ge=1, le=5)
    notes: str = ""


class HighlightPredictionItem(BaseModel):
    media_id: str
    start_seconds: float
    end_seconds: float
    confidence: float = Field(ge=0.0, le=1.0)
    category: str = "gameplay_highlight"
    hook_score: float = Field(default=0.5, ge=0.0, le=1.0)


def build_synthetic_calibration_and_eval_dataset() -> list[HighlightGroundTruthInterval]:
    """Build a transparent, reproducible synthetic dataset separating dev calibration and held-out eval."""
    return [
        # Dev / calibration split (6 intervals across 2 synthetic fixtures)
        HighlightGroundTruthInterval(
            interval_id="dev-1", media_id="synth-dev-match-01", split="dev_calibration",
            start_seconds=4.0, end_seconds=16.0, is_highlight=True, category="clutch", hook_quality=0.9,
            notes="Synthetic 1v3 clutch spike with strong audio + scene shift",
        ),
        HighlightGroundTruthInterval(
            interval_id="dev-2", media_id="synth-dev-match-01", split="dev_calibration",
            start_seconds=18.0, end_seconds=30.0, is_highlight=False, category="obs_interface", hook_quality=0.1,
            notes="Negative OBS dock/settings interval",
        ),
        HighlightGroundTruthInterval(
            interval_id="dev-3", media_id="synth-dev-match-01", split="dev_calibration",
            start_seconds=32.0, end_seconds=44.0, is_highlight=True, category="funny_reaction", hook_quality=0.85,
            notes="Synthetic funny fail + laughter reaction",
        ),
        HighlightGroundTruthInterval(
            interval_id="dev-4", media_id="synth-dev-match-02", split="dev_calibration",
            start_seconds=0.0, end_seconds=15.0, is_highlight=False, category="loading_or_black", hook_quality=0.0,
            notes="Negative black/loading screen",
        ),
        HighlightGroundTruthInterval(
            interval_id="dev-5", media_id="synth-dev-match-02", split="dev_calibration",
            start_seconds=16.0, end_seconds=31.0, is_highlight=True, category="conversation", hook_quality=0.75,
            notes="Engaging storytelling conversation",
        ),
        HighlightGroundTruthInterval(
            interval_id="dev-6", media_id="synth-dev-match-02", split="dev_calibration",
            start_seconds=33.0, end_seconds=46.0, is_highlight=False, category="afk_static", hook_quality=0.1,
            notes="Negative static AFK idle period",
        ),
        # Held-out evaluation split (6 intervals across 2 held-out fixtures)
        HighlightGroundTruthInterval(
            interval_id="eval-1", media_id="synth-eval-match-01", split="held_out_eval",
            start_seconds=5.0, end_seconds=19.0, is_highlight=True, category="skillful_play", hook_quality=0.88,
            notes="Held-out skillful multi-kill sequence",
        ),
        HighlightGroundTruthInterval(
            interval_id="eval-2", media_id="synth-eval-match-01", split="held_out_eval",
            start_seconds=21.0, end_seconds=34.0, is_highlight=False, category="menu_screen", hook_quality=0.15,
            notes="Held-out menu navigation negative",
        ),
        HighlightGroundTruthInterval(
            interval_id="eval-3", media_id="synth-eval-match-01", split="held_out_eval",
            start_seconds=36.0, end_seconds=49.0, is_highlight=True, category="suspense", hook_quality=0.82,
            notes="Held-out suspenseful payoff moment",
        ),
        HighlightGroundTruthInterval(
            interval_id="eval-4", media_id="synth-eval-match-02", split="held_out_eval",
            start_seconds=2.0, end_seconds=16.0, is_highlight=False, category="repetitive_gameplay", hook_quality=0.2,
            notes="Held-out repetitive traversal negative",
        ),
        HighlightGroundTruthInterval(
            interval_id="eval-5", media_id="synth-eval-match-02", split="held_out_eval",
            start_seconds=18.0, end_seconds=33.0, is_highlight=True, category="entertaining_failure", hook_quality=0.84,
            notes="Held-out unexpected entertaining failure",
        ),
        HighlightGroundTruthInterval(
            interval_id="eval-6", media_id="synth-eval-match-02", split="held_out_eval",
            start_seconds=35.0, end_seconds=48.0, is_highlight=False, category="incomplete_conversation", hook_quality=0.2,
            notes="Held-out incomplete sentence fragment without payoff",
        ),
    ]


def evaluate_highlight_predictions(
    ground_truth: list[HighlightGroundTruthInterval],
    predictions: list[HighlightPredictionItem],
    *,
    iou_match_threshold: float = 0.45,
    split_filter: Literal["dev_calibration", "held_out_eval", "all"] = "all",
) -> dict[str, Any]:
    """Compute precision, recall, FP rate, missed rate, boundary IoU, NDCG, category accuracy, and ECE."""
    gt_items = [g for g in ground_truth if split_filter == "all" or g.split == split_filter]
    positives = [g for g in gt_items if g.is_highlight]
    negatives = [g for g in gt_items if not g.is_highlight]

    media_ids_in_scope = {g.media_id for g in gt_items}
    preds = [p for p in predictions if p.media_id in media_ids_in_scope]
    preds_sorted = sorted(preds, key=lambda p: p.confidence, reverse=True)

    matched_gt_ids: set[str] = set()
    tp = 0
    fp = 0
    boundary_ious: list[float] = []
    category_matches = 0
    category_total = 0
    calibration_pairs: list[tuple[float, float]] = []
    relevance_gains: list[float] = []

    for pred in preds_sorted:
        best_pos: HighlightGroundTruthInterval | None = None
        best_iou = 0.0
        for g in positives:
            if g.media_id != pred.media_id or g.interval_id in matched_gt_ids:
                continue
            iou = temporal_iou(pred.start_seconds, pred.end_seconds, g.start_seconds, g.end_seconds)
            if iou > best_iou:
                best_iou = iou
                best_pos = g

        if best_pos is not None and best_iou >= iou_match_threshold:
            tp += 1
            matched_gt_ids.add(best_pos.interval_id)
            boundary_ious.append(best_iou)
            category_total += 1
            if pred.category == best_pos.category:
                category_matches += 1
            calibration_pairs.append((pred.confidence, 1.0))
            relevance_gains.append(1.0)
        else:
            fp += 1
            calibration_pairs.append((pred.confidence, 0.0))
            relevance_gains.append(0.0)

    fn = max(0, len(positives) - tp)
    tn = max(0, len(negatives) - min(len(negatives), fp))
    precision = tp / max(1, tp + fp) if (tp + fp) > 0 else 0.0
    recall = tp / max(1, len(positives)) if positives else 0.0
    fp_rate = fp / max(1, len(negatives)) if negatives else 0.0
    missed_rate = fn / max(1, len(positives)) if positives else 0.0

    # NDCG over ranked predictions
    dcg = sum(rel / math.log2(idx + 2) for idx, rel in enumerate(relevance_gains))
    ideal_gains = sorted(relevance_gains, reverse=True)
    idcg = sum(rel / math.log2(idx + 2) for idx, rel in enumerate(ideal_gains))
    ndcg = (dcg / idcg) if idcg > 0 else 0.0

    # Expected Calibration Error (5 bins)
    ece = 0.0
    if calibration_pairs:
        for b in range(5):
            lo, hi = b * 0.2, (b + 1) * 0.2
            bucket = [pair for pair in calibration_pairs if (lo <= pair[0] < hi or (b == 4 and pair[0] == 1.0))]
            if not bucket:
                continue
            avg_conf = sum(x[0] for x in bucket) / len(bucket)
            avg_acc = sum(x[1] for x in bucket) / len(bucket)
            ece += (len(bucket) / len(calibration_pairs)) * abs(avg_conf - avg_acc)

    per_category: dict[str, dict[str, int]] = {}
    for g in positives:
        bucket = per_category.setdefault(g.category, {"total": 0, "recalled": 0})
        bucket["total"] += 1
        if g.interval_id in matched_gt_ids:
            bucket["recalled"] += 1

    return {
        "split": split_filter,
        "datasetSize": {
            "totalIntervals": len(gt_items),
            "positiveHighlights": len(positives),
            "negativeIntervals": len(negatives),
            "predictionsEvaluated": len(preds_sorted),
        },
        "counts": {"tp": tp, "fp": fp, "fn": fn, "tn": tn},
        "metrics": {
            "precision": round(precision, 4),
            "recall": round(recall, 4),
            "falsePositiveRate": round(fp_rate, 4),
            "missedHighlightRate": round(missed_rate, 4),
            "ndcgRankingQuality": round(ndcg, 4),
            "meanBoundaryIoU": round(sum(boundary_ious) / len(boundary_ious), 4) if boundary_ious else 0.0,
            "categoryAccuracy": round(category_matches / max(1, category_total), 4) if category_total else 0.0,
            "expectedCalibrationError": round(ece, 4),
        },
        "perCategory": per_category,
        "limitations": [
            "Evaluation on synthetic/small local benchmark establishes ranking & boundary pipeline correctness, not statistical generalization across arbitrary streamer libraries.",
            "No custom neural highlight model was trained; ranking uses calibrated multi-signal heuristics and optional semantic evaluation.",
        ],
    }


def save_human_annotation(store_path: str | Path, annotation: HighlightHumanAnnotation) -> list[HighlightHumanAnnotation]:
    """Persist a privacy-preserving local human highlight annotation (never uploaded externally)."""
    path = Path(store_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    existing: list[HighlightHumanAnnotation] = []
    if path.is_file():
        raw = json.loads(path.read_text(encoding="utf-8"))
        existing = [HighlightHumanAnnotation.model_validate(item) for item in raw]
    existing = [a for a in existing if a.annotation_id != annotation.annotation_id]
    existing.append(annotation)
    path.write_text(json.dumps([a.model_dump(mode="json") for a in existing], indent=2), encoding="utf-8")
    return existing


def summarize_human_annotations(store_path: str | Path) -> dict[str, Any]:
    path = Path(store_path)
    if not path.is_file():
        return {"count": 0, "verdicts": {}, "meanOwnerRating": None}
    items = [HighlightHumanAnnotation.model_validate(x) for x in json.loads(path.read_text(encoding="utf-8"))]
    verdicts: dict[str, int] = {}
    ratings = [a.owner_rating for a in items if a.owner_rating is not None]
    for a in items:
        verdicts[a.verdict] = verdicts.get(a.verdict, 0) + 1
    return {
        "count": len(items),
        "verdicts": verdicts,
        "meanOwnerRating": round(sum(ratings) / len(ratings), 2) if ratings else None,
    }
