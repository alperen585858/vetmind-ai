"""Critical results and follow-up imaging recall (see app.services.care_alerts)."""

from __future__ import annotations

from fastapi import APIRouter, Depends

from app.api.deps import get_container
from app.auth.deps import AuthPrincipal, require_auth, require_capability
from app.auth.rbac import CAP_CASE_READ, CAP_REVIEW
from app.auth.visibility import case_for_principal
from app.container import AppContainer
from app.schemas.case import CaseOutcomeUpdate, CaseRecord
from app.services.care_alerts import CareOverview, CriticalWithdraw, FollowUpDismiss

router = APIRouter(prefix="/api/v1/care", tags=["care"], dependencies=[Depends(require_auth)])


@router.get("/overview", response_model=CareOverview)
def care_overview(
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> CareOverview:
    return container.cases.care_overview(principal=principal)


@router.post("/cases/{case_id}/critical/ack", response_model=CaseRecord)
def acknowledge_critical(
    case_id: str,
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> CaseRecord:
    return case_for_principal(container.cases.acknowledge_critical(case_id, principal=principal), principal)


@router.post("/cases/{case_id}/critical/withdraw", response_model=CaseRecord)
def withdraw_critical(
    case_id: str,
    payload: CriticalWithdraw,
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> CaseRecord:
    return case_for_principal(container.cases.withdraw_critical(case_id, payload, principal=principal), principal)


@router.post("/cases/{case_id}/follow-up/dismiss", response_model=CaseRecord)
def dismiss_follow_up(
    case_id: str,
    payload: FollowUpDismiss,
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> CaseRecord:
    return case_for_principal(container.cases.dismiss_follow_up(case_id, payload, principal=principal), principal)


@router.post("/cases/{case_id}/follow-up/reopen", response_model=CaseRecord)
def reopen_follow_up(
    case_id: str,
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> CaseRecord:
    return case_for_principal(container.cases.reopen_follow_up(case_id, principal=principal), principal)


@router.put("/cases/{case_id}/outcome", response_model=CaseRecord)
def record_outcome(
    case_id: str,
    payload: CaseOutcomeUpdate,
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> CaseRecord:
    """The clinic tells what surgery, pathology or the course showed; the radiologist is told."""
    return case_for_principal(container.cases.record_outcome(case_id, payload, principal=principal), principal)
