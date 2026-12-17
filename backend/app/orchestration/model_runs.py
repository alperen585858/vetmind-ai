"""Builds the per-model run records of one analysis (see app/schemas/model_runs.py)."""

from __future__ import annotations

import time
from collections import Counter
from datetime import datetime, timezone
from typing import Any
from uuid import uuid4

from app.llm.finding_match import Reading, reading_of, same_reading
from app.models.normalizer import detect_potential_conflicts, location_key
from app.routing.capabilities import ModelCapability
from app.schemas.enums import SourceKind
from app.schemas.findings import Finding, StructuredFindings
from app.schemas.jobs import AnalysisJob
from app.schemas.model_input import ImagingModelInput
from app.schemas.model_runs import (
    ModelRun,
    ModelRunConflict,
    ModelRunError,
    ModelRunFindingRef,
    ModelRunMatch,
    ModelRunOutcome,
    NotRunReason,
    outcome_of,
    output_digest,
)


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

    def returned(self, model_id: str, output: StructuredFindings) -> None:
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
            **self._timing(),
        )

    def raised(
        self, model_id: str, exc: Exception, *, code: str, timed_out: bool, version: str | None
    ) -> None:
        declared, _ = self._declared(model_id)
        self._add(
            model_id,
            model_version=version or declared,
            outcome=ModelRunOutcome.TIMED_OUT if timed_out else ModelRunOutcome.FAILED,
            error=ModelRunError(code="timeout" if timed_out else code, error_type=type(exc).__name__),
            **self._timing(),
        )

    def not_run(self, model_id: str, reason: NotRunReason) -> None:
        self._add(model_id, outcome=ModelRunOutcome.NOT_RUN, not_run_reason=reason)


def conflicts_between_runs(runs: list[ModelRun]) -> list[ModelRunConflict]:
    """Conflicts among the original findings, with the same rules as fusion.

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
    return [
        ModelRunConflict(
            conflict_id=c.conflict_id,
            members=[origin[fid] for fid in c.finding_ids],
            reason_codes=c.reason_codes,
        )
        for c in detect_potential_conflicts(findings)
    ]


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
