"""Offline metrics helpers (not clinical claims)."""

from __future__ import annotations

from typing import Sequence


def binary_ece(probs: Sequence[float], labels: Sequence[int], *, n_bins: int = 10) -> float:
    """Expected calibration error for binary scores."""
    if len(probs) != len(labels) or not probs:
        return 0.0
    bins = [[] for _ in range(n_bins)]  # type: list[list[tuple[float, int]]]
    for p, y in zip(probs, labels):
        idx = min(n_bins - 1, int(float(p) * n_bins))
        bins[idx].append((float(p), int(y)))
    ece = 0.0
    n = len(probs)
    for bucket in bins:
        if not bucket:
            continue
        conf = sum(p for p, _ in bucket) / len(bucket)
        acc = sum(y for _, y in bucket) / len(bucket)
        ece += (len(bucket) / n) * abs(acc - conf)
    return float(ece)


def macro_f1(y_true: Sequence[Sequence[int]], y_pred: Sequence[Sequence[int]]) -> float:
    """Macro-F1 over multi-label indicator vectors."""
    if not y_true:
        return 0.0
    n_labels = len(y_true[0])
    f1s: list[float] = []
    for j in range(n_labels):
        tp = fp = fn = 0
        for yt, yp in zip(y_true, y_pred):
            t, p = int(yt[j]), int(yp[j])
            if t == 1 and p == 1:
                tp += 1
            elif t == 0 and p == 1:
                fp += 1
            elif t == 1 and p == 0:
                fn += 1
        prec = tp / (tp + fp) if (tp + fp) else 0.0
        rec = tp / (tp + fn) if (tp + fn) else 0.0
        f1s.append(0.0 if prec + rec == 0 else 2 * prec * rec / (prec + rec))
    return sum(f1s) / len(f1s)


def binary_auroc(probs: Sequence[float], labels: Sequence[int]) -> float | None:
    """ROC AUC for one label (rank formula, ties count half). None if a class is missing."""
    pos = [float(p) for p, y in zip(probs, labels) if int(y) == 1]
    neg = [float(p) for p, y in zip(probs, labels) if int(y) == 0]
    if not pos or not neg:
        return None
    wins = 0.0
    for p in pos:
        for q in neg:
            wins += 1.0 if p > q else (0.5 if p == q else 0.0)
    return wins / (len(pos) * len(neg))


def best_f1_threshold(
    probs: Sequence[float], labels: Sequence[int], *, default: float = 0.5
) -> tuple[float, float]:
    """Cut that maximizes F1 for one label, as (threshold, f1).

    Candidates are midpoints between sorted scores, so the cut never sits on a score.
    With no positive example the default cut is returned with f1 0.
    """
    pairs = sorted(zip((float(p) for p in probs), (int(y) for y in labels)))
    if not any(y == 1 for _, y in pairs):
        return default, 0.0
    scores = [p for p, _ in pairs]
    candidates = [(a + b) / 2 for a, b in zip(scores, scores[1:]) if a != b]
    candidates.append(default)
    best_t, best_f1 = default, -1.0
    for t in candidates:
        tp = sum(1 for p, y in pairs if p >= t and y == 1)
        fp = sum(1 for p, y in pairs if p >= t and y == 0)
        fn = sum(1 for p, y in pairs if p < t and y == 1)
        f1 = (2 * tp / (2 * tp + fp + fn)) if tp else 0.0
        # Ties: keep the cut closer to the default (less overfit to a tiny val set).
        if f1 > best_f1 or (f1 == best_f1 and abs(t - default) < abs(best_t - default)):
            best_t, best_f1 = t, f1
    return float(min(max(best_t, 0.01), 0.99)), float(best_f1)
