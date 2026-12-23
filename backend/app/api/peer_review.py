"""Peer review (ikinci okuma) — see app.services.peer_review."""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.api.deps import get_container
from app.auth.deps import AuthPrincipal, require_auth, require_capability
from app.auth.rbac import CAP_CASE_READ, CAP_CLINIC_MANAGE, CAP_REVIEW
from app.auth.visibility import case_for_principal, without_lesion_masks
from app.container import AppContainer
from app.http_errors import api_error
from app.schemas.case import CaseRecord
from app.services.peer_review import (
    PeerReviewItem,
    PeerReviewPolicy,
    PeerReviewRequest,
    PeerReviewResult,
    PeerReviewSubmit,
)

router = APIRouter(prefix="/api/v1/peer-review", tags=["peer-review"], dependencies=[Depends(require_auth)])


def _clinic(principal: AuthPrincipal) -> str:
    """The manager's own clinic (vets hold clinic:manage for their own staff list, not this)."""
    if principal.via != "disabled" and principal.role != "clinic_owner":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=api_error("clinic_owner_only", "Bu ayarı klinik yöneticisi değiştirebilir."),
        )
    if not principal.clinic_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=api_error("clinic_required", "Bu ayar bir kliniğe aittir."),
        )
    return principal.clinic_id


@router.get("/policy", response_model=PeerReviewPolicy)
def get_policy(
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_CLINIC_MANAGE)),
) -> PeerReviewPolicy:
    return container.peer_review.policy(_clinic(principal))


@router.put("/policy", response_model=PeerReviewPolicy)
def put_policy(
    payload: PeerReviewPolicy,
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_CLINIC_MANAGE)),
) -> PeerReviewPolicy:
    saved = container.peer_review.save_policy(_clinic(principal), payload, actor=principal.subject)
    container.audit.record(
        event_type="peer_review.policy",
        actor=principal.subject,
        resource="/api/v1/peer-review/policy",
        detail=f"rate={saved.rate_percent}",
        clinic_id=principal.clinic_id,
    )
    return saved


@router.get("/results", response_model=list[PeerReviewResult])
def results(
    radiologist: Optional[str] = Query(default=None, max_length=200),
    days: int = Query(default=90, ge=1, le=365),
    all_scores: bool = Query(default=False),
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_CLINIC_MANAGE)),
) -> list[PeerReviewResult]:
    """Clinic manager: second reads that found a difference (or all with ``all_scores``)."""
    return container.peer_review.results(
        _clinic(principal), radiologist=radiologist, days=days, differences_only=not all_scores
    )


@router.get("/queue", response_model=list[PeerReviewItem])
def queue(
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> list[PeerReviewItem]:
    return container.peer_review.queue(principal=principal)


@router.post("/cases/{case_id}/request", response_model=CaseRecord)
def request_peer_review(
    case_id: str,
    payload: PeerReviewRequest,
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> CaseRecord:
    case = container.cases.get_case(case_id, principal=principal)
    return case_for_principal(container.peer_review.request(case, payload, principal=principal), principal)


@router.post("/cases/{case_id}", response_model=CaseRecord)
def submit_peer_review(
    case_id: str,
    payload: PeerReviewSubmit,
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> CaseRecord:
    case = container.cases.get_case(case_id, principal=principal)
    return without_lesion_masks(container.peer_review.submit(case, payload, principal=principal))
