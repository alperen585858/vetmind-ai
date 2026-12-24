"""What the case services may use from the ``CaseService`` facade, for the type checker.

``AnalysisApplication``, ``ReportApplication`` and ``CaseCollaborationService``
reach the facade's state through ``HostBound.__getattr__``, and the case mixins
are mixed into the facade itself. Neither form tells mypy which names exist.

These classes are typing-only bases: modules use them under ``TYPE_CHECKING``
and fall back to ``HostBound`` / ``object`` at runtime, so nothing here runs in
production. ``tests/test_case_host_contract.py`` checks that every name listed
here exists on ``CaseService`` with the same parameters.
"""

from __future__ import annotations

import threading
from collections.abc import Callable
from typing import TYPE_CHECKING, Any, TypeVar

from app.auth.principal import AuthPrincipal
from app.models.evidence_store import EvidenceArtifactStore
from app.orchestration.orchestrator import AIOrchestrator
from app.schemas.case import CaseRecord, ReviewFeedback
from app.schemas.findings import StructuredFindings
from app.schemas.report import DraftReport
from app.security.audit import AuditOutcome
from app.services.host_bound import HostBound
from app.services.repository import CaseRepository
from app.validation.report_validator import ReportValidator
from app.workers.analyze_gate import AnalyzeGate, StartQueue
from app.workers.job_backend import JobBackend

if TYPE_CHECKING:  # these modules import this one
    from app.services.analysis_application import AnalysisApplication
    from app.services.case_collaboration import CaseCollaborationService
    from app.services.report_application import ReportApplication

T = TypeVar("T")


class CaseHostMembers:
    """Facade state and methods shared by the mixins and the bounded-context services."""

    _repo: CaseRepository
    _orchestrator: AIOrchestrator
    _validator: ReportValidator
    _lock: threading.Lock
    _jobs: JobBackend
    _tenant_isolation: bool
    _evidence_store: EvidenceArtifactStore | None
    _max_concurrent_analyze: int
    _analyze_gate: AnalyzeGate
    sla_sweep_in_background: bool
    _start_queue: StartQueue
    _mailer: object | None
    _report_view_tokens: object | None
    _smtp_configured: bool
    _public_base_url: str
    analysis: AnalysisApplication
    reports: ReportApplication
    collaboration: CaseCollaborationService

    def get_case(self, case_id: str, *, principal: AuthPrincipal | None = None) -> CaseRecord:
        raise NotImplementedError

    def mutate_case(
        self,
        case_id: str,
        apply: Callable[[CaseRecord], T],
        *,
        principal: AuthPrincipal | None = None,
        attempts: int = 8,
    ) -> tuple[CaseRecord, T]:
        raise NotImplementedError

    def _emit_audit(
        self,
        event_type: str,
        *,
        principal: AuthPrincipal | None,
        resource: str,
        outcome: AuditOutcome = AuditOutcome.SUCCESS,
        detail: str | None = None,
    ) -> None:
        raise NotImplementedError

    def _notify(self, **kwargs: Any) -> None:
        raise NotImplementedError

    def _attach_comparison(
        self, case: CaseRecord, draft: DraftReport, *, principal: AuthPrincipal | None = None
    ) -> None:
        raise NotImplementedError

    def _resolve_report_language(
        self,
        case: CaseRecord,
        *,
        principal: AuthPrincipal | None = None,
    ) -> str:
        raise NotImplementedError

    def _emit_feedback(self, case: CaseRecord, feedback: ReviewFeedback) -> None:
        raise NotImplementedError

    def _record_radiologist_payout(self, case: CaseRecord, reviewer_id: str) -> None:
        raise NotImplementedError

    def _render_missing_overlays(
        self, case: CaseRecord, sf: StructuredFindings
    ) -> StructuredFindings:
        raise NotImplementedError


class CaseHostView(HostBound, CaseHostMembers):
    """Base of a service bound to the facade: listed names are typed, the rest stay unknown."""
