"""Per-model counts from radiologist decisions. Counts first: rates only when there is enough data.

Not a ranking and not a clinical validation. Mock, real and unverified outputs are never pooled.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from dataclasses import dataclass
from itertools import combinations
from math import sqrt
from statistics import median
from typing import Any

from app.models.ontology import code_family, is_known_finding_code
from app.models.reading_consistency import field_answered, field_text_disagrees
from app.orchestration.model_runs import conflict_rows
from app.schemas.enums import SourceKind
from app.schemas.model_decisions import DecisionVerdict, ModelDecision, current_decisions
from app.schemas.model_runs import ModelRun, ModelRunOutcome

# Defaults; VETMIND_REVIEW_MIN_DECISIONS / VETMIND_REVIEW_MIN_CASES change them.
MIN_DECIDED_FOR_RATE = 30
MIN_CASES_FOR_RATE = 10
_ANSWERED = {ModelRunOutcome.FINDINGS, ModelRunOutcome.NO_FINDINGS, ModelRunOutcome.INCONCLUSIVE}
_RATED = (DecisionVerdict.CORRECT, DecisionVerdict.PARTIALLY_CORRECT, DecisionVerdict.INCORRECT)


def source_label(declared: SourceKind | None, reported: SourceKind | None) -> str:
    """"real" only when the registry and the output agree (same rule as the Models tab)."""
    if declared and reported and declared != reported:
        return "mismatch"
    if reported == SourceKind.REAL and declared is None:
        return "unknown"
    kind = reported or declared
    return kind.value if kind else "unknown"


def wilson(k: int, n: int, z: float = 1.96) -> tuple[float, float]:
    p = k / n
    d = 1 + z * z / n
    mid = (p + z * z / (2 * n)) / d
    half = z * sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return max(0.0, mid - half), min(1.0, mid + half)


@dataclass
class CaseReview:
    case_id: str
    runs_by_job: dict[str, list[ModelRun]]
    decisions: list[ModelDecision]


@dataclass
class _Tally:
    counts: Counter
    missed: int
    complete: bool  # every finding of the run has an agreed or disputed decision
    areas: dict[tuple[str, str], Counter]  # ("region" | "finding", name) -> rated verdicts and misses


def _finding_kind(code: str) -> str:
    """Family of a known code. Other codes are the model's own words: pooled, never shown."""
    return code_family(code) if is_known_finding_code(code) else "OTHER"


def _run_tally(run: ModelRun, decisions: list[ModelDecision]) -> _Tally:
    counts: Counter = Counter()
    areas: dict[tuple[str, str], Counter] = defaultdict(Counter)
    region = ("region", run.output.anatomical_region.value if run.output else "UNKNOWN")
    n = len(run.output.findings) if run.output else 0
    for i in range(n):
        # current_decisions() drops withdrawn records, the only finding decisions without a verdict.
        verdicts = {
            d.verdict for d in decisions
            if d.kind == "finding" and d.verdict is not None and d.thread_id == f"{run.run_id}#{i}"
        }
        if not verdicts:
            counts["undecided"] += 1
        elif len(verdicts) > 1:
            counts["disputed"] += 1  # reviewers disagree: not counted for either side
        else:
            verdict = next(iter(verdicts))
            counts[verdict.value] += 1
            if verdict in _RATED and run.output:
                areas[region][verdict.value] += 1
                areas[("finding", _finding_kind(run.output.findings[i].finding_code))][verdict.value] += 1
    missed = sum(d.kind == "missed" and any(r.run_id == run.run_id for r in d.runs) for d in decisions)
    if missed:
        areas[region]["missed"] += missed
    return _Tally(counts, missed, counts["undecided"] == 0, areas)


_CONFLICT_CALLS = ("held", "not_held", "neither", "cannot_tell")


def _conflict_call(decision: ModelDecision, model_id: str) -> str:
    """This model's side of one conflict decision."""
    if decision.conflict_choice == "model":
        return "held" if decision.right_model_id == model_id else "not_held"
    return "neither" if decision.conflict_choice == "none" else "cannot_tell"


def _newer(run: ModelRun, old: ModelRun | None) -> bool:
    return old is None or bool(run.started_at and old.started_at and run.started_at > old.started_at)


def _newest_job(job_ids: set[str], runs_by_job: dict[str, list[ModelRun]]) -> str | None:
    """The analysis among ``job_ids`` whose runs started last (ties: the larger id)."""
    def started(job: str) -> float:
        times = [r.started_at.timestamp() for r in runs_by_job.get(job, []) if r.started_at]
        return max(times, default=0.0)

    return max(job_ids, key=lambda job: (started(job), job), default=None)


def summarize_reviews(
    reviews: list[CaseReview],
    *,
    min_decisions: int = MIN_DECIDED_FOR_RATE,
    min_cases: int = MIN_CASES_FOR_RATE,
) -> dict[str, Any]:
    """Passing the minimums only means a share is shown. It is not evidence of clinical accuracy."""
    groups: dict[tuple[str, str, str], dict[str, Any]] = {}
    paired: dict[tuple, dict[str, Any]] = {}

    conflict_calls: dict[tuple[str, str, str], Counter[str]] = defaultdict(Counter)
    for review in reviews:
        current = current_decisions(review.decisions)
        by_run: dict[str, list[ModelDecision]] = defaultdict(list)
        # Conflict rows as they are now: a decision whose key is no longer a row (the conflict rule
        # changed) is outdated and counts for nothing.
        live_rows = {job: {row.key for row in conflict_rows(runs)} for job, runs in review.runs_by_job.items()}
        live = [d for d in current if d.kind == "conflict" and d.conflict_key in live_rows.get(d.job_id, set())]
        # Like the finding tallies, a re-analysed case counts once: only the newest analysis with
        # conflict decisions. Which reading held in a conflict is counted on its own, never as a
        # review of a finding.
        newest_job = _newest_job({d.job_id for d in live}, review.runs_by_job)
        for d in live:
            if d.job_id != newest_job:
                continue
            for r in d.runs:
                key = (r.model_id, r.model_version or "", source_label(r.declared_source_kind, r.source_kind))
                conflict_calls[key][_conflict_call(d, r.model_id)] += 1
        for d in current:
            if d.kind == "conflict":
                continue
            for r in d.runs:
                by_run[r.run_id].append(d)
        # A re-analysed case counts once per model: the newest run that was reviewed.
        newest: dict[tuple[str, str, str], ModelRun] = {}
        # Self-check needs no decision: the newest answered run per model of this case.
        newest_answered: dict[tuple[str, str, str], ModelRun] = {}
        for runs in review.runs_by_job.values():
            for run in runs:
                key = (run.model_id, run.model_version or "", source_label(run.declared_source_kind, run.source_kind))
                g = groups.setdefault(key, {
                    "outcomes": Counter(), "durations": [], "verdicts": Counter(), "missed": 0,
                    "cases": set(), "complete_cases": 0, "reviewers": set(), "areas": defaultdict(Counter),
                    "self_check": {"cases": 0, "with_fields": 0, "against_text": 0, "cases_against": 0},
                })
                g["outcomes"][run.outcome.value] += 1
                if run.duration_ms is not None:
                    g["durations"].append(run.duration_ms)
                if run.output is not None and run.outcome in _ANSWERED and _newer(run, newest_answered.get(key)):
                    newest_answered[key] = run
                if by_run.get(run.run_id) and run.outcome in _ANSWERED:
                    old = newest.get(key)
                    if old is None or (run.started_at and old.started_at and run.started_at > old.started_at):
                        newest[key] = run
        for key, run in newest_answered.items():
            assert run.output is not None
            with_fields = [f for f in run.output.findings if field_answered(f)]
            if not with_fields:
                continue
            against = sum(field_text_disagrees(f) for f in with_fields)
            check = groups[key]["self_check"]
            check["cases"] += 1
            check["with_fields"] += len(with_fields)
            check["against_text"] += against
            check["cases_against"] += bool(against)
        tallies: dict[tuple[str, str, str], tuple[ModelRun, _Tally]] = {}
        for key, run in newest.items():
            tally = _run_tally(run, by_run[run.run_id])
            tallies[key] = (run, tally)
            g = groups[key]
            g["verdicts"].update(tally.counts)
            g["missed"] += tally.missed
            for area, counted in tally.areas.items():
                g["areas"][area].update(counted)
            g["cases"].add(review.case_id)
            g["complete_cases"] += tally.complete
            g["reviewers"].update(d.reviewer_id for d in by_run[run.run_id])
        for a, b in combinations(sorted(tallies), 2):
            (run_a, tally_a), (run_b, tally_b) = tallies[a], tallies[b]
            # Same analysis, same kind of source, and both fully reviewed: otherwise not comparable.
            if a[2] != b[2] or run_a.job_id != run_b.job_id or not (tally_a.complete and tally_b.complete):
                continue
            pair = paired.setdefault((a, b), {"cases": 0, "a": Counter(), "b": Counter(), "a_missed": 0, "b_missed": 0})
            pair["cases"] += 1
            pair["a"].update(tally_a.counts)
            pair["b"].update(tally_b.counts)
            pair["a_missed"] += tally_a.missed
            pair["b_missed"] += tally_b.missed

    models = []
    for (model_id, version, label), g in sorted(groups.items()):
        calls = conflict_calls[(model_id, version, label)]
        verdicts = g["verdicts"]
        rated = sum(verdicts[v.value] for v in _RATED)
        enough = label == "real" and rated >= min_decisions and len(g["cases"]) >= min_cases
        correct = verdicts[DecisionVerdict.CORRECT.value]
        models.append({
            "model_id": model_id,
            "model_version": version or None,
            "source": label,
            "outcomes": {o.value: g["outcomes"][o.value] for o in ModelRunOutcome if g["outcomes"][o.value]},
            "median_duration_ms": round(median(g["durations"])) if g["durations"] else None,
            "reviewed_cases": len(g["cases"]),
            "fully_reviewed_cases": g["complete_cases"],
            "reviewers": len(g["reviewers"]),
            "verdicts": {k: verdicts[k] for k in (*(v.value for v in DecisionVerdict), "disputed", "undecided")},
            "missed_records": g["missed"],
            # Radiologist decisions on conflicts this model was part of. Counts only, no share.
            "conflicts": {k: calls[k] for k in _CONFLICT_CALLS},
            # The model's own output, no decision needed: findings whose reading fields the check
            # uses, and those whose field went against the finding's own text (newest analysis per case).
            "self_check": g["self_check"],
            # Share of rated findings called correct. Needs enough real data; says nothing about misses.
            "correct_share": round(correct / rated, 3) if enough else None,
            "correct_share_ci95": [round(x, 3) for x in wilson(correct, rated)] if enough else None,
            "areas": [
                {
                    "by": by,
                    "name": name,
                    **{v.value: counted[v.value] for v in _RATED},
                    # A missed finding is free text without a code, so it only has a region.
                    "missed": counted["missed"] if by == "region" else None,
                }
                for (by, name), counted in sorted(g["areas"].items())
            ],
        })
    pairs = [
        {
            "a": {"model_id": a[0], "model_version": a[1] or None, "verdicts": dict(p["a"]), "missed_records": p["a_missed"]},
            "b": {"model_id": b[0], "model_version": b[1] or None, "verdicts": dict(p["b"]), "missed_records": p["b_missed"]},
            "source": a[2],
            "shared_cases": p["cases"],
        }
        for (a, b), p in sorted(paired.items())
    ]
    return {
        "min_decided_for_rate": min_decisions,
        "min_cases_for_rate": min_cases,
        "clinical_evidence": False,
        "models": models,
        "pairs": pairs,
    }
