"""Radiologist decisions on model outputs, and the admin summary built from them."""

import logging
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import Response

from app.api.deps import get_case_service, get_container
from app.auth.deps import AuthPrincipal, require_auth, require_capability
from app.auth.rbac import CAP_ADMIN, CAP_REVIEW
from app.container import AppContainer
from app.evaluation.decision_regression import RegressionResult, RegressionResultView
from app.evaluation.model_review import CaseReview, summarize_reviews
from app.evaluation.phantom_benchmark import RESULT_PREFIX, PhantomBenchmarkRun, PhantomBenchmarkView, view
from app.evaluation.reading_rules import RESULT_PREFIX as RULES_PREFIX
from app.evaluation.reading_rules import Scorecard, ScorecardView
from app.evaluation.reading_rules import view as scorecard_view
from app.http_errors import api_error
from app.schemas.model_decisions import DecisionInput, ModelDecision, ModelDecisionView
from app.security.audit import AuditOutcome
from app.services.case_service import CaseService
from app.services.model_decisions import record_decision

log = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1", tags=["model-decisions"], dependencies=[Depends(require_auth)])

# Written by scripts/decision_regression.py; git ignores the folder.
REGRESSION_RUNS_DIR = Path(__file__).resolve().parents[2] / "eval" / "vrm" / "runs"
# Written by scripts/phantom_benchmark.py on drawn images only; committed like the other results.
PHANTOM_RUNS_DIR = Path(__file__).resolve().parents[2] / "eval" / "results"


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
    if decision.kind == "conflict":
        # The worklist mark counts conflicts awaiting a decision; the decision stands even if
        # the recount fails (the next start counts again).
        try:
            service.analysis.refresh_model_conflict(case_id)
        except Exception:
            log.warning("model conflict mark of a case not counted again", exc_info=True)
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
    reviews = [
        CaseReview(case_id, runs, decisions)
        for case_id, (runs, decisions) in container.repo.list_model_reviews().items()
        if runs
    ]
    settings = container.settings
    return summarize_reviews(
        reviews, min_decisions=settings.review_min_decisions, min_cases=settings.review_min_cases
    )


@router.get("/models/regression/latest", response_model=RegressionResultView)
def latest_regression(
    _auth: AuthPrincipal = Depends(require_capability(CAP_ADMIN)),
) -> RegressionResultView | Response:
    """Newest old-versus-new comparison on radiologist decisions (#348): counts and finding codes."""
    # Names carry the timestamp (reg-YYYYMMDD-HHMMSS-micros.json).
    files = sorted(REGRESSION_RUNS_DIR.glob("reg-*.json"), reverse=True) if REGRESSION_RUNS_DIR.is_dir() else []
    for path in files:
        try:
            result = RegressionResult.model_validate_json(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            log.warning("regression result %s cannot be read: %s", path.name, type(exc).__name__)
            continue
        return RegressionResultView(file=path.name, **result.model_dump())
    if files:
        # "Nothing compared yet" would be untrue.
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Karşılaştırma dosyası okunamadı.")
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/models/phantom-benchmark/latest", response_model=PhantomBenchmarkView)
def latest_phantom_benchmark(
    _auth: AuthPrincipal = Depends(require_capability(CAP_ADMIN)),
) -> PhantomBenchmarkView | Response:
    """Newest comparison of the vision models on drawn phantoms: counts and outcomes, not the models' texts."""
    # Names carry the time (phantom-YYYYMMDD-HHMMSS.json), so the newest sorts last.
    pattern = f"{RESULT_PREFIX}*.json"
    files = sorted(PHANTOM_RUNS_DIR.glob(pattern), reverse=True) if PHANTOM_RUNS_DIR.is_dir() else []
    for path in files:
        try:
            run = PhantomBenchmarkRun.model_validate_json(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            log.warning("phantom benchmark %s cannot be read: %s", path.name, type(exc).__name__)
            continue
        return view(run, path.name)
    if files:
        # "Not run yet" would be untrue.
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=api_error("phantom_benchmark_unreadable", "Fantom karşılaştırma dosyası okunamadı."),
        )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/models/reading-rules/latest", response_model=ScorecardView)
def latest_reading_rules_scorecard(
    _auth: AuthPrincipal = Depends(require_capability(CAP_ADMIN)),
) -> ScorecardView | Response:
    """Newest scorecard of the slice-reading rules on the synthetic sentence set, and the one before."""
    # Names carry the time (reading-rules-YYYYMMDD-HHMMSS.json), so the newest sorts last.
    files = sorted(PHANTOM_RUNS_DIR.glob(f"{RULES_PREFIX}*.json"), reverse=True) if PHANTOM_RUNS_DIR.is_dir() else []
    cards: list[tuple[Scorecard, str]] = []
    for path in files:
        try:
            cards.append((Scorecard.model_validate_json(path.read_text(encoding="utf-8")), path.name))
        except (OSError, ValueError) as exc:
            log.warning("reading-rules scorecard %s cannot be read: %s", path.name, type(exc).__name__)
            continue
        if len(cards) == 2:
            break
    if cards:
        return scorecard_view(cards[0][0], cards[0][1], cards[1] if len(cards) > 1 else None)
    if files:
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=api_error("reading_rules_unreadable", "Okuma kuralları karnesi okunamadı."),
        )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
