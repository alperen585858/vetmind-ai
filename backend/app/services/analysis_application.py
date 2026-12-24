from __future__ import annotations

import logging
from typing import TYPE_CHECKING

from fastapi import HTTPException, status

from app.auth.principal import AuthPrincipal
from app.clock import utcnow as _now
from app.http_errors import api_error
from app.orchestration.model_runs import (
    CONFLICT_RULE,
    conflict_rows,
    conflicting_findings,
    conflicts_between_runs,
    doubts_between_runs,
    matches_between_runs,
)
from app.orchestration.orchestrator import AIOrchestrator
from app.orchestration.progress import apply_pipeline_progress
from app.review_sla import (
    OPEN_REVIEW_STATUSES,
    apply_review_sla,
)
from app.schemas.case import (
    CaseRecord,
)
from app.schemas.enums import (
    CaseLifecycleStatus,
    JobStatus,
    PipelineOutcome,
    ReportStatus,
)
from app.schemas.findings import StructuredFindings
from app.schemas.jobs import AnalysisJob, PipelineResult
from app.schemas.model_runs import CaseModelRuns, ModelConflictMark
from app.security.audit import AuditOutcome
from app.services.analysis_time import AnalysisTimeLeft, time_left
from app.services.case_columns import CaseQuery, scope_for_principal
from app.services.case_errors import retry_on_conflict
from app.services.host_bound import HostBound
from app.services.model_decisions import report_source_job_id, resolved_keys, unresolved_rows
from app.services.report_versioning import (
    attach_pipeline_draft,
)
from app.workers.job_backend import ThreadJobBackend

_log = logging.getLogger(__name__)
# A closed job's lease only has to outlive the other processes' next ticks.
_RECOVER_LEASE_S = 24 * 3600.0
# Ticks a finished result gets while the database answers but refuses it (a lock, a short outage).
_STORE_ATTEMPTS = 4

if TYPE_CHECKING:
    from app.services.case_host import CaseHostView as _HostBase
    from app.services.instance_registry import InstanceRegistry
    from app.storage.leases import LeaseStore
else:
    _HostBase = HostBound


class AnalysisApplication(_HostBase):
    """Synchronous and queued analysis, job control, and findings reads."""

    # Live API processes (services/instance_registry.py); set by the container. None: one process.
    instances: InstanceRegistry | None = None
    # Shared leases (storage/leases.py); set by the container. None: memory mode, one process.
    leases: LeaseStore | None = None

    def __init__(self, host: object) -> None:
        super().__init__(host)
        # Runs of this process whose outcome is not stored yet: job id -> (case id, pipeline
        # copy of the case, result). No result: the run broke before the pipeline finished.
        self._unsaved_runs: dict[str, tuple[str, CaseRecord | None, PipelineResult | None]] = {}
        self._store_attempts: dict[str, int] = {}

    def _acquire_analyze_slot(self) -> None:
        if not self._analyze_gate.try_acquire():
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=api_error(
                    "concurrent_analyze_limit",
                    f"Too many concurrent analyses (max {self._max_concurrent_analyze}).",
                    max=self._max_concurrent_analyze,
                ),
            )

    def _release_analyze_slot(self) -> None:
        self._analyze_gate.release()

    def _assert_analyzable(self, case: CaseRecord) -> None:
        if case.status == CaseLifecycleStatus.CANCELLED:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error("case_cancelled", "This case was cancelled and cannot be analysed."),
            )
        if getattr(case, "vet_verified", True) is False:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error(
                    "needs_vet_verification",
                    "Owner submissions require veterinary verification before analysis.",
                ),
            )
        if case.status == CaseLifecycleStatus.AWAITING_CLASSIFICATION_CONFIRMATION:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error(
                    "classification_unconfirmed",
                    "Cannot analyze until DICOM metadata classification is confirmed.",
                ),
            )
        if not case.classification_confirmed:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error(
                    "classification_unconfirmed",
                    "Cannot analyze: classification_confirmed is false.",
                ),
            )
        if case.status == CaseLifecycleStatus.APPROVED:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error(
                    "approved_needs_revision",
                    "Cannot re-analyze an approved case. "
                    "Request revision first so a new mutable report version can be created.",
                ),
            )
        if case.status == CaseLifecycleStatus.ANALYZING and case.latest_job_id:
            active = self._repo.get_job(case.latest_job_id)
            if active is not None and active.status in {
                JobStatus.QUEUED,
                JobStatus.RUNNING,
                JobStatus.CANCEL_REQUESTED,
            }:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=api_error(
                        "analysis_in_progress",
                        "Analysis already in progress for this case.",
                    ),
                )

    def analyze(self, case_id: str, *, principal: AuthPrincipal | None = None) -> PipelineResult:
        """Run the pipeline synchronously and return the completed job result."""
        with self._lock:
            case = self.get_case(case_id, principal=principal)
            self._assert_analyzable(case)
            job = AIOrchestrator.new_job(case.case_id)
            case.latest_job_id = job.job_id
            case.status = CaseLifecycleStatus.ANALYZING
            case.updated_at = _now()
            self._repo.save_case(case)
            self._repo.save_job(job)
        self._acquire_analyze_slot()
        try:
            # Deep copy so orchestrator cannot mutate the repository's live case object
            # (InMemoryCaseRepository returns the same reference — approve-race safety).
            working = case.model_copy(deep=True)
            report_language = self._resolve_report_language(working, principal=principal)
            result = self._orchestrator.run(
                working,
                job,
                cancel_probe=lambda: self._job_cancel_requested(job.job_id),
                on_progress=self._persist_job_progress,
                report_language=report_language,
            )
        finally:
            self._release_analyze_slot()
        result = self._persist_pipeline_result(case_id, working, result)
        self._emit_audit("analysis.run", principal=principal, resource=case_id)
        return result

    def _persist_job_progress(self, job: AnalysisJob) -> None:
        """Persist checkpoint progress without clobbering cooperative cancel flags."""
        with self._lock:
            stored = self._repo.get_job(job.job_id)
            if stored is None:
                return
            if stored.status in {
                JobStatus.COMPLETED,
                JobStatus.FAILED,
                JobStatus.CANCELLED,
                JobStatus.TIMED_OUT,
            }:
                return
            if stored.cancel_requested or stored.status == JobStatus.CANCEL_REQUESTED:
                job.cancel_requested = True
                if job.status == JobStatus.RUNNING:
                    job.status = JobStatus.CANCEL_REQUESTED
            self._repo.save_job(job)

    def _job_cancel_requested(self, job_id: str) -> bool:
        """Reload cancel flag from durable storage (SQLite/Postgres workers hold copies)."""
        stored = self._repo.get_job(job_id)
        return bool(
            stored is not None
            and (
                stored.cancel_requested
                or stored.status
                in {JobStatus.CANCEL_REQUESTED, JobStatus.CANCELLED}
            )
        )

    def _persist_pipeline_result(
        self, case_id: str, working: CaseRecord, result: PipelineResult
    ) -> PipelineResult:
        """Merge pipeline outputs onto the latest case; never clobber an approved immutable report.

        A user may change the case while the analysis runs (a message, a note): the merge is
        re-done on the newer version instead of failing the job or dropping their change.
        """
        return retry_on_conflict(
            lambda: self._persist_pipeline_result_once(case_id, working, result), what=f"analysis result {case_id}"
        )

    def _persist_pipeline_result_once(
        self, case_id: str, working: CaseRecord, result: PipelineResult
    ) -> PipelineResult:
        with self._lock:
            latest = self._repo.get_case(case_id)
            if latest is None:
                self._repo.save_job(result.job)
                return result
            approved = latest.status == CaseLifecycleStatus.APPROVED or (
                latest.draft_report is not None and latest.draft_report.immutable
            )
            has_immutable_history = any(v.immutable for v in (latest.report_versions or []))
            if (approved or has_immutable_history) and latest.status == CaseLifecycleStatus.APPROVED:
                # Never mutate an approved case / immutable snapshots from any analyze path.
                if result.job.status not in {
                    JobStatus.CANCELLED,
                    JobStatus.FAILED,
                    JobStatus.TIMED_OUT,
                }:
                    result.job.status = JobStatus.FAILED
                    result.job.outcome = PipelineOutcome.FAILED
                    result.job.error_message = (
                        "Analysis discarded: case was approved while analysis was in flight. "
                        "Approved immutable report was preserved."
                    )
                    result.job.completed_at = _now()
                self._repo.save_job(result.job)
                return result

            # Failed/cancelled re-analyze must not wipe a prior approvable draft.
            terminal_fail = result.job.status in {
                JobStatus.CANCELLED,
                JobStatus.FAILED,
                JobStatus.TIMED_OUT,
            }
            prior_draft = latest.draft_report
            latest.structured_findings = working.structured_findings or latest.structured_findings
            latest.latest_job_id = working.latest_job_id
            # A failed or cancelled analysis says nothing about agreement: unknown, never a
            # reassuring 0 (and the old mark belongs to an older analysis, so it goes too).
            latest.model_conflicts = (
                None
                if terminal_fail
                else ModelConflictMark(
                    job_id=result.job.job_id, findings=conflicting_findings(result.job.model_runs), rule=CONFLICT_RULE
                )
            )
            latest.updated_at = working.updated_at
            latest.model_input = working.model_input or latest.model_input
            if result.report is not None:
                self._attach_comparison(latest, result.report)
                attach_pipeline_draft(latest, result.report)
                result.report = latest.draft_report
                latest.status = working.status
                # The clock and the assignment belong on the stored case, not on the pipeline's copy.
                apply_review_sla(latest)
            elif terminal_fail:
                # Preserve previous draft when pipeline produced no new report.
                latest.draft_report = prior_draft
                if prior_draft is not None and prior_draft.status in {
                    ReportStatus.AWAITING_REVIEW,
                    ReportStatus.DRAFT,
                }:
                    latest.status = CaseLifecycleStatus.AWAITING_REVIEW
                    apply_review_sla(latest)
                else:
                    latest.status = working.status
            else:
                latest.draft_report = working.draft_report
                latest.status = working.status
                if latest.status in OPEN_REVIEW_STATUSES:
                    apply_review_sla(latest)
            self._repo.save_job(result.job)
            self._repo.save_case(latest)
            return result

    def run_queued_analyze(self, case_id: str, job_id: str, *, hold_slot: bool = False) -> None:
        """Thread/RQ worker entry: cancel-while-queued, cancel probe, approve-race guard.

        When ``hold_slot`` is False (RQ / direct call), acquires the durable gate here.
        Thread enqueue acquires the slot before scheduling and passes ``hold_slot=True``.
        """
        owns_slot = False
        if not hold_slot:
            if not self._analyze_gate.try_acquire():
                with self._lock:
                    queued = self._repo.get_job(job_id)
                    case = self._repo.get_case(case_id)
                    if queued is not None:
                        queued.status = JobStatus.FAILED
                        queued.outcome = PipelineOutcome.FAILED
                        queued.error_message = (
                            f"Too many concurrent analyses (max {self._max_concurrent_analyze})."
                        )
                        queued.completed_at = _now()
                        self._repo.save_job(queued)
                    if (
                        case is not None
                        and case.status == CaseLifecycleStatus.ANALYZING
                        and case.latest_job_id == job_id
                    ):
                        case.status = CaseLifecycleStatus.FAILED
                        case.updated_at = _now()
                        self._repo.save_case(case)
                return
            owns_slot = True
        working: CaseRecord | None = None
        result: PipelineResult | None = None
        try:
            with self._lock:
                current = self._repo.get_case(case_id)
                queued = self._repo.get_job(job_id)
                if current is None or queued is None:
                    return
                if queued.cancel_requested or queued.status == JobStatus.CANCELLED:
                    queued.status = JobStatus.CANCELLED
                    queued.outcome = PipelineOutcome.FAILED
                    queued.error_message = queued.error_message or "Cancelled while queued."
                    queued.completed_at = queued.completed_at or _now()
                    if current.status == CaseLifecycleStatus.ANALYZING and current.latest_job_id == job_id:
                        # Restore prior draft path via persist rules — mark failed job only.
                        if current.draft_report is not None:
                            current.status = CaseLifecycleStatus.AWAITING_REVIEW
                            apply_review_sla(current)
                        else:
                            current.status = CaseLifecycleStatus.FAILED
                        current.updated_at = _now()
                        self._repo.save_case(current)
                    self._repo.save_job(queued)
                    return
                # Approved while queued (or before worker start): discard without mutating case.
                if current.status == CaseLifecycleStatus.APPROVED or (
                    current.draft_report is not None and current.draft_report.immutable
                ):
                    queued.status = JobStatus.FAILED
                    queued.outcome = PipelineOutcome.FAILED
                    queued.error_message = (
                        "Analysis discarded: case was approved while analysis was in flight. "
                        "Approved immutable report was preserved."
                    )
                    queued.completed_at = _now()
                    self._repo.save_job(queued)
                    return
                working = current.model_copy(deep=True)
                job_working = queued.model_copy(deep=True)
                # Expose running + 0–stage progress before the long orchestrator body.
                if job_working.status == JobStatus.QUEUED:
                    job_working.status = JobStatus.RUNNING
                    job_working.started_at = job_working.started_at or _now()
                    apply_pipeline_progress(job_working, "prep_metadata")
                    self._repo.save_job(job_working)
            report_language = self._resolve_report_language(working)
            result = self._orchestrator.run(
                working,
                job_working,
                cancel_probe=lambda: self._job_cancel_requested(job_id),
                on_progress=self._persist_job_progress,
                report_language=report_language,
            )
            # Preserve job_id identity for persistence (copy may diverge on cancel flags).
            result.job.job_id = job_id
            self._persist_pipeline_result(case_id, working, result)
        except Exception:
            # Usually the database is unreachable, so nothing can be written down now either.
            # RQ workers have no scheduler: there the job fails in Redis as before.
            if isinstance(self._jobs, ThreadJobBackend):
                self._unsaved_runs[job_id] = (case_id, working, result)
            raise
        finally:
            if owns_slot or hold_slot:
                self._release_analyze_slot()

    def enqueue_analyze(
        self,
        case_id: str,
        *,
        idempotency_key: str | None = None,
        principal: AuthPrincipal | None = None,
    ) -> AnalysisJob:
        """Queue analysis via job backend (thread default, optional RQ).

        Idempotent while a job is queued/running for the case: returns the active job.
        Poll GET /jobs/{job_id}. Cancel via POST /jobs/{job_id}/cancel (cooperative).
        Shares the same durable concurrency gate as sync analyze.
        """
        key = (idempotency_key or "").strip() or None
        with self._lock:
            case = self.get_case(case_id, principal=principal)
            # Duplicate submission: return in-flight job instead of starting another.
            if case.status == CaseLifecycleStatus.ANALYZING and case.latest_job_id:
                existing = self._repo.get_job(case.latest_job_id)
                if existing is not None and existing.status in {
                    JobStatus.QUEUED,
                    JobStatus.RUNNING,
                    JobStatus.CANCEL_REQUESTED,
                }:
                    return existing
            # Same Idempotency-Key on latest job → return that job (completed or not).
            if key and case.latest_job_id:
                prior = self._repo.get_job(case.latest_job_id)
                if prior is not None and prior.idempotency_key == key:
                    return prior
            self._assert_analyzable(case)
            if getattr(self._jobs, "name", "") == "rq":
                from app.services.repository import InMemoryCaseRepository

                if isinstance(self._repo, InMemoryCaseRepository):
                    raise HTTPException(
                        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                        detail="RQ job backend requires durable storage (sqlite/postgres), not memory.",
                    )

        # Fail-fast concurrency (same policy as sync). Slot held until worker finishes.
        is_rq = getattr(self._jobs, "name", "") == "rq"
        if not is_rq:
            self._acquire_analyze_slot()
        try:
            with self._lock:
                case = self.get_case(case_id, principal=principal)
                self._assert_analyzable(case)
                job = AIOrchestrator.new_job(case.case_id)
                job.status = JobStatus.QUEUED
                if key:
                    job.idempotency_key = key
                case.latest_job_id = job.job_id
                case.status = CaseLifecycleStatus.ANALYZING
                case.updated_at = _now()
                self._repo.save_case(case)
                self._repo.save_job(job)

            def _worker() -> None:
                # Thread path already holds the slot; RQ acquires inside run_queued_analyze.
                self.run_queued_analyze(case_id, job.job_id, hold_slot=not is_rq)

            self._jobs.enqueue_analyze(case_id, job.job_id, _worker)
            return job
        except Exception:
            if not is_rq:
                self._release_analyze_slot()
            raise

    def recover_interrupted_jobs(self) -> int:
        """Close analyses a previous process left unfinished (#118). Returns how many.

        With the thread job backend an analysis lives only in the process that started it.
        After a restart its job stays queued/running in the database and the case stays
        ANALYZING, so re-analyze answers 409 and cancel never completes. Call once at
        startup, before any request: every such job is failed, its case goes back to the
        prior draft (or FAILED), and the analyze gate's leaked slots are released.

        Not for RQ (jobs survive in Redis and the gate is shared with workers). With several
        API processes on one database, a job whose runner process still beats
        (services/instance_registry.py) is another replica's live work and is left alone.
        """
        if not isinstance(self._jobs, ThreadJobBackend):
            return 0
        instances = self.instances
        recovered = self._close_dead_runner_jobs(startup=True)
        if instances is None or not instances.others_alive():
            # The gate's counter is shared on this host: reset it only when no other process
            # could hold a slot.
            self._analyze_gate.reset()
        return recovered

    def recover_stale_jobs(self) -> int:
        """Close analyses whose process on this machine has exited since. Returns how many.

        A quick restart (``--reload``) starts the new process while the killed one's last beat
        is still fresh, so ``recover_interrupted_jobs`` leaves its analysis alone as live work,
        and nothing looked at it again: the case stayed ANALYZING for good. The background
        scheduler calls this every tick. Only a job whose runner ran on this host and whose
        process no longer exists is closed: a live process whose beat stalls is never judged
        dead, and another host's jobs wait for its restart as before. One process wins a
        per-job lease, so only it closes the job and gives back the slot its process held on
        this host's gate.
        """
        if not isinstance(self._jobs, ThreadJobBackend) or self.instances is None:
            return 0
        recovered = self._close_dead_runner_jobs(startup=False)
        for _ in range(recovered):
            self._analyze_gate.release()
        return recovered

    def settle_unsaved_runs(self) -> int:
        """Store results that could not be written when their analysis ended. Returns how many
        runs were settled.

        Without this the case stayed ANALYZING until a restart, and a finished analysis was
        lost. The background scheduler calls it every tick. While the database is still away
        nothing below works and the run waits; if only the result cannot be stored, after
        ``_STORE_ATTEMPTS`` tries the analysis is failed, so the user can start it again.
        """
        settled = 0
        for job_id, (case_id, working, result) in list(self._unsaved_runs.items()):
            try:
                self._settle_unsaved_run(job_id, case_id, working, result)
            except Exception as exc:  # noqa: BLE001 — still unreachable: the next tick tries again
                # Only the type: a database message can hold report text.
                _log.warning("outcome of analysis %s still not stored (%s); retrying", job_id, type(exc).__name__)
                continue
            del self._unsaved_runs[job_id]
            self._store_attempts.pop(job_id, None)
            settled += 1
        return settled

    def _settle_unsaved_run(
        self, job_id: str, case_id: str, working: CaseRecord | None, result: PipelineResult | None
    ) -> None:
        job = self._repo.get_job(job_id)
        case = self._repo.get_case(case_id)
        if job is None or case is None:
            return
        latest = case.latest_job_id == job_id
        if job.completed_at is not None and not (latest and case.status == CaseLifecycleStatus.ANALYZING):
            return  # the write had arrived after all, only its answer was lost
        if working is not None and result is not None and latest and not job.cancel_requested:
            try:
                self._persist_pipeline_result(case_id, working, result)
                return
            except Exception as exc:  # noqa: BLE001 — closed as failed below, if the database answers
                self._store_attempts[job_id] = self._store_attempts.get(job_id, 0) + 1
                if self._store_attempts[job_id] < _STORE_ATTEMPTS:
                    raise
                _log.warning("result of analysis %s could not be stored (%s)", job_id, type(exc).__name__)
        with self._lock:
            job = self._repo.get_job(job_id)
            case = self._repo.get_case(case_id)
            if job is None or case is None:
                return
            if job.cancel_requested:
                self._close_open_job(job, case, JobStatus.CANCELLED, "Cancelled by request.")
            else:
                self._close_open_job(
                    job, case, JobStatus.FAILED, "The analysis result could not be saved. Start the analysis again."
                )

    def _close_open_job(self, job: AnalysisJob, case: CaseRecord, job_status: JobStatus, message: str) -> None:
        """End a job that produced nothing usable; its case goes back to the prior draft or FAILED."""
        job.status = job_status
        job.outcome = PipelineOutcome.FAILED
        job.error_message = message
        job.completed_at = _now()
        self._repo.save_job(job)
        if case.latest_job_id == job.job_id and case.status == CaseLifecycleStatus.ANALYZING:
            # Same rule as cancel: keep a prior approvable draft.
            if case.draft_report is not None and not case.draft_report.immutable:
                case.status = CaseLifecycleStatus.AWAITING_REVIEW
                apply_review_sla(case)
            else:
                case.status = CaseLifecycleStatus.FAILED
            case.updated_at = _now()
            self._repo.save_case(case)
        self._emit_audit(
            "analysis.interrupted",
            principal=None,
            resource=case.case_id,
            outcome=AuditOutcome.ERROR,
            detail=job.job_id,
        )

    def _close_dead_runner_jobs(self, *, startup: bool) -> int:
        instances = self.instances
        recovered = 0
        with self._lock:
            # Read the open jobs, not the cases: a case can leave ANALYZING while its job
            # still runs (approved or rejected during a re-analysis), and that job must
            # be closed too. Only a case's latest job is closed, as before (#342).
            for open_job in sorted(self._repo.list_open_jobs(), key=lambda j: j.job_id):
                case = self._repo.get_case(open_job.case_id)
                if case is None or case.latest_job_id != open_job.job_id:
                    continue
                if not startup:
                    # The operating system, not the beat, says whether a process here is gone.
                    if instances is None or not instances.exited_here(open_job.runner_id):
                        continue  # still running, elsewhere, or no runner id: only a restart may close it
                    if self.leases is not None and not self.leases.try_claim(
                        f"recover:{open_job.job_id}", _RECOVER_LEASE_S
                    ):
                        continue  # another process on this host closed it
                elif (
                    instances is not None
                    and open_job.runner_id != instances.instance_id  # this process just started: none of its jobs runs
                    and instances.alive(open_job.runner_id)
                ):
                    continue  # another replica is running it
                self._close_open_job(
                    open_job,
                    case,
                    JobStatus.FAILED,
                    "Analysis interrupted: the server restarted. Start the analysis again.",
                )
                recovered += 1
        return recovered

    def fill_model_conflicts(self) -> int:
        """Work out the worklist's "models disagree" mark for waiting cases that lack it or
        were counted with an older conflict rule (#401).

        Cases analysed before the mark existed (migration 0015), whose last analysis was
        cancelled, or whose mark predates ``CONFLICT_RULE``. Approved and closed cases keep
        their mark. Call once at startup; a second call finds nothing to do. Returns how many.
        """
        open_review = frozenset(s.value for s in OPEN_REVIEW_STATUSES)
        unknown = CaseQuery(statuses=open_review, model_conflict_unknown=True)
        todo = [row["case_id"] for row in self._repo.query_summaries(unknown)]
        # List rows only (no case documents): the stored rule says which marks are stale.
        todo += [
            row["case_id"]
            for row in self._repo.query_summaries(CaseQuery(statuses=open_review))
            if row.get("_model_conflicts") is not None
            and (row.get("_model_conflict_rule") or 1) < CONFLICT_RULE
        ]
        done = 0
        for case_id in dict.fromkeys(todo):
            try:
                done += retry_on_conflict(lambda cid=case_id: self._fill_model_conflict(cid), what=f"model mark {case_id}")  # type: ignore[misc]
            except Exception as exc:  # noqa: BLE001 - one unreadable case must not stop the start
                _log.warning("model conflicts of %s not worked out: %s", case_id, type(exc).__name__)
        return done

    def refresh_model_conflict(self, case_id: str) -> bool:
        """Count the mark again after a conflict decision (rows awaiting a decision changed)."""
        return retry_on_conflict(
            lambda: self._fill_model_conflict(case_id, force=True), what=f"model mark {case_id}"
        )

    def _fill_model_conflict(self, case_id: str, *, force: bool = False) -> bool:
        with self._lock:
            case = self._repo.get_case(case_id)
            if case is None or not case.latest_job_id:
                return False
            mark = case.model_conflicts
            fresh = mark is not None and mark.job_id == case.latest_job_id and mark.rule >= CONFLICT_RULE
            if fresh and not force:
                return False  # counted meanwhile, with the current rule
            job = self._repo.get_job(case.latest_job_id)
            if job is not None and job.status in {JobStatus.CANCELLED, JobStatus.FAILED, JobStatus.TIMED_OUT}:
                return False  # the last analysis did not finish: stays unknown
            runs = self._repo.list_model_runs(case_id).get(case.latest_job_id, [])
            # Rows still awaiting a decision: a decided conflict no longer needs the worklist.
            waiting = unresolved_rows(case.latest_job_id, conflict_rows(runs), self._repo.list_model_decisions(case_id))
            if mark is not None and mark.job_id == case.latest_job_id and mark.findings == len(waiting) and fresh:
                return False
            case.model_conflicts = ModelConflictMark(
                job_id=case.latest_job_id, findings=len(waiting), rule=CONFLICT_RULE
            )
            self._repo.save_case(case)
            return True

    def request_cancel_job(
        self, job_id: str, *, principal: AuthPrincipal | None = None
    ) -> AnalysisJob:
        """Cooperative cancel request. Does not kill threads; orchestrator checks the flag."""
        with self._lock:
            job = self.get_job(job_id, principal=principal)
            if job.status in {
                JobStatus.COMPLETED,
                JobStatus.FAILED,
                JobStatus.CANCELLED,
                JobStatus.TIMED_OUT,
            }:
                return job
            job.cancel_requested = True
            if job.status == JobStatus.QUEUED:
                job.status = JobStatus.CANCELLED
                job.outcome = PipelineOutcome.FAILED
                job.error_message = "Cancelled while queued."
                job.completed_at = _now()
                case = self._repo.get_case(job.case_id)
                if case is not None and case.latest_job_id == job.job_id:
                    # Do not wipe a prior approvable draft when cancelling a queued re-analyze.
                    if case.draft_report is not None and not case.draft_report.immutable:
                        case.status = CaseLifecycleStatus.AWAITING_REVIEW
                        apply_review_sla(case)
                    else:
                        case.status = CaseLifecycleStatus.FAILED
                    case.updated_at = _now()
                    self._repo.save_case(case)
            else:
                job.status = JobStatus.CANCEL_REQUESTED
            self._repo.save_job(job)
            return job

    def get_job(self, job_id: str, *, principal: AuthPrincipal | None = None) -> AnalysisJob:
        job = self._repo.get_job(job_id)
        if job is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Job not found.")
        # Enforce case-level access for job status (prevents cross-tenant job polling).
        self.get_case(job.case_id, principal=principal)
        return job

    def get_job_time_left(self, job_id: str, *, principal: AuthPrincipal | None = None) -> AnalysisTimeLeft:
        job = self.get_job(job_id, principal=principal)
        clinic = self.get_case(job.case_id, principal=principal).clinic_id
        # Only runs of the case's own clinic that the caller may see.
        query = CaseQuery(
            scope=scope_for_principal(principal, isolation=self._tenant_isolation),
            clinic_ids=frozenset({clinic}) if clinic else None,
        )
        past: list[AnalysisJob] = []
        if clinic or not self._tenant_isolation:
            past = self._repo.recent_real_jobs(query, limit=20)
        return time_left(job, past, now=_now())

    def list_model_runs(
        self, case_id: str, *, principal: AuthPrincipal | None = None
    ) -> list[CaseModelRuns]:
        """Original per-model outputs of every analysis of the case, newest first."""
        case = self.get_case(case_id, principal=principal)
        entries: list[CaseModelRuns] = []
        decisions = self._repo.list_model_decisions(case_id)
        source = report_source_job_id(self._repo, case)
        for job_id, runs in self._repo.list_model_runs(case_id).items():
            job = self._repo.get_job(job_id)
            conflicts = conflicts_between_runs(runs)
            done = resolved_keys(job_id, decisions)
            rows = [r.model_copy(update={"resolved": r.key in done}) for r in conflict_rows(runs, conflicts)]
            entries.append(
                CaseModelRuns(
                    job_id=job_id,
                    started_at=job.started_at if job else None,
                    completed_at=job.completed_at if job else None,
                    job_status=job.status.value if job else "unknown",
                    is_latest=job_id == case.latest_job_id,
                    is_report_source=job_id == source,
                    runs=runs,
                    conflicts=conflicts,
                    conflict_rows=rows,
                    matches=matches_between_runs(runs, conflicts),
                    doubts=doubts_between_runs(runs, conflicts),
                )
            )
        entries.sort(
            key=lambda e: (e.started_at.timestamp() if e.started_at else 0.0, e.job_id), reverse=True
        )
        return entries

    def get_findings(self, case_id: str, *, principal: AuthPrincipal | None = None) -> StructuredFindings:
        case = self.get_case(case_id, principal=principal)
        if case.structured_findings is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Structured findings are not available yet.")
        return case.structured_findings

