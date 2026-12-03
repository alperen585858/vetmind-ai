"""Radiologist decisions on model outputs, and the admin summary built from them."""

from fastapi import APIRouter, Depends, status

from app.api.deps import get_case_service, get_container
from app.auth.deps import AuthPrincipal, require_auth, require_capability
from app.auth.rbac import CAP_ADMIN, CAP_REVIEW
from app.container import AppContainer
from app.evaluation.model_review import CaseReview, summarize_reviews
from app.schemas.model_decisions import DecisionInput, ModelDecision, ModelDecisionView
from app.security.audit import AuditOutcome
from app.services.case_service import CaseService
from app.services.model_decisions import record_decision

router = APIRouter(prefix="/api/v1", tags=["model-decisions"], dependencies=[Depends(require_auth)])


def _view(decision: ModelDecision, principal: AuthPrincipal) -> ModelDecisionView:
    return ModelDecisionView(**dict(decision), mine=decision.reviewer_id == principal.subject)


@router.get("/cases/{case_id}/model-decisions", response_model=list[ModelDecisionView])
def list_decisions(
    case_id: str,
    service: CaseService = Depends(get_case_service),
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> list[ModelDecisionView]:
    """Whole history, oldest first: changed and withdrawn decisions are included."""
    service.get_case(case_id, principal=principal)
    return [_view(d, principal) for d in container.repo.list_model_decisions(case_id)]


@router.post(
    "/cases/{case_id}/model-decisions", response_model=ModelDecisionView, status_code=status.HTTP_201_CREATED
)
def add_decision(
    case_id: str,
    body: DecisionInput,
    service: CaseService = Depends(get_case_service),
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> ModelDecisionView:
    service.get_case(case_id, principal=principal)
    decision = record_decision(container.repo, case_id, body, principal)
    if container.audit is not None:
        container.audit.record(
            event_type="model.decision",
            actor=principal.subject,
            resource=f"{case_id}:{decision.decision_id}",
            outcome=AuditOutcome.SUCCESS,
            clinic_id=principal.clinic_id,
            detail=f"{decision.kind}:{'withdrawn' if decision.withdrawn else (decision.verdict.value if decision.verdict else 'recorded')}",
        )
    return _view(decision, principal)


@router.get("/models/review-summary")
def review_summary(
    container: AppContainer = Depends(get_container),
    _auth: AuthPrincipal = Depends(require_capability(CAP_ADMIN)),
) -> dict:
    """Counts per model from radiologist decisions. No notes, texts or case ids."""
    reviews = []
    for case in container.repo.list_cases():
        runs = container.repo.list_model_runs(case.case_id)
        if runs:
            reviews.append(CaseReview(case.case_id, runs, container.repo.list_model_decisions(case.case_id)))
    settings = container.settings
    return summarize_reviews(
        reviews, min_decisions=settings.review_min_decisions, min_cases=settings.review_min_cases
    )
