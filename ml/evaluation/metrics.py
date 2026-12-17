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


def _masked_f1(probs, truth, mask, j: int, cut: float, rows: Sequence[int]) -> tuple[int, int, int, int]:
    tp = fp = fn = tn = 0
    for i in rows:
        if mask[i][j] != 1.0:
            continue
        t, p = int(truth[i][j]), int(probs[i][j] >= cut)
        tp += t and p
        fp += (not t) and p
        fn += t and not p
        tn += (not t) and not p
    return tp, fp, fn, tn


def _f1(tp: int, fp: int, fn: int) -> float:
    prec = tp / (tp + fp) if (tp + fp) else 0.0
    rec = tp / (tp + fn) if (tp + fn) else 0.0
    return 0.0 if prec + rec == 0 else 2 * prec * rec / (prec + rec)


def score_held_out(
    probs: Sequence[Sequence[float]],
    truth: Sequence[Sequence[float]],
    mask: Sequence[Sequence[float]],
    cuts: Sequence[float],
    label_names: Sequence[str],
    *,
    patients: Sequence[str],
    seed: int = 0,
    n_boot: int = 1000,
) -> dict:
    """Held-out scores at fixed cuts (chosen elsewhere): per label F1, sensitivity, specificity,
    AUROC; macro-F1 with a 95% bootstrap interval that resamples whole patients (images of one
    animal are not independent). Masked (unmentioned) labels are left out."""
    import random

    rows = list(range(len(probs)))
    per_label: dict[str, dict] = {}
    for j, name in enumerate(label_names):
        tp, fp, fn, tn = _masked_f1(probs, truth, mask, j, cuts[j], rows)
        ps = [probs[i][j] for i in rows if mask[i][j] == 1.0]
        ys = [int(truth[i][j]) for i in rows if mask[i][j] == 1.0]
        per_label[name] = {
            "n": tp + fp + fn + tn,
            "n_pos": tp + fn,
            "f1": _f1(tp, fp, fn),
            "sensitivity": tp / (tp + fn) if (tp + fn) else None,
            "specificity": tn / (tn + fp) if (tn + fp) else None,
            "auroc": binary_auroc(ps, ys),
        }

    def macro(sample: Sequence[int]) -> float:
        scores = [_f1(*_masked_f1(probs, truth, mask, j, cuts[j], sample)[:3]) for j in range(len(label_names))]
        return sum(scores) / len(scores) if scores else 0.0

    by_patient: dict[str, list[int]] = {}
    for i, pid in enumerate(patients):
        by_patient.setdefault(pid, []).append(i)
    groups = list(by_patient.values())
    rng = random.Random(seed)
    boots = sorted(
        macro([i for _ in groups for i in rng.choice(groups)]) for _ in range(n_boot)
    ) if len(groups) > 1 else []
    ci = [boots[int(0.025 * (len(boots) - 1))], boots[int(0.975 * (len(boots) - 1))]] if boots else None
    return {
        "macro_f1": macro(rows),
        "macro_f1_ci95_patient_bootstrap": ci,
        "n_patients": len(groups),
        "per_label": per_label,
        "thresholds": "chosen on val, applied unchanged",
    }
