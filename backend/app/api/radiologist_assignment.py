"""System admin: rules that assign a radiologist to each case automatically."""

from __future__ import annotations

from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field

from app.api.deps import get_container
from app.auth.deps import AuthPrincipal, require_auth, require_capability
from app.auth.rbac import CAP_ADMIN
from app.auth.visibility import case_for_principal
from app.container import AppContainer
from app.http_errors import api_error
from app.schemas.case import CaseAssignmentUpdate, CaseRecord
from app.schemas.enums import CaseLifecycleStatus
from app.security.audit import AuditOutcome
from app.services.radiologist_assignment import AssignmentPolicy, on_leave

router = APIRouter(
    prefix="/api/v1/admin/radiologist-assignment",
    tags=["radiologist-assignment"],
    dependencies=[Depends(require_auth), Depends(require_capability(CAP_ADMIN))],
)


class AssignableRadiologist(BaseModel):
    email: str
    display_name: Optional[str] = None
    clinic_id: Optional[str] = None
    open_cases: int = 0
    # Set only while the leave lasts.
    away_until: Optional[date] = None


class AssignmentSettings(BaseModel):
    policy: AssignmentPolicy
    radiologists: list[AssignableRadiologist]


def _settings(container: AppContainer) -> AssignmentSettings:
    assigner = container.radiologist_assigner
    load = assigner._open_load()  # noqa: SLF001 — same count the balancer uses
    people = [
        AssignableRadiologist(
            email=u.email,
            display_name=u.display_name,
            clinic_id=u.clinic_id,
            open_cases=load.get(u.email, 0),
            away_until=u.away_until if on_leave(u.away_until) else None,
        )
        for u in assigner._radiologists()  # noqa: SLF001
    ]
    return AssignmentSettings(policy=assigner.policy(), radiologists=people)


@router.get("", response_model=AssignmentSettings)
def get_assignment(container: AppContainer = Depends(get_container)) -> AssignmentSettings:
    return _settings(container)


@router.put("", response_model=AssignmentSettings)
def save_assignment(
    policy: AssignmentPolicy,
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_auth),
) -> AssignmentSettings:
    try:
        container.radiologist_assigner.save_policy(policy, actor=principal.subject)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=api_error("assignment_invalid", str(exc))) from exc
    container.audit.record(
        event_type="admin.radiologist_assignment",
        actor=principal.subject,
        resource="radiologist-assignment",
        outcome=AuditOutcome.SUCCESS,
        detail=f"enabled={policy.enabled} rules={len(policy.rules)} balance={policy.balance_rest}",
    )
    return _settings(container)


# ------------------------------------------------------------------ change one case's radiologist

case_router = APIRouter(prefix="/api/v1/cases", tags=["radiologist-assignment"], dependencies=[Depends(require_auth)])

_REASSIGN_ROLES = {"admin", "clinic_owner", "vet", "expert", "service", "demo"}
_CLOSED = {
    CaseLifecycleStatus.APPROVED,
    CaseLifecycleStatus.REJECTED,
    CaseLifecycleStatus.CANCELLED,
}


class ReassignRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reviewer_id: str = Field(min_length=3, max_length=254)
    reason: Optional[str] = Field(default=None, max_length=280)


def _allowed(principal: AuthPrincipal) -> None:
    if principal.role not in _REASSIGN_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=api_error("reassign_forbidden", "Radyolog değiştirme yetkiniz yok."),
        )


@case_router.get("/{case_id}/assignable-reviewers", response_model=list[AssignableRadiologist])
def assignable_reviewers(
    case_id: str,
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_auth),
) -> list[AssignableRadiologist]:
    """Radiologists who may take this case (active, and able to see its clinic)."""
    _allowed(principal)
    case = container.cases.get_case(case_id, principal=principal)
    assigner = container.radiologist_assigner
    allowed = set(assigner.candidates(case))
    load = assigner._open_load()  # noqa: SLF001
    return [
        AssignableRadiologist(
            email=u.email,
            display_name=u.display_name,
            clinic_id=u.clinic_id,
            open_cases=load.get(u.email, 0),
            away_until=u.away_until if on_leave(u.away_until) else None,
        )
        for u in assigner._radiologists()  # noqa: SLF001
        if u.email in allowed
    ]


@case_router.post("/{case_id}/reassign", response_model=CaseRecord)
def reassign_case(
    case_id: str,
    payload: ReassignRequest,
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_auth),
) -> CaseRecord:
    """Give an open case to another radiologist. The new one is notified; the change is logged."""
    _allowed(principal)
    case = container.cases.get_case(case_id, principal=principal)
    if case.status in _CLOSED:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=api_error("case_closed", "Sonuçlanmış vakanın radyoloğu değiştirilemez."),
        )
    target = payload.reviewer_id.strip().lower()
    if target not in set(container.radiologist_assigner.candidates(case)):
        raise HTTPException(
            status_code=422,
            detail=api_error("reviewer_not_allowed", "Bu radyolog bu vakayı alamaz (pasif veya başka klinikte)."),
        )
    previous = case.assigned_reviewer_id
    # A radiologist may hand on their own (or an unassigned) case, not take a colleague's away;
    # moving someone else's case is the clinic's call (vet / clinic owner / admin).
    if principal.role == "expert" and previous and previous.lower() != principal.subject.lower():
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=api_error("reassign_not_own_case", "Yalnızca size atanmış vakayı devredebilirsiniz."),
        )
    if previous == target:
        return case_for_principal(case, principal)

    detail = f"{previous or '—'} → {target}" + (f" · {payload.reason.strip()}" if payload.reason and payload.reason.strip() else "")
    saved = container.cases.update_assignment(
        case_id,
        CaseAssignmentUpdate(assigned_reviewer_id=target),
        principal=principal,
        activity_kind="radiologist_reassigned",
        activity_detail=detail,
    )
    container.audit.record(
        event_type="case.reassign",
        actor=principal.subject,
        resource=case_id,
        outcome=AuditOutcome.SUCCESS,
        clinic_id=saved.clinic_id,
        detail=detail,
    )
    return case_for_principal(saved, principal)
