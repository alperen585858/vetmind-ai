import hmac
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from starlette.exceptions import HTTPException as StarletteHTTPException

from app import __version__
from app.api.admin_audit import router as admin_audit_router
from app.api.admin_retention import router as admin_retention_router
from app.api.ai_modules import router as ai_modules_router
from app.api.analysis import router as analysis_router
from app.api.architecture import router as architecture_router
from app.api.auth import router as auth_router
from app.api.care import router as care_router
from app.api.cases import router as cases_router
from app.api.dicom import router as dicom_router
from app.api.documents import router as documents_router
from app.api.evidence import labels_router
from app.api.evidence import router as evidence_router
from app.api.feedback import router as feedback_router
from app.api.lesion_masks import router as lesion_masks_router
from app.api.lessons import router as lessons_router
from app.api.llm_feedback import router as llm_feedback_router
from app.api.marks import router as marks_router
from app.api.messaging import live_router
from app.api.messaging import router as messaging_router
from app.api.model_decisions import router as model_decisions_router
from app.api.models import router as models_router
from app.api.notifications import router as notifications_router
from app.api.owner_summary import router as owner_summary_router
from app.api.pacs import router as pacs_router
from app.api.pacs import stow_router as dicomweb_router
from app.api.patients import router as patients_router
from app.api.peer_review import router as peer_review_router
from app.api.questions import router as questions_router
from app.api.radiologist_assignment import case_router as case_reassign_router
from app.api.radiologist_assignment import router as radiologist_assignment_router
from app.api.radiologist_payouts import router as radiologist_payouts_router
from app.api.rag import router as rag_router
from app.api.report_links import router as report_links_router
from app.api.reports import router as reports_router
from app.api.settings import router as settings_router
from app.api.training_export import router as training_export_router
from app.api.workflow import router as workflow_router
from app.auth.security import decode_token, resolve_jwt_identity, verify_api_key
from app.container import AppContainer
from app.demo_seed import ensure_demo_seed
from app.http_errors import api_error, normalize_detail, validation_detail
from app.observability import (
    METRICS_CONTENT_TYPE,
    REQUEST_ID_HEADER,
    RequestContextMiddleware,
    configure_logging,
    current_request_id,
    init_sentry,
    log_unhandled,
    metrics_allowed,
    render_metrics,
)
from app.rag.vector_store import IndexReadOnlyError
from app.security.body_limit import BodySizeLimitMiddleware
from app.services.case_errors import ConcurrentCaseUpdate
from app.storage.quarantine import DamagedManifestError
from app.workers.scheduler import BackgroundScheduler


def _local_torch_health(c: AppContainer) -> dict[str, Any] | None:
    """Configured local PyTorch model, labelled honestly (tiny contract models are mock)."""
    model_id = (c.settings.local_torch_model_id or "").strip()
    adapter = c.models.get(model_id) if model_id else None
    if adapter is None:
        return None
    cap = next((x for x in c.router.list_capabilities() if x.model_id == model_id), None)
    return {
        "model_id": model_id,
        "model_kind": getattr(adapter, "model_kind", None),
        "source_kind": cap.source_kind.value if cap is not None else None,
        "routed": bool(cap is not None and cap.enabled),
        "availability": cap.availability if cap is not None else None,
    }


def _health_caller_is_trusted(request: Request, c: AppContainer) -> bool:
    """Full health details only with auth off (local demo) or for admin / API-key callers."""
    if not c.auth.enabled:
        return True
    if verify_api_key(request.headers.get("X-API-Key"), c.auth.api_key):
        return True
    scheme, _, token = (request.headers.get("Authorization") or "").partition(" ")
    if scheme.lower() != "bearer" or not token:
        return False
    try:
        payload = decode_token(token.strip(), c.auth.jwt_secret)
        _subject, role, _clinic = resolve_jwt_identity(payload, c.auth.users)
    except ValueError:
        return False
    return role == "admin" and not payload.get("mfa_setup")


def create_app(container: AppContainer | None = None) -> FastAPI:
    fresh_process = container is None
    container = container or AppContainer()
    # Auth on / protected: no public API map (/docs, /redoc, /openapi.json).
    public_docs = not container.settings.auth_enabled and container.settings.deployment_mode == "demo"
    if public_docs:
        # The demo role switch (X-VetMind-Demo-Role) is open to every caller, admin included.
        logging.getLogger(__name__).warning(
            "Auth is off (demo mode): anyone who can reach this API can act as any role, admin "
            "included. Keep it on 127.0.0.1 (VETMIND_WEB_BIND) or turn VETMIND_AUTH_ENABLED on."
        )

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        # Periodic work (SLA sweep) on a background thread instead of inside user requests.
        scheduler = BackgroundScheduler(container) if container.settings.background_jobs else None
        if scheduler is not None:
            scheduler.start()
        _app.state.scheduler = scheduler
        try:
            yield
        finally:
            if scheduler is not None:
                scheduler.stop()
            container.instances.stop()

    app = FastAPI(
        lifespan=lifespan,
        docs_url="/docs" if public_docs else None,
        redoc_url="/redoc" if public_docs else None,
        openapi_url="/openapi.json" if public_docs else None,
        title="VetMind AI Backend",
        description=(
            "Veterinary teleradiology senior design backend. "
            "DICOM + document ingest, quarantine, mock/remote Vision adapters, "
            "embedding or lexical RAG, sync/async analyze. "
            "Storage: memory | sqlite | postgres (CaseRepository Protocol). "
            "Auth optional (VETMIND_AUTH_ENABLED). Not a clinical production system."
        ),
        version=__version__,
    )
    app.state.container = container
    settings = container.settings
    configure_logging(settings.log_format, settings.log_level)
    init_sentry(
        settings.sentry_dsn,
        environment=settings.sentry_environment or settings.deployment_mode,
        traces_sample_rate=settings.sentry_traces_sample_rate,
    )
    if fresh_process:
        # Fresh process: analyses the previous one was running are gone (#118). Beat first, so
        # other replicas see this process alive; jobs of live replicas are left alone.
        app.state.container.instances.start()
        if app.state.container.live_event_bus is not None:
            app.state.container.live_event_bus.start()
        app.state.container.analysis.recover_interrupted_jobs()
        app.state.container.analysis.fill_model_conflicts()

    @app.exception_handler(RequestValidationError)
    async def _validation_error(_request: Request, exc: RequestValidationError) -> JSONResponse:
        # Same 422 body as FastAPI, minus echoed inputs: NaN/inf inputs cannot be JSON-encoded
        # (the default handler turned them into a 500) and inputs may carry sensitive text.
        errors = [{k: v for k, v in err.items() if k not in {"input", "ctx", "url"}} for err in exc.errors()]
        return JSONResponse(status_code=422, content={"detail": jsonable_encoder(validation_detail(errors))})

    @app.exception_handler(StarletteHTTPException)
    async def _http_error(_request: Request, exc: StarletteHTTPException) -> JSONResponse:
        # One error shape for the whole API (#85): {"detail": {"code", "message", ...}}.
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": jsonable_encoder(normalize_detail(exc.status_code, exc.detail))},
            headers=getattr(exc, "headers", None),
        )
    @app.exception_handler(ConcurrentCaseUpdate)
    async def _case_conflict(_request: Request, exc: ConcurrentCaseUpdate) -> JSONResponse:
        # Two writes raced on one case: the later one was refused, nothing was overwritten.
        return JSONResponse(
            status_code=409,
            content={
                "detail": api_error(
                    "case_conflict", "This case was changed at the same time. Reload it and try again.",
                    case_id=exc.case_id,
                )
            },
        )

    @app.exception_handler(DamagedManifestError)
    async def _damaged_manifest(_request: Request, exc: DamagedManifestError) -> JSONResponse:
        # A study's file list on disk is unreadable: say so instead of a bare 500.
        log_unhandled(exc)
        return JSONResponse(
            status_code=503,
            content={
                "detail": api_error(
                    "quarantine_manifest_damaged",
                    "The stored file list of this study cannot be read. Ask an administrator to check the server storage.",
                )
            },
        )

    @app.exception_handler(IndexReadOnlyError)
    async def _rag_index_read_only(_request: Request, exc: IndexReadOnlyError) -> JSONResponse:
        # Started without the embedding server: the stored index is kept, so nothing can be added.
        return JSONResponse(status_code=503, content={"detail": api_error("rag_index_read_only", str(exc))})

    @app.exception_handler(Exception)
    async def _unhandled_error(_request: Request, exc: Exception) -> JSONResponse:
        # Same error shape as the rest of the API, plus the request ID the user can report.
        log_unhandled(exc)
        request_id = current_request_id()
        return JSONResponse(
            status_code=500,
            content={
                "detail": {
                    "code": "internal_error",
                    "message": "Beklenmeyen bir hata oluştu. Sorun sürerse bu istek numarasıyla bildirin.",
                    "request_id": request_id,
                }
            },
            headers={REQUEST_ID_HEADER: request_id} if request_id else None,
        )

    ensure_demo_seed(app.state.container)

    @app.middleware("http")
    async def _security_headers(request: Request, call_next):
        # Same baseline as docker/security-headers.conf, for when the API is reached directly.
        response = await call_next(request)
        headers = response.headers
        headers.setdefault("X-Content-Type-Options", "nosniff")
        headers.setdefault("X-Frame-Options", "DENY")
        headers.setdefault("Referrer-Policy", "no-referrer")
        # API answers carry patient data and tokens: never keep them in shared or browser caches.
        if request.url.path.startswith("/api/"):
            headers.setdefault("Cache-Control", "no-store")
        return response

    # Per-path request size caps (an unauthenticated login must not accept 500 MB of JSON).
    # Added before CORS so the 413 answer still carries CORS headers.
    app.add_middleware(BodySizeLimitMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(app.state.container.settings.cors_origins),
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=[REQUEST_ID_HEADER, "X-Total-Count"],
    )
    # Outermost: the request ID exists before anything else runs (body limit, CORS, routes).
    app.add_middleware(RequestContextMiddleware)
    app.include_router(auth_router)
    app.include_router(cases_router)
    app.include_router(report_links_router)
    app.include_router(evidence_router)
    app.include_router(labels_router)
    app.include_router(analysis_router)
    app.include_router(reports_router)
    app.include_router(dicom_router)
    app.include_router(dicomweb_router)
    app.include_router(pacs_router)
    app.include_router(radiologist_assignment_router)
    app.include_router(case_reassign_router)
    app.include_router(documents_router)
    app.include_router(models_router)
    app.include_router(model_decisions_router)
    app.include_router(rag_router)
    app.include_router(workflow_router)
    app.include_router(radiologist_payouts_router)
    app.include_router(messaging_router)
    app.include_router(live_router)
    app.include_router(notifications_router)
    app.include_router(settings_router)
    app.include_router(llm_feedback_router)
    app.include_router(admin_retention_router)
    app.include_router(architecture_router)
    app.include_router(feedback_router)
    app.include_router(training_export_router)
    app.include_router(lessons_router)
    app.include_router(patients_router)
    app.include_router(admin_audit_router)
    app.include_router(owner_summary_router)
    app.include_router(care_router)
    app.include_router(questions_router)
    app.include_router(marks_router)
    app.include_router(lesion_masks_router)
    app.include_router(peer_review_router)
    app.include_router(ai_modules_router)

    if metrics_allowed(
        enabled=settings.metrics_enabled, deployment_mode=settings.deployment_mode, token=settings.metrics_token
    ):
        token = settings.metrics_token

        @app.get("/metrics", include_in_schema=False)
        def metrics(request: Request) -> Response:
            if token and not hmac.compare_digest(request.headers.get("authorization", ""), f"Bearer {token}"):
                return Response(status_code=401)
            return Response(render_metrics(), media_type=METRICS_CONTENT_TYPE)
    elif settings.metrics_enabled:
        logging.getLogger(__name__).warning(
            "VETMIND_METRICS_ENABLED is set but /metrics stays off: protected mode needs VETMIND_METRICS_TOKEN."
        )

    @app.get("/api/v1/ready", include_in_schema=False)
    def ready() -> Response:
        """Readiness for a load balancer / orchestrator: 200 only when the database answers.

        ``/api/v1/health`` stays liveness (the process runs). No details leave: just which
        check failed.
        """
        c: AppContainer = app.state.container
        if c.storage_backend == "memory":
            return JSONResponse({"status": "ready"})
        try:
            from app.storage.sql import SqlConnection, database_from_settings

            conn = SqlConnection(database_from_settings(c.settings).url)
            try:
                conn.execute("SELECT 1")
            finally:
                conn.close()
        except Exception:  # noqa: BLE001 — any failure means "not ready"; the log has the cause
            logging.getLogger(__name__).warning("readiness: database check failed", exc_info=True)
            return JSONResponse({"status": "not_ready", "failed": ["database"]}, status_code=503)
        return JSONResponse({"status": "ready"})

    @app.get("/api/v1/health")
    def health(request: Request) -> dict[str, Any]:
        c: AppContainer = app.state.container
        if not _health_caller_is_trusted(request, c):
            # Liveness only: configuration details (providers, storage, policies) are for admins.
            return {
                "status": "ok",
                "auth_enabled": c.auth.enabled,
                "deployment_mode": c.auth.deployment_mode,
                "details": "admin_only",
            }
        # Protected / auth-enabled: do not leak absolute filesystem paths.
        expose_paths = c.auth.deployment_mode == "demo" and not c.auth.enabled
        sqlite_path = ""
        quarantine_root = ""
        if expose_paths:
            if c.storage_backend == "sqlite":
                sqlite_path = str(c.settings.sqlite_path)
            quarantine_root = str(c.settings.quarantine_root)
        vision_remote = bool(c.settings.vision_endpoint)
        vlm_enabled = bool(c.settings.vlm_enabled)
        llm_kind = (c.settings.llm_provider or "mock").strip().lower()
        llm_remote = llm_kind not in {"mock", "stub"}
        if (vision_remote or vlm_enabled) and llm_remote:
            pipeline_mode = "configured"
        elif vision_remote or vlm_enabled or llm_remote:
            pipeline_mode = "partial_remote"
        else:
            pipeline_mode = "mock"
        rate_backend = getattr(c.rate_limiter, "backend", "memory")
        rag_embedding = getattr(c, "rag_embedding", None)
        vector_store = getattr(c, "vector_store", None)
        return {
            "local_torch": _local_torch_health(c),
            "status": "ok",
            "mode": pipeline_mode,
            "version": __version__,
            "storage": c.storage_backend,
            "sqlite_path": sqlite_path,
            "quarantine_root": quarantine_root,
            "rag": c.rag_method,
            # #101: which embedding runs (bge-m3 or hash) and why, if it fell back.
            "rag_embedding": rag_embedding.as_dict() if rag_embedding else None,
            "rag_store": vector_store.kind if vector_store is not None else None,
            "job_backend": c.job_backend.name,
            "auth_enabled": c.auth.enabled,
            "deployment_mode": c.auth.deployment_mode,
            "tenant_isolation": c.auth.tenant_isolation,
            "encryption_at_rest": c.encryption.mode,
            "vision_endpoint": vision_remote,
            "vlm_enabled": vlm_enabled,
            "vision_execution_policy": c.settings.vision_execution_policy,
            "llm_provider": c.settings.llm_provider,
            # Preferred private servers (llama.cpp): in use or not; the reason only where paths may show.
            "preferred_models": {
                name: {
                    "ready": gate.is_ready,
                    **({"reason": gate.status()["reason"]} if expose_paths else {}),
                }
                for name, gate in c.preferred_gates().items()
            },
            "smtp_configured": bool(c.settings.smtp_host),
            "demo_apis_enabled": c.settings.deployment_mode == "demo",
            "self_registration_enabled": bool(c.settings.self_registration_enabled),
            "rate_limit_backend": rate_backend,
            "note": "Not a clinical system. Optional Postgres/auth/remote Vision/RQ via env.",
        }

    return app


app = create_app()
