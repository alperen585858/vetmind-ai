"""Records radiologist decisions on stored model runs (append-only)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, NoReturn
from uuid import uuid4

from fastapi import HTTPException, status

from app.auth.principal import AuthPrincipal
from app.orchestration.model_runs import conflict_rows
from app.schemas.case import CaseRecord
from app.schemas.enums import JobStatus
from app.schemas.findings import Finding, StructuredFindings
from app.schemas.model_decisions import DecidedRun, DecisionInput, ModelDecision, current_decisions
from app.schemas.model_runs import ModelConflictRow, ModelRun, ModelRunOutcome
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
    elif body.kind == "conflict":
        row = next((r for r in conflict_rows(list(runs.values())) if r.key == body.conflict_key), None)
        if row is None:
            _fail(status.HTTP_404_NOT_FOUND, "No such conflict in this analysis.")
        models = {m.model_id for m in row.members}
        if body.right_model_id and body.right_model_id not in models:
            _fail(422, "The model chosen is not part of this conflict.")
        thread_id = conflict_thread(body.job_id, row.key)
        decided = tuple(_decided(r) for r in runs.values() if r.model_id in models)
        fields = {
            "conflict_key": row.key,
            "conflict_choice": None if body.withdraw else body.conflict_choice,
            "right_model_id": None if body.withdraw else body.right_model_id,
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
        verdict=None if body.withdraw or body.kind != "finding" else body.verdict,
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


def conflict_thread(job_id: str, key: str) -> str:
    return f"{job_id}/{key}"


def resolved_keys(job_id: str, decisions: list[ModelDecision]) -> set[str]:
    """Conflict rows of this analysis that some reviewer has a current decision on."""
    return {
        d.conflict_key
        for d in current_decisions(decisions)
        if d.kind == "conflict" and d.job_id == job_id and d.conflict_key
    }


def unresolved_rows(
    job_id: str, rows: list[ModelConflictRow], decisions: list[ModelDecision]
) -> list[ModelConflictRow]:
    done = resolved_keys(job_id, decisions)
    return [r for r in rows if r.key not in done]


def report_source_job_id(repo: CaseRepository, case: CaseRecord) -> str | None:
    """The analysis the current draft rests on: the latest one, once it completed.

    While a re-analysis is queued or running, and after it was cancelled or failed, the earlier
    draft stays: the conflicts of the newest completed analysis still stand. None completed: the
    latest one, as it is.
    """
    latest = case.latest_job_id
    job = repo.get_job(latest) if latest else None
    if job is not None and job.status == JobStatus.COMPLETED:
        return latest
    past = [repo.get_job(job_id) for job_id in repo.list_model_runs(case.case_id)]
    done = [j for j in past if j is not None and j.status == JobStatus.COMPLETED]
    newest = max(done, key=lambda j: (j.started_at.timestamp() if j.started_at else 0.0, j.job_id), default=None)
    return newest.job_id if newest else latest


def open_conflicts_for_approval(repo: CaseRepository, case: CaseRecord) -> list[ModelConflictRow]:
    """Conflict rows of the analysis behind the draft that no reviewer has decided."""
    case_id, job_id = case.case_id, report_source_job_id(repo, case)
    if not job_id:
        return []
    runs = repo.list_model_runs(case_id).get(job_id, [])
    if not runs:
        return []
    return unresolved_rows(job_id, conflict_rows(runs), repo.list_model_decisions(case_id))


@dataclass(frozen=True)
class DecidedView:
    """The findings the draft writer gets once radiologist conflict decisions are applied."""

    findings: StructuredFindings
    # Decisions that removed at least one reading (model chosen, or neither).
    applied: tuple[ModelDecision, ...] = ()
    # The findings taken out: a rewrite must also drop them from the previous draft.
    ruled_out: tuple[Finding, ...] = ()


def decided_findings_view(
    findings: StructuredFindings, runs: list[ModelRun], decisions: list[ModelDecision], job_id: str
) -> DecidedView:
    """Drop the readings a radiologist ruled out in a model conflict, for the writer only.

    One model held: the other models' findings of that conflict row go. Neither held: all of them
    go. "Cannot tell" and undecided rows stay as they are, so the writer keeps hedging them. When
    reviewers disagree, the newest current decision counts. The stored findings never change: the
    caller passes a copy. The AI never picks a side here; it only follows the radiologist.
    """
    latest: dict[str, ModelDecision] = {}
    for d in sorted(current_decisions(decisions), key=lambda d: (d.created_at, d.decision_id)):
        if d.kind == "conflict" and d.job_id == job_id and d.conflict_key:
            latest[d.conflict_key] = d
    drop: set[str] = set()
    applied: list[ModelDecision] = []
    for row in conflict_rows(runs):
        decision = latest.get(row.key)
        if decision is None or decision.conflict_choice not in ("model", "none"):
            continue
        losers = {
            (m.model_id, m.finding_id)
            for m in row.members
            if decision.conflict_choice == "none" or m.model_id != decision.right_model_id
        }
        # Fused ids are the models' own, or "<id>--<model>" when two models used the same id.
        gone = {
            f.finding_id
            for f in findings.findings
            for model, fid in losers
            if f.source_model == model and f.finding_id in (fid, f"{fid}--{model}")
        }
        if gone:
            drop |= gone
            applied.append(decision)
    if not drop:
        return DecidedView(findings)
    ruled_out = tuple(f for f in findings.findings if f.finding_id in drop)
    conflicts = []
    for c in findings.potential_conflicts or []:
        ids = [i for i in c.finding_ids if i not in drop]
        readings = None
        if c.readings:
            readings = {k: [i for i in v if i not in drop] for k, v in c.readings.items()}
            readings = {k: v for k, v in readings.items() if v}
        if len(ids) < 2 or (c.readings and len(readings or {}) < 2):
            continue  # one reading left: no longer a conflict for the writer
        conflicts.append(c.model_copy(update={"finding_ids": ids, "readings": readings}))
    view = findings.model_copy(
        update={
            "findings": [f for f in findings.findings if f.finding_id not in drop],
            "potential_conflicts": conflicts,
        }
    )
    return DecidedView(view, tuple(applied), ruled_out)


def conflict_decision_note(view: DecidedView, limit: int = 8) -> str:
    """Instruction for the draft writer once decisions were applied. Names no reviewer.

    The previous draft was written before the decision and may still state a ruled-out reading,
    so the ruled-out readings are listed for removal.
    """
    lines = [
        f"Radyolog, modellerin çeliştiği {len(view.applied)} bulguda hangi okumanın geçerli olduğuna "
        "karar verdi. Kararı radyolog verdi: taslakta yapay zekâ seçmiş gibi yazmayın ve bu konuda "
        "başka bir olasılık uydurmayın. Radyoloğun reddettiği aşağıdaki okumalar önceki taslakta "
        "geçiyorsa çıkarın; bulgu olarak yazmayın:"
    ]
    for f in view.ruled_out[:limit]:
        place = f" ({f.anatomical_location})" if f.anatomical_location else ""
        lines.append(f"- {f.description[:200]}{place}")
    return "\n".join(lines)
