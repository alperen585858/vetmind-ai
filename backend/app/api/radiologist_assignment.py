"""System admin: rules that assign a radiologist to each case automatically."""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app.api.deps import get_container
from app.auth.deps import AuthPrincipal, require_auth, require_capability
from app.auth.rbac import CAP_ADMIN
from app.container import AppContainer
from app.http_errors import api_error
from app.security.audit import AuditOutcome
from app.services.radiologist_assignment import AssignmentPolicy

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
