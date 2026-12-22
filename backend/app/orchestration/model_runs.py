"""Builds the per-model run records of one analysis (see app/schemas/model_runs.py)."""

from __future__ import annotations

import hashlib
import logging
import time
from collections import Counter
from datetime import datetime, timezone
from itertools import combinations
from typing import Any, Iterable, Literal
from uuid import uuid4

from app.llm.consistency import names_one_side, place_without_sides
from app.llm.finding_match import Reading, reading_of, same_reading
from app.models.normalizer import detect_potential_conflicts, location_key
from app.routing.capabilities import ModelCapability
from app.schemas.enums import SourceKind
from app.schemas.findings import ConflictReasonCode, Finding, StructuredFindings
from app.schemas.jobs import AnalysisJob
from app.schemas.model_input import ImagingModelInput
from app.schemas.model_runs import (
    ModelConflictRow,
    ModelRun,
    ModelRunConflict,
    ModelRunDoubt,
    ModelRunError,
    ModelRunFindingRef,
    ModelRunMatch,
    ModelRunOutcome,
    NotRunReason,
    outcome_of,
    output_digest,
)
from app.schemas.reading_trace import ReadingTrace

_log = logging.getLogger(__name__)


def reading_trace_of(adapter: object) -> ReadingTrace | None:
    """The adapter's record of its last analysis on this thread. Never fails an analysis."""
    try:
        trace = getattr(adapter, "reading_trace", None)
    except Exception:  # noqa: BLE001 — a record is lost, the reading is not
        _log.warning("reading trace could not be built", exc_info=True)
        return None
    return trace if isinstance(trace, ReadingTrace) else None


class ModelRunRecorder:
    def __init__(
        self,
        job: AnalysisJob,
        capabilities: dict[str, ModelCapability],
        model_input: ImagingModelInput | None,
    ) -> None:
        self._job = job
        self._caps = capabilities
        self._common: dict[str, Any] = {"job_id": job.job_id, "case_id": job.case_id}
        if model_input is not None:
            selection = model_input.selection
            self._common.update(
                input_schema_version=model_input.schema_version,
                input_series_uids=tuple(selection.series_instance_uids) if selection else (),
                pixel_analysis_authorized=model_input.pixel_analysis_authorized,
            )
        self._started_at: datetime | None = None
        self._t0 = 0.0

    def start(self) -> None:
        self._started_at = datetime.now(timezone.utc)
        self._t0 = time.perf_counter()

    def _declared(self, model_id: str) -> tuple[str | None, SourceKind | None]:
        cap = self._caps.get(model_id)
        return (cap.model_version, cap.source_kind) if cap else (None, None)

    def _add(self, model_id: str, **fields: Any) -> None:
        version, kind = self._declared(model_id)
        data = {"model_version": version, **self._common, **fields}
        self._job.model_runs = [
            *self._job.model_runs,
            ModelRun(run_id=f"run-{uuid4().hex[:12]}", model_id=model_id, declared_source_kind=kind, **data),
        ]

    def _timing(self) -> dict[str, Any]:
        return {
            "started_at": self._started_at,
            "completed_at": datetime.now(timezone.utc),
            "duration_ms": max(0, round((time.perf_counter() - self._t0) * 1000)),
        }

    def returned(
        self, model_id: str, output: StructuredFindings, *, reading_trace: ReadingTrace | None = None
    ) -> None:
        """Store a deep copy: fusion, evidence rendering and review change the original."""
        kept = output.model_copy(deep=True)
        outcome = outcome_of(kept)
        self._add(
            model_id,
            model_version=kept.source_model_version,
            source_kind=kept.source_kind,
            outcome=outcome,
            execution_status=kept.execution_status,
            error=ModelRunError(code="reported_failed") if outcome == ModelRunOutcome.FAILED else None,
            output=kept,
            output_sha256=output_digest(kept),
            reading_trace=reading_trace,
            **self._timing(),
        )

    def raised(
        self,
        model_id: str,
        exc: Exception,
        *,
        code: str,
        timed_out: bool,
        version: str | None,
        reading_trace: ReadingTrace | None = None,
    ) -> None:
        declared, _ = self._declared(model_id)
        self._add(
            model_id,
            model_version=version or declared,
            outcome=ModelRunOutcome.TIMED_OUT if timed_out else ModelRunOutcome.FAILED,
            error=ModelRunError(code="timeout" if timed_out else code, error_type=type(exc).__name__),
            reading_trace=reading_trace,
            **self._timing(),
        )

    def not_run(self, model_id: str, reason: NotRunReason) -> None:
        self._add(model_id, outcome=ModelRunOutcome.NOT_RUN, not_run_reason=reason)


_Read = tuple[ModelRunFindingRef, Reading]


def _same_text(runs: list[ModelRun]) -> list[list[_Read]]:
    """Findings with the same code and location text, as the Models tab puts them in one row."""
    groups: dict[tuple[str, str], list[_Read]] = {}
    for run in runs:
        if run.output is None or run.outcome == ModelRunOutcome.FAILED:
            continue
        for finding in run.output.findings:
            key = (finding.finding_code.strip().lower(), location_key(finding.anatomical_location))
            ref = ModelRunFindingRef(model_id=run.model_id, finding_id=finding.finding_id)
            groups.setdefault(key, []).append((ref, reading_of(finding)))
    return [group for group in groups.values() if len({ref.model_id for ref, _ in group}) > 1]


def _sides_by_model(group: list[_Read]) -> list[frozenset[str]]:
    """Sides each model names in the group, text first. Models that name none are left out."""
    sides: dict[str, frozenset[str]] = {}
    for ref, reading in group:
        sides[ref.model_id] = sides.get(ref.model_id, frozenset()) | reading.sides
    return [s for s in sides.values() if s]


def _same_place(runs: list[ModelRun]) -> list[list[_Read]]:
    """Findings with the same code at the same place once sides are taken out of the location text.

    "Sol frontal lob" and "Sağ frontal lob" meet here. A finding whose location names no side stays
    only where another finding has its very location text: it never joins left and right.
    """
    groups: dict[tuple[str, str], list[tuple[_Read, str]]] = {}
    for run in runs:
        if run.output is None or run.outcome == ModelRunOutcome.FAILED:
            continue
        for finding in run.output.findings:
            key = (finding.finding_code.strip().lower(), place_without_sides(finding.anatomical_location))
            ref = ModelRunFindingRef(model_id=run.model_id, finding_id=finding.finding_id)
            groups.setdefault(key, []).append(((ref, reading_of(finding)), location_key(finding.anatomical_location)))
    out: list[list[_Read]] = []
    for group in groups.values():
        texts = {text for _, text in group}
        if len(texts) > 1:  # several location texts: keep those that name a side, and their twins
            named = {text for _, text in group if names_one_side(text)}
            group = [(read, text) for read, text in group if text in named]
        if len({read[0].model_id for read, _ in group}) > 1:
            out.append([read for read, _ in group])
    return out


def _side_conflicts(runs: list[ModelRun], known: list[ModelRunConflict]) -> list[ModelRunConflict]:
    """Opposite sides the fused fields do not show: named in the descriptions, or in location texts
    that differ only by the side ("Sol frontal lob" / "Sağ frontal lob")."""
    code = ConflictReasonCode.OPPOSING_LATERALITY.value
    seen = [{(m.model_id, m.finding_id) for m in c.members} for c in known if code in c.reason_codes]
    out: list[ModelRunConflict] = []
    # Same location text first, as before sides in places counted; then texts that differ only by side.
    for group in _same_text(runs) + _same_place(runs):
        sides = _sides_by_model(group)
        if not any(not a & b for a, b in combinations(sides, 2)):
            continue
        members = {(ref.model_id, ref.finding_id) for ref, _ in group}
        if any(members <= s for s in seen):
            continue
        seen.append(members)
        out.append(ModelRunConflict(
            conflict_id=f"side-{len(out) + 1}",
            members=[ref for ref, _ in group],
            reason_codes=[ConflictReasonCode.MULTI_MODEL.value, code],
        ))
    return out


def doubts_between_runs(runs: list[ModelRun], conflicts: list[ModelRunConflict]) -> list[ModelRunDoubt]:
    """Same code and place, yet one text names other sides or may deny it: never "the same finding"."""
    taken = {(m.model_id, m.finding_id) for c in conflicts for m in c.members}
    out: list[ModelRunDoubt] = []
    for group in _same_text(runs):
        group = [(ref, r) for ref, r in group if (ref.model_id, ref.finding_id) not in taken]
        reasons: list[Literal["different_side", "may_be_denied"]] = []
        if len(set(_sides_by_model(group))) > 1:
            reasons.append("different_side")
        if len({r.denies for _, r in group}) > 1:
            reasons.append("may_be_denied")
        if reasons and len({ref.model_id for ref, _ in group}) > 1:
            out.append(ModelRunDoubt(members=[ref for ref, _ in group], reason_codes=reasons))
    return out


def conflicts_between_runs(runs: list[ModelRun]) -> list[ModelRunConflict]:
    """Conflicts among the original findings: the rules of fusion, and opposite sides in the texts.

    Computed from the stored originals on each read, so it also works for older analyses and does
    not depend on the fused record. Findings get run-scoped ids: models may reuse each other's ids.
    """
    findings: list[Finding] = []
    origin: dict[str, ModelRunFindingRef] = {}
    for run in runs:
        if run.output is None or run.outcome == ModelRunOutcome.FAILED:
            continue
        for i, finding in enumerate(run.output.findings):
            key = f"{run.run_id}#{i}"
            origin[key] = ModelRunFindingRef(model_id=run.model_id, finding_id=finding.finding_id)
            # detect_potential_conflicts marks the findings it is given: give it copies.
            findings.append(finding.model_copy(update={"finding_id": key}))
    conflicts = [
        ModelRunConflict(
            conflict_id=c.conflict_id,
            members=[origin[fid] for fid in c.finding_ids],
            reason_codes=c.reason_codes,
        )
        for c in detect_potential_conflicts(findings)
    ]
    return conflicts + _side_conflicts(runs, conflicts)


_ANSWERED = frozenset({ModelRunOutcome.FINDINGS, ModelRunOutcome.NO_FINDINGS, ModelRunOutcome.INCONCLUSIVE})


# Bump when ``conflicting_findings`` (or the conflicts it counts) changes what is a conflict:
# at startup, waiting cases counted with an older rule are counted again (#401).
# 2: opposite sides named only in the location text ("Sol frontal lob" / "Sağ frontal lob").
# 3: more words for a side ("solundan", "sağlı sollu"); a projection or the direction of a shift is no place.
# 4: the worklist mark counts rows still awaiting a radiologist decision (decided rows drop out).
CONFLICT_RULE = 4


def conflict_key(members: Iterable[tuple[str, str]]) -> str:
    """Fixed id of a conflict row: the same (model, finding) pairs always give the same key."""
    text = "\n".join(f"{model}\t{finding}" for model, finding in sorted(set(members)))
    return "mc-" + hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def conflict_rows(
    runs: list[ModelRun], conflicts: list[ModelRunConflict] | None = None
) -> list[ModelConflictRow]:
    """Conflict rows between two or more models, as the Models tab shows them.

    Same rule as ``agreementOf`` in src/features/expert/lib/modelRuns.ts: conflicts that share a
    finding are one row, and a model that contradicts only itself does not count.
    """
    answered = {r.model_id for r in runs if r.outcome in _ANSWERED}
    rows: list[tuple[set[tuple[str, str]], set[str]]] = []
    for conflict in conflicts_between_runs(runs) if conflicts is None else conflicts:
        row = {(m.model_id, m.finding_id) for m in conflict.members}
        reasons = set(conflict.reason_codes)
        touching = [r for r in rows if r[0] & row]
        rows = [r for r in rows if not r[0] & row] + [
            (row.union(*(t[0] for t in touching)), reasons.union(*(t[1] for t in touching)))
        ]
    return [
        ModelConflictRow(
            key=conflict_key(row),
            members=[ModelRunFindingRef(model_id=m, finding_id=f) for m, f in sorted(row)],
            reason_codes=sorted(reasons),
        )
        for row, reasons in rows
        if len({model for model, _ in row if model in answered}) > 1
    ]


def conflicting_findings(runs: list[ModelRun]) -> int:
    """Number of conflict rows between two or more models (see ``conflict_rows``)."""
    return len(conflict_rows(runs))


def matches_between_runs(runs: list[ModelRun], conflicts: list[ModelRunConflict]) -> list[ModelRunMatch]:
    """Findings of two or more models that differ in wording but not in kind and place.

    Findings with the same code and location text stay together. Every finding of a match agrees
    with every other one: "left" and "right" never meet through a third finding that names no side.
    Findings in a conflict are left to the conflict.
    """
    taken = {(m.model_id, m.finding_id) for c in conflicts for m in c.members}
    same_text: dict[tuple[str, str], list[tuple[ModelRunFindingRef, Reading]]] = {}
    for run in runs:
        if run.output is None or run.outcome == ModelRunOutcome.FAILED:
            continue
        times = Counter(f.finding_id for f in run.output.findings)
        for finding in run.output.findings:
            # An id the model used twice does not say which finding is meant.
            if (run.model_id, finding.finding_id) in taken or times[finding.finding_id] > 1:
                continue
            key = (finding.finding_code.strip().lower(), location_key(finding.anatomical_location))
            ref = ModelRunFindingRef(model_id=run.model_id, finding_id=finding.finding_id)
            same_text.setdefault(key, []).append((ref, reading_of(finding)))
    by_family: dict[str, list[list[list[tuple[ModelRunFindingRef, Reading]]]]] = {}
    for unit in same_text.values():
        if not all(same_reading(a, b) for i, (_, a) in enumerate(unit) for _, b in unit[i:]):
            continue
        groups = by_family.setdefault(unit[0][1].family, [])
        for group in groups:
            if all(same_reading(a, b) for other in group for _, a in other for _, b in unit):
                group.append(unit)
                break
        else:
            groups.append([unit])
    joined = [group for groups in by_family.values() for group in groups if len(group) > 1]
    return [
        ModelRunMatch(members=[ref for unit in group for ref, _ in unit])
        for group in joined
        if len({ref.model_id for unit in group for ref, _ in unit}) > 1
    ]
