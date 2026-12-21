from fastapi import APIRouter, Depends, Header, status

from app.api.deps import get_case_service, get_container
from app.auth.deps import AuthPrincipal, require_auth, require_capability
from app.auth.rbac import CAP_ANALYZE, CAP_CASE_READ, CAP_REVIEW
from app.auth.visibility import pipeline_result_for_principal
from app.container import AppContainer
from app.llm import quota_status
from app.schemas.jobs import AnalysisJob, PipelineResult
from app.schemas.model_runs import CaseModelRuns
from app.services.analysis_time import AnalysisTimeLeft
from app.services.case_service import CaseService

router = APIRouter(prefix="/api/v1", tags=["analysis"], dependencies=[Depends(require_auth)])


@router.post(
    "/cases/{case_id}/analyze",
    response_model=PipelineResult,
    status_code=status.HTTP_200_OK,
    summary="Run analysis synchronously (mock or configured adapters)",
)
def analyze_case(
    case_id: str,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_ANALYZE)),
) -> PipelineResult:
    return pipeline_result_for_principal(service.analyze(case_id, principal=principal), principal)


@router.post(
    "/cases/{case_id}/analyze/async",
    response_model=AnalysisJob,
    status_code=status.HTTP_202_ACCEPTED,
    summary="Enqueue analysis (thread or RQ); idempotent while in-flight",
)
def analyze_case_async(
    case_id: str,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_ANALYZE)),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
) -> AnalysisJob:
    return service.enqueue_analyze(case_id, idempotency_key=idempotency_key, principal=principal)


@router.get(
    "/jobs/{job_id}",
    response_model=AnalysisJob,
    summary="Get analysis job status",
)
def get_job(
    job_id: str,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> AnalysisJob:
    return service.get_job(job_id, principal=principal)


@router.get(
    "/jobs/{job_id}/time-left",
    response_model=AnalysisTimeLeft,
    summary="Estimated time a running analysis still takes (a range from measured runs, or unknown)",
)
def get_job_time_left(
    job_id: str,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> AnalysisTimeLeft:
    return service.get_job_time_left(job_id, principal=principal)


@router.get(
    "/cases/{case_id}/model-runs",
    response_model=list[CaseModelRuns],
    summary="Original output and status of each model, per analysis (radiologist / admin)",
)
def list_model_runs(
    case_id: str,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> list[CaseModelRuns]:
    return service.list_model_runs(case_id, principal=principal)


@router.post(
    "/jobs/{job_id}/cancel",
    response_model=AnalysisJob,
    summary="Request cooperative job cancel (does not kill in-flight adapters immediately)",
)
def cancel_job(
    job_id: str,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_ANALYZE)),
) -> AnalysisJob:
    return service.request_cancel_job(job_id, principal=principal)


@router.get(
    "/analysis/quota",
    summary="Image-analysis model quota: ok, running on the fallback model, or spent until a time",
)
def analysis_quota(
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> dict:
    s = container.settings
    if not s.vlm_enabled:
        return quota_status.vision_status(None)
    return quota_status.vision_status(s.vlm_chat_model_id or s.llm_model_id, s.vlm_fallback_model_ids)
