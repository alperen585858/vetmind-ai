import logging
import threading
import time
from pathlib import Path
from typing import Any, cast

from app.ai_modules import parse_modules
from app.auth.email_verification import EmailVerificationService, build_email_verification_store
from app.auth.mailer import build_mailer
from app.auth.mfa import MfaService
from app.auth.mfa_challenge import MfaChallenges
from app.auth.mfa_crypto import MfaSecretBox
from app.auth.password_reset import PasswordResetService, build_password_reset_store
from app.auth.refresh_tokens import RefreshTokenService, build_refresh_token_store
from app.auth.security import DEMO_USERS, AuthSettings, DemoUserRecord
from app.dicom.llm_classifier import build_metadata_classifier
from app.feedback.store import FeedbackStore
from app.imaging.metadata_prep import MetadataOnlyPreparationPipeline
from app.ingest.documents import build_document_text_adapter
from app.integrations.pacs import PacsTokenService
from app.llm.anatomy_dictionary import AnatomyDictionary
from app.llm.factory import build_llm_provider
from app.llm.gateway import LLMGateway
from app.llm.health_gate import HealthGate
from app.llm.interfaces import LLMProvider
from app.llm.lessons import LessonStore
from app.llm.preferred import build_preferred_llm
from app.llm.style_examples import select_style_examples, style_example_candidates
from app.models.bridge_resources import ResourceLimits
from app.models.evidence_store import EvidenceArtifactStore
from app.models.http_vision import build_optional_http_vision
from app.models.local_torch import LocalTorchConfig, LocalTorchVisionAdapter, build_optional_local_torch
from app.models.mock_vision import default_model_registry
from app.models.registry import ModelRegistry
from app.models.vlm_registry import parse_vlm_models
from app.models.vlm_vision import build_optional_vlm_vision
from app.orchestration.orchestrator import AIOrchestrator
from app.rag.embedding_retriever import EmbeddingRagRetriever
from app.rag.ollama_embeddings import build_embedding_backend_with_status
from app.rag.preferred import build_preferred_rag
from app.rag.retriever import LexicalRagRetriever
from app.rag.source_cards import build_source_card_tagger
from app.rag.stores import build_vector_store
from app.review_sla import parse_sla_hours, set_auto_assigner, set_sla_hours
from app.routing.capabilities import (
    AVAILABILITY_CONFIGURED,
    INPUT_METADATA_ONLY,
    TASK_STRUCTURED_FINDINGS,
    ModelCapability,
    default_capabilities,
)
from app.routing.execution_policy import ModelExecutionPolicy, parse_vision_execution_mode
from app.routing.local_config import local_capability_from_settings, validate_local_torch_settings
from app.routing.model_router import ModelRouter
from app.routing.registry_validation import validate_registry_capabilities
from app.routing.remote_config import remote_capability_from_settings
from app.routing.scenario_policy import ScenarioRoutingPolicy
from app.schemas.enums import AnatomicalRegion, Modality, SourceKind
from app.security.audit import AuditLogger
from app.security.retention import RetentionPolicy
from app.services.app_settings_store import build_app_settings_store
from app.services.case_service import CaseService
from app.services.clinic_names import ClinicNames
from app.services.dicom_service import DicomService
from app.services.document_service import DocumentService
from app.services.instance_registry import InstanceRegistry
from app.services.live_event_bus import DbLiveEventBus
from app.services.live_events import LiveEventBroker, StreamTicketService
from app.services.messaging_facade import MessagingFacade
from app.services.messaging_service import MessagingService
from app.services.messaging_store import build_messaging_store
from app.services.notification_service import NotificationService
from app.services.notification_store import build_notification_store
from app.services.owner_summary_service import OwnerSummaryService
from app.services.patient_service import PatientService
from app.services.patient_store import build_patient_store
from app.services.peer_review import PeerReviewService
from app.services.ports import OwnerDelivery
from app.services.question_inbox import QuestionInbox
from app.services.radiologist_assignment import RadiologistAssigner
from app.services.radiologist_payout_service import RadiologistPayoutService
from app.services.radiologist_payout_store import build_radiologist_payout_store
from app.services.report_view_tokens import ReportViewTokenService, build_report_view_token_store
from app.services.repository import CaseRepository, InMemoryCaseRepository, build_repository
from app.services.user_settings_store import build_user_settings_store
from app.services.workflow_service import WorkflowService
from app.services.workflow_store import build_workflow_store
from app.settings import Settings, demo_accounts_enabled, load_settings, validate_security_settings
from app.storage.encryption import encryption_status
from app.storage.key_lock import KeyLock
from app.storage.leases import LeaseStore
from app.storage.malware_scan import build_scanner
from app.storage.quarantine import QuarantineStore
from app.storage.sql import connect_from_settings, refuse_public_password
from app.validation.report_validator import ReportValidator
from app.workers.job_backend import build_job_backend
from app.workers.process_id import INSTANCE_ID


def _dicom_api_limits():
    import app.api.dicom as dicom_api  # late: the API module imports the container's deps

    return dicom_api


def _vlm_capability(vlm: Any, *, priority: int, timeout_s: float) -> ModelCapability:
    """One VLM as a routable REAL capability (same for the single and the multi-model setting)."""
    return ModelCapability(
        model_id=vlm.model_id,
        modalities=frozenset({Modality.MR, Modality.CT, Modality.XR, Modality.OTHER}),
        regions=frozenset(
            {
                AnatomicalRegion.BRAIN,
                AnatomicalRegion.CERVICAL,
                AnatomicalRegion.THORAX,
                AnatomicalRegion.THORACOLUMBAR,
                AnatomicalRegion.OTHER,
                AnatomicalRegion.UNKNOWN,
            }
        ),
        species=None,
        priority=int(priority),
        enabled=True,
        description="OpenAI-compatible multimodal VLM (reads study images)",
        source_kind=SourceKind.REAL,
        allows_pixel_analysis=True,
        model_version=getattr(vlm, "version", "0.1.0-vlm"),
        timeout_s=float(timeout_s),
        resource_hint="remote",
        task_capabilities=frozenset({TASK_STRUCTURED_FINDINGS}),
        # Route on metadata; adapter loads quarantine pixels itself.
        input_requirements=frozenset({INPUT_METADATA_ONLY}),
        availability=AVAILABILITY_CONFIGURED,
        adapter_kind="vlm",
    )


class AppContainer:
    def __init__(
        self,
        repo: CaseRepository | None = None,
        settings: Settings | None = None,
    ) -> None:
        self.settings = settings or load_settings()
        validate_security_settings(self.settings)
        refuse_public_password(self.settings)
        validate_local_torch_settings(self.settings)
        self.repo = repo if repo is not None else build_repository(self.settings)
        self.storage_backend = (
            "memory"
            if isinstance(self.repo, InMemoryCaseRepository)
            else self.settings.storage_backend
        )
        self.quarantine = QuarantineStore(
            self.settings.quarantine_root,
            # Same per-file cap as the upload API (#125; VETMIND_DICOM_MAX_FILE_MB).
            max_file_bytes=_dicom_api_limits()._MAX_FILE_BYTES,
            scrub_identity=bool(getattr(self.settings, "dicom_identity_scrub", False)),
        )
        # #102: everything persistent lives in the one database (Postgres, or SQLite for local
        # dev); memory mode (tests) keeps the old in-memory / file behaviour.
        in_db = self.storage_backend != "memory"
        self.audit = AuditLogger(
            self.settings.audit_log_path, conn=connect_from_settings(self.settings) if in_db else None
        )
        self.feedback = FeedbackStore(
            self.settings.feedback_log_path, conn=connect_from_settings(self.settings) if in_db else None
        )
        self.encryption = encryption_status(self.settings.encryption_at_rest)
        self.malware_scanner = build_scanner(required=self.settings.malware_scan_required)
        ping = getattr(self.malware_scanner, "ping", None)
        if ping is not None and not ping():
            logging.getLogger(__name__).warning(
                "ClamAV daemon is not reachable; uploads are refused (503) until it is."
            )
        self.retention_policy = RetentionPolicy(
            dicom_days=self.settings.retention_dicom_days,
            temp_hours=self.settings.retention_temp_hours,
            artifacts_days=self.settings.retention_artifacts_days,
            reports_days=self.settings.retention_reports_days,
            logs_days=self.settings.retention_logs_days,
            unconfirmed_days=self.settings.retention_unconfirmed_days,
            preserve_approved_reports=True,
        )

        # Source cards for uploaded knowledge-base sources (rules; optional LLM).
        self.rag_card_tagger = build_source_card_tagger(self.settings)
        if self.settings.rag_backend == "lexical":
            self.rag: Any = LexicalRagRetriever()
            self._rag_method = "lexical_token_overlap"
            self.vector_store = None
            self.rag_embedding = None
        else:
            embedding_backend, self.rag_embedding = build_embedding_backend_with_status()
            self.vector_store = build_vector_store(
                self.settings, embedding_backend, in_memory=self.storage_backend == "memory"
            )
            self.vector_store.load()
            dense_or_hash = EmbeddingRagRetriever(store=self.vector_store)
            # bge-m3 on the preferred private server while its checks pass (app/rag/preferred.py).
            self.rag = build_preferred_rag(self.settings, dense_or_hash) or dense_or_hash
            api = str(getattr(self.vector_store.backend, "signature", "")).split("-", 1)[0]
            # bge-m3 through Ollama or an OpenAI-compatible server (llama-server); else hash.
            self._rag_method = f"{api}_embedding_cosine" if api in ("ollama", "openai") else "hash_embedding_cosine"

        capabilities = list(default_capabilities())
        self.models = default_model_registry()

        # Multimodal VLM (Gemini etc.): REAL adapter that looks at uploaded pixels.
        # exclusive_real execution drops overlapping mocks when this matches.
        if self.settings.vlm_enabled:
            for vlm, priority, timeout_s in self._build_vlms():
                self.models[vlm.model_id] = vlm
                capabilities.insert(0, _vlm_capability(vlm, priority=priority, timeout_s=timeout_s))

        remote_cap = remote_capability_from_settings(self.settings)
        if remote_cap is not None:
            remote = build_optional_http_vision(
                endpoint=self.settings.vision_endpoint,
                model_id=remote_cap.model_id,
                api_key=self.settings.vision_api_key,
                timeout_s=self.settings.vision_timeout_s,
                version=self.settings.vision_model_version,
            )
            if remote is None:
                raise RuntimeError("vision_endpoint set but remote adapter was not built.")
            self.models[remote.model_id] = remote
            capabilities.insert(0, remote_cap)

        local_cap = local_capability_from_settings(self.settings)
        if local_cap is not None:
            # Register first: the adapter copies this list and looks itself up in it for
            # pixel authorization (missing → DENIED_MODEL_NOT_PIXEL_CAPABLE on every run).
            capabilities.insert(0, local_cap)
            artifact_root = (
                Path(self.settings.vision_artifact_root)
                if self.settings.vision_artifact_root
                else None
            )
            local_adapter = build_optional_local_torch(
                model_id=local_cap.model_id,
                weights_path=self.settings.local_torch_weights_path,
                weights_sha256=self.settings.local_torch_weights_sha256,
                entrypoint=self.settings.local_torch_entrypoint,
                version=local_cap.model_version,
                device=self.settings.local_torch_device,
                timeout_s=self.settings.local_torch_timeout_s,
                window_center=self.settings.local_torch_window_center,
                window_width=self.settings.local_torch_window_width,
                pixel_analysis_opt_in=self.settings.pixel_analysis_opt_in,
                capabilities=capabilities,
                quarantine=self.quarantine,
                limits=None,
                artifact_root=artifact_root,
            )
            if local_adapter is None:
                local_adapter = LocalTorchVisionAdapter(
                    LocalTorchConfig(
                        model_id=local_cap.model_id,
                        version=local_cap.model_version,
                        weights_path=self.settings.local_torch_weights_path,
                        weights_sha256=self.settings.local_torch_weights_sha256,
                        entrypoint=self.settings.local_torch_entrypoint,
                        device=self.settings.local_torch_device,
                        timeout_s=self.settings.local_torch_timeout_s,
                        window_center=self.settings.local_torch_window_center,
                        window_width=self.settings.local_torch_window_width,
                        pixel_analysis_opt_in=self.settings.pixel_analysis_opt_in,
                    ),
                    capabilities=capabilities,
                    quarantine=self.quarantine,
                    artifact_root=artifact_root,
                    pixel_analysis_opt_in=self.settings.pixel_analysis_opt_in,
                )
            self.models[local_cap.model_id] = local_adapter

        # F8: fail fast if enabled capabilities lack adapters or IDs conflict.
        validate_registry_capabilities(capabilities, self.models)
        self.model_registry_view = ModelRegistry(capabilities, self.models)
        self.vision_resource_limits = ResourceLimits(
            max_instances=self.settings.vision_max_instances,
            max_tensor_bytes=self.settings.vision_max_tensor_bytes,
            inference_timeout_s=self.settings.vision_timeout_s,
            transmit_pixels_over_http=self.settings.vision_transmit_pixels,
        )

        self.vision_execution_mode = parse_vision_execution_mode(
            self.settings.vision_execution_policy
        )
        self.ai_modules = parse_modules(self.settings.ai_modules)
        self.router = ModelRouter(
            capabilities=capabilities,
            pixel_analysis_opt_in=self.settings.pixel_analysis_opt_in,
            ai_modules=self.ai_modules,
        )
        self.imaging_prep = MetadataOnlyPreparationPipeline(
            capabilities=capabilities,
            pixel_analysis_opt_in=self.settings.pixel_analysis_opt_in,
            quarantine_root=self.settings.quarantine_root,
        )
        self.scenario_policy = ScenarioRoutingPolicy()
        self.execution_policy = ModelExecutionPolicy(
            mode=self.vision_execution_mode,
            capabilities=capabilities,
        )
        # F11: settings-selected provider (mock default). No network probe at startup.
        configured_llm = build_llm_provider(self.settings)
        # Preferred private server (llama.cpp) first, this provider as fallback (app/llm/preferred.py).
        preferred_llm = build_preferred_llm(self.settings, configured_llm)
        # Same interface (generate + ids); its ids are properties naming the model in use.
        self.llm_provider = cast(LLMProvider, preferred_llm) if preferred_llm is not None else configured_llm
        self._watch_preferred_servers()
        # Fails fast on a bad config (like the report LLM); runtime errors fall back to rules.
        self.metadata_classifier = build_metadata_classifier(self.settings)
        self.lessons = LessonStore(
            self.settings.lessons_path,
            conn=connect_from_settings(self.settings) if self.storage_backend != "memory" else None,
        )
        self.lessons.claim_unscoped(self._clinic_of_case)
        anatomy_path = self.settings.report_anatomy_dictionary_path or (
            Path(__file__).resolve().parent / "llm" / "data" / "VetMind_AI_Search_Dictionary.json"
        )
        approvals_path = self.settings.report_anatomy_approvals_path
        self.llm = LLMGateway(
            self.llm_provider,
            rag=self.rag,
            lessons=self.lessons,
            anatomy_dictionary=AnatomyDictionary(anatomy_path, approvals_path),
            style_examples=lambda case: select_style_examples(style_example_candidates(self.repo, case), case),
            auto_revise=self.settings.llm_auto_revise,
            auto_revise_timeout_s=self.settings.llm_auto_revise_timeout_s,
        )
        self.validator = ReportValidator()
        evidence_root = (
            Path(self.settings.vision_artifact_root)
            if self.settings.vision_artifact_root
            else self.quarantine.root
        )
        self.evidence_store = EvidenceArtifactStore(evidence_root)
        self.orchestrator = AIOrchestrator(
            self.router,
            self.models,
            self.llm,
            self.validator,
            scenario_policy=self.scenario_policy,
            execution_policy=self.execution_policy,
            pixel_analysis_opt_in=self.settings.pixel_analysis_opt_in,
            quarantine_root=self.settings.quarantine_root,
            evidence_store=self.evidence_store,
        )
        self.job_backend = build_job_backend(
            backend=self.settings.job_backend,
            delay_ms=self.settings.async_analyze_delay_ms,
            redis_url=self.settings.redis_url,
            queue_name=self.settings.rq_queue,
        )
        self.notification_store = build_notification_store(self.settings)
        self.notifications = NotificationService(self.notification_store)
        self.user_settings = build_user_settings_store(self.settings)
        # Mutable login directory (admin can add/update users via WorkflowService).
        # The shared-password *@demo.local seed accounts only exist when demo accounts are on
        # (demo mode by default); protected mode starts without them.
        self.demo_accounts = demo_accounts_enabled(self.settings)
        if self.demo_accounts and self.settings.deployment_mode != "demo":
            logging.getLogger(__name__).warning(
                "VETMIND_DEMO_ACCOUNTS=1 in %s mode: *@demo.local accounts with the public demo "
                "password can sign in. Never use this with real data.",
                self.settings.deployment_mode,
            )
        self._auth_users: dict[str, DemoUserRecord] = dict(DEMO_USERS) if self.demo_accounts else {}
        self.workflow_store = build_workflow_store(self.settings)
        self.report_view_tokens = ReportViewTokenService(
            build_report_view_token_store(self.settings),
            ttl_seconds=self.settings.report_view_token_ttl_seconds,
        )
        self.mailer = build_mailer(self.settings)
        self.radiologist_payout_store = build_radiologist_payout_store(self.settings)
        self.radiologist_payouts = RadiologistPayoutService(
            self.radiologist_payout_store,
            audit=self.audit,
            cases_repo=self.repo,
        )
        self.cases = CaseService(
            self.repo,
            self.orchestrator,
            self.validator,
            async_delay_ms=self.settings.async_analyze_delay_ms,
            job_backend=self.job_backend,
            tenant_isolation=self.settings.tenant_isolation,
            audit=self.audit,
            feedback=self.feedback,
            max_concurrent_analyze=self.settings.max_concurrent_analyze,
            analyze_gate_path=self.settings.analyze_gate_path,
            notifications=self.notifications,
            user_settings=self.user_settings,
            default_report_language=self.settings.llm_report_language,
            evidence_store=self.evidence_store,
            quarantine=self.quarantine,
            radiologist_payouts=self.radiologist_payouts,
            owner_delivery=OwnerDelivery(
                mailer=self.mailer,
                report_view_tokens=self.report_view_tokens,
                auth_users=self._auth_users,
                workflow_store=self.workflow_store,
                smtp_configured=bool(self.settings.smtp_host),
                public_base_url=self.settings.public_base_url,
            ),
        )
        self.questions = QuestionInbox(
            self.repo,
            self.notification_store,
            tenant_isolation=self.settings.tenant_isolation,
            display_name=self.cases.collaboration._note_author_name,
        )
        self.cases.sla_sweep_interval_s = self.settings.sla_sweep_interval_s
        # One SLA sweep per interval across every worker sharing the database (memory mode is
        # one process: the per-process throttle is enough).
        self.leases = LeaseStore(connect_from_settings(self.settings)) if in_db else None
        self.cases.leases = self.leases
        # (clinic, owner) -> (monotonic time, ClinicInsights); see api/workflow.clinic_insights.
        self.insights_cache: dict[tuple[str, str], tuple[float, Any]] = {}
        self.dicom = DicomService(
            self.repo,
            self.quarantine,
            capabilities=capabilities,
            tenant_isolation=self.settings.tenant_isolation,
            audit=self.audit,
            malware_scanner=self.malware_scanner,
            feedback=self.feedback,
            metadata_classifier=self.metadata_classifier,
            # Per PACS study; with PostgreSQL also across API processes (#345).
            inbox_lock=KeyLock(
                self.settings.database_url if self.settings.storage_backend == "postgres" else None
            ),
        )
        # Issue #108: clinic patient records and the same animal's earlier studies.
        self.patient_store = build_patient_store(self.settings)
        self.patients = PatientService(
            self.patient_store,
            self.repo,
            tenant_isolation=self.settings.tenant_isolation,
            audit=self.audit,
        )
        self.cases.bind_patients(self.patients)
        # Issue #113: plain-language owner note from the approved report.
        self.owner_summaries = OwnerSummaryService(self.cases, settings=self.settings, audit=self.audit)
        self.dicom.bind_patients(self.patients)
        doc_adapter = build_document_text_adapter(
            ocr_endpoint=self.settings.document_ocr_endpoint,
            ocr_timeout_s=self.settings.document_ocr_timeout_s,
        )
        self.documents = DocumentService(
            self.repo,
            self.quarantine,
            capabilities=capabilities,
            tenant_isolation=self.settings.tenant_isolation,
            document_adapter=doc_adapter,
            malware_scanner=self.malware_scanner,
        )
        self.workflow = WorkflowService(
            self.workflow_store,
            self.cases,
            dicom=self.dicom,
            notifications=self.notifications,
            tenant_isolation=self.settings.tenant_isolation,
            auth_users=self._auth_users,
            demo_accounts=self.demo_accounts,
        )
        self.radiologist_payouts.bind_workflow(self.workflow)
        self.workflow.sync_auth_directory()
        self.messaging_store = build_messaging_store(self.settings)
        # Live updates (SSE): an in-process broker + single-use stream tickets. With several
        # API processes (VETMIND_LIVE_EVENT_BUS=db) events go through the database and tickets
        # are signed and claimed in the shared lease table.
        self.live_events = LiveEventBroker()
        self.live_event_bus: DbLiveEventBus | None = None
        if self.settings.live_event_bus == "db" and in_db:
            self.live_event_bus = DbLiveEventBus(
                connect_from_settings(self.settings),
                origin=INSTANCE_ID,
                deliver=self.live_events.deliver_local,
            )
            self.live_events.bus = self.live_event_bus
            self.stream_tickets = StreamTicketService(secret=self.settings.jwt_secret, leases=self.leases)
        else:
            self.stream_tickets = StreamTicketService()
        if hasattr(self.notifications, "bind_live"):
            self.notifications.bind_live(self.live_events)
        self.messaging = MessagingService(
            self.messaging_store,
            notifications=self.notifications,
            auth_users=self._auth_users,
            tenant_isolation=self.settings.tenant_isolation,
            user_directory=self.workflow_store,
            live=self.live_events,
            user_settings=self.user_settings,
        )
        self.auth = AuthSettings(
            enabled=self.settings.auth_enabled,
            api_key=self.settings.auth_api_key,
            jwt_secret=self.settings.jwt_secret,
            jwt_ttl_seconds=self.settings.jwt_ttl_seconds,
            users=self._auth_users,
            tenant_isolation=self.settings.tenant_isolation,
            deployment_mode=self.settings.deployment_mode,
        )
        self.refresh_tokens = RefreshTokenService(
            build_refresh_token_store(self.settings),
            ttl_seconds=self.settings.refresh_ttl_seconds,
            directory=self._auth_users,
        )
        # Admin-set switches (2FA roles, minor warning checks): one store for all of them.
        self.app_settings = build_app_settings_store(self.settings)
        self.clinic_names = ClinicNames(self.app_settings)
        # Live API processes (heartbeats), so startup recovery never closes another replica's job.
        self.instances = InstanceRegistry(self.app_settings)
        if self.live_event_bus is not None:
            # "Online" in messages also counts streams open on the other API processes.
            self.live_events.online_elsewhere = self.instances.online_elsewhere
            self.instances.online_here = self.live_events.online_subjects
        for creates_cases in (self.cases, self.dicom, self.documents):
            creates_cases.clinic_name = self.clinic_names.get
        # PACS / modality connection keys (app/integrations/pacs.py), one per clinic.
        self.pacs_tokens = PacsTokenService(self.app_settings)
        # System admin's rules: who reviews a case that starts waiting with nobody assigned.
        self.radiologist_assigner = RadiologistAssigner(
            self.app_settings,
            self.workflow_store,
            self.repo,
            tenant_isolation=self.settings.tenant_isolation,
            notifications=self.notifications,
        )
        set_auto_assigner(self.radiologist_assigner.auto_assign)
        set_sla_hours(parse_sla_hours(getattr(self.settings, "sla_hours", "")))
        # Clinic-level second reads of approved reports (radiologist QA).
        self.peer_review = PeerReviewService(
            self.app_settings,
            self.repo,
            self.radiologist_assigner,
            notifications=self.notifications,
            clinic_owners=self.cases._clinic_owner_subjects,
            tenant_isolation=self.settings.tenant_isolation,
        )
        # Issue #107: TOTP two-step sign-in (opt-in; demo accounts exempt).
        self.mfa = MfaService(
            self.workflow_store,
            self.workflow,
            box=MfaSecretBox(dedicated_key=self.settings.mfa_encryption_key, jwt_secret=self.settings.jwt_secret),
            required_roles=self.settings.mfa_required_roles,
            settings_store=self.app_settings,
        )
        self.mfa_challenges = MfaChallenges(self.settings.jwt_secret, leases=self.leases)
        self.password_resets = PasswordResetService(
            build_password_reset_store(self.settings),
            ttl_seconds=self.settings.password_reset_ttl_seconds,
        )
        self.email_verifications = EmailVerificationService(
            build_email_verification_store(self.settings),
            ttl_seconds=self.settings.email_verify_ttl_seconds,
        )
        self.dicom.bind_owner_directory(auth_users=self._auth_users, workflow_store=self.workflow_store)
        self.analysis = self.cases.analysis
        self.analysis.instances = self.instances
        self.analysis.leases = self.leases
        self.reports = self.cases.reports
        self.collaboration = self.cases.collaboration
        self.messaging_domain = MessagingFacade(self.messaging, self.collaboration)
        from app.security.rate_limit import build_rate_limiter

        self.rate_limiter = build_rate_limiter(
            enabled=self.settings.auth_rate_limit_enabled,
            redis_url=self.settings.redis_url,
        )

    @property
    def rag_method(self) -> str:
        """The retrieval that answers now: with a preferred embedding server this changes at run time."""
        if hasattr(self.rag, "gate"):
            return str(self.rag.method)
        return self._rag_method

    def preferred_gates(self) -> dict[str, HealthGate]:
        """Health gates of the preferred private servers that are configured (llm, embedding)."""
        gates = {}
        for name, part in (("llm", self.llm_provider), ("embedding", getattr(self, "rag", None))):
            gate = getattr(part, "gate", None)
            if isinstance(gate, HealthGate):
                gates[name] = gate
        return gates

    def _clinic_of_case(self, case_id: str) -> str | None:
        case = self.repo.get_case(case_id)
        return case.clinic_id if case is not None else None

    def _watch_preferred_servers(self) -> None:
        """Check the preferred servers in the background, so they take over as soon as they pass
        (the RAG copy is built then too) instead of at the first report after that."""
        gates = self.preferred_gates()
        if not gates:
            return
        interval = self.settings.preferred_recheck_s

        def watch() -> None:
            while True:
                try:
                    for gate in gates.values():
                        gate.refresh()
                    warm = getattr(self.rag, "_current", None)
                    if callable(warm) and "embedding" in gates:
                        warm()  # builds the bge-m3 copy as soon as the server passes
                except Exception:  # noqa: BLE001 - keep watching; requests fall back meanwhile
                    logging.getLogger(__name__).exception("Preferred model watch failed; retrying.")
                time.sleep(min(interval, 15.0) if not all(g.is_ready for g in gates.values()) else interval)

        threading.Thread(target=watch, name="preferred-model-watch", daemon=True).start()

    def _build_vlms(self) -> list[tuple[Any, int, float]]:
        """VETMIND_VLM_MODELS when set (several VLMs), else the single-model settings as before."""
        s = self.settings
        configs = parse_vlm_models(s.vlm_models_json, reserved_ids=frozenset(self.models))
        if not configs:
            vlm = build_optional_vlm_vision(
                enabled=True,
                quarantine=self.quarantine,
                llm_provider=s.llm_provider,
                llm_endpoint=s.llm_endpoint,
                llm_api_key=s.llm_api_key,
                llm_model_id=s.llm_model_id,
                model_id=s.vlm_model_id,
                chat_model_id=s.vlm_chat_model_id,
                timeout_s=s.vlm_timeout_s,
                max_images=s.vlm_max_images,
                max_total_frames=s.vlm_max_total_frames,
                include_localizers=s.vlm_include_localizers,
                language=s.llm_report_language,
                fallback_chat_model_ids=s.vlm_fallback_model_ids,
                reasoning_effort=s.llm_reasoning_effort,
            )
            if vlm is None:
                raise RuntimeError("VETMIND_VLM_ENABLED=1 but VLM adapter was not built.")
            return [(vlm, s.vlm_priority, s.vlm_timeout_s)]
        out = []
        for cfg in configs:
            vlm = build_optional_vlm_vision(
                enabled=True,
                quarantine=self.quarantine,
                llm_provider=cfg.provider,
                llm_endpoint=cfg.endpoint,
                llm_api_key=cfg.api_key(),
                llm_model_id=cfg.model,
                model_id=cfg.id,
                chat_model_id=cfg.model,
                timeout_s=cfg.timeout_s,
                max_images=cfg.max_images,
                max_total_frames=cfg.max_total_frames,
                include_localizers=s.vlm_include_localizers,
                language=s.llm_report_language,
                fallback_chat_model_ids=cfg.fallbacks,
                # The report LLM's reasoning setting is an Ollama setting.
                reasoning_effort=s.llm_reasoning_effort if cfg.provider == "ollama" else None,
            )
            if vlm is None:
                raise RuntimeError(f"VLM {cfg.id} was not built.")
            out.append((vlm, cfg.priority, cfg.timeout_s))
        return out
