"""Records radiologist decisions on stored model runs (append-only)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, NoReturn
from uuid import uuid4

from fastapi import HTTPException, status

from app.auth.principal import AuthPrincipal
from app.schemas.model_decisions import DecidedRun, DecisionInput, ModelDecision, current_decisions
from app.schemas.model_runs import ModelRun, ModelRunOutcome
from app.security.audit import new_event_id
from app.services.repository import CaseRepository

# Models that gave an answer. A failed or not-run model cannot have missed a finding.
ANSWERED = frozenset({ModelRunOutcome.FINDINGS, ModelRunOutcome.NO_FINDINGS, ModelRunOutcome.INCONCLUSIVE})


def _fail(code: int, detail: str) -> NoReturn:
    raise HTTPException(status_code=code, detail=detail)


def _decided(run: ModelRun) -> DecidedRun:
    return DecidedRun(
        run_id=run.run_id,
        model_id=run.model_id,
        model_version=run.model_version,
        declared_source_kind=run.declared_source_kind,
        source_kind=run.source_kind,
        output_sha256=run.output_sha256,
    )


def record_decision(
    repo: CaseRepository, case_id: str, body: DecisionInput, principal: AuthPrincipal
) -> ModelDecision:
    """Caller has already been checked for access to the case."""
    runs = {r.run_id: r for r in repo.list_model_runs(case_id).get(body.job_id, [])}
    if not runs:
        _fail(status.HTTP_404_NOT_FOUND, "No model runs for this analysis.")
    mine = [d for d in repo.list_model_decisions(case_id) if d.reviewer_id == principal.subject]
    current = {d.thread_id: d for d in current_decisions(mine)}

    if body.kind == "finding":
        run = runs.get(body.run_id or "")
        findings = run.output.findings if run and run.output and run.outcome in ANSWERED else []
        if run is None or body.finding_index is None or body.finding_index >= len(findings):
            _fail(status.HTTP_404_NOT_FOUND, "No such finding in this analysis.")
        finding = findings[body.finding_index]
        thread_id = f"{run.run_id}#{body.finding_index}"
        decided: tuple[DecidedRun, ...] = (_decided(run),)
        fields: dict[str, Any] = {
            "finding_index": body.finding_index,
            "finding_id": finding.finding_id,
            "finding_code": finding.finding_code,
        }
    else:
        thread_id = body.thread_id or f"missed-{uuid4().hex[:12]}"
        previous = current.get(thread_id)
        if body.thread_id and (previous is None or previous.kind != "missed" or previous.job_id != body.job_id):
            _fail(status.HTTP_404_NOT_FOUND, "No such missed finding of yours.")
        ids = list(dict.fromkeys(body.missed_by_run_ids))
        if any(i not in runs or runs[i].outcome not in ANSWERED for i in ids):
            _fail(422, "Only a model that gave an answer can miss a finding.")
        decided = tuple(_decided(runs[i]) for i in ids) or (previous.runs if previous else ())
        fields = {"missed": body.missed or (previous.missed if previous else None)}

    previous = current.get(thread_id)
    if body.withdraw and previous is None:
        _fail(status.HTTP_409_CONFLICT, "There is no decision to withdraw.")
    decision = ModelDecision(
        decision_id=new_event_id().replace("aud-", "dec-", 1),
        thread_id=thread_id,
        case_id=case_id,
        job_id=body.job_id,
        kind=body.kind,
        runs=decided,
        verdict=None if body.withdraw or body.kind == "missed" else body.verdict,
        note=body.note,
        withdrawn=body.withdraw,
        replaces=previous.decision_id if previous else None,
        reviewer_id=principal.subject,
        reviewer_role=principal.role,
        created_at=datetime.now(timezone.utc),
        **fields,
    )
    repo.add_model_decision(decision)
    return decision
