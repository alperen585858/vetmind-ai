from __future__ import annotations

import logging
from contextlib import nullcontext
from functools import partial
from typing import TYPE_CHECKING, Callable, ContextManager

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
from app.services.ai_module_gate import refuse_outside_ai_module
from app.services.analysis_time import AnalysisTimeLeft, queued_ahead, time_left
from app.services.case_columns import CaseQuery, scope_for_principal
from app.services.case_errors import retry_on_conflict
from app.services.host_bound import HostBound
from app.services.model_decisions import report_source_job_id, resolved_keys, unresolved_rows
from app.services.report_versioning import (
    attach_pipeline_draft,
)
from app.workers.job_backend import ThreadJobBackend
from app.workers.process_id import INSTANCE_ID

_log = logging.getLogger(__name__)
# A closed job's lease only has to outlive the other processes' next ticks.
_RECOVER_LEASE_S = 24 * 3600.0
# Ticks a finished result gets while the database answers but refuses it (a lock, a short outage).
_STORE_ATTEMPTS = 4
# How the drivers and app.storage.sql call "the database cannot be reached".
_DATABASE_AWAY = {"OperationalError", "InterfaceError", "DatabaseUnavailableError"}

if TYPE_CHECKING:
    from app.services.case_host import CaseHostView as _HostBase
    from app.services.instance_registry import InstanceRegistry
    from app.storage.leases import LeaseStore
else:
    _HostBase = HostBound


def _database_away(exc: Exception) -> bool:
    return any(c.__name__ in _DATABASE_AWAY for c in type(exc).__mro__)


def _asked_order(job: AnalysisJob) -> tuple[float, str]:
    return (job.queued_at.timestamp() if job.queued_at else 0.0, job.job_id)


def _mark_running(job: AnalysisJob) -> None:
    job.status = JobStatus.RUNNING
    job.started_at = job.started_at or _now()
    apply_pipeline_progress(job, "prep_metadata")


def _mark_waiting(job: AnalysisJob) -> None:
    job.status = JobStatus.QUEUED
    job.started_at = None
    apply_pipeline_progress(job, "queued")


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
        # Background jobs this process has a thread for, from the queue to the end of the run.
        self._in_hand: set[str] = set()
        # Jobs whose turn came while the database was away: nothing ran, they wait again.
        self._not_begun: set[str] = set()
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
        if case.draft_report is not None:
            # A run without a draft would take away the text the specialist already has.
            refuse_outside_ai_module(self._orchestrator, case)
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
        """Run the pipeline synchronously and return the completed job result.

        The caller waits on the request, so a full gate answers 429 instead of queueing. The slot
        comes first: a refused request must not leave the case ANALYZING with a job nobody runs.
        """
        self._assert_analyzable(self.get_case(case_id, principal=principal))
        self._acquire_analyze_slot()
        try:
            with self._lock:
                case = self.get_case(case_id, principal=principal)
                self._assert_analyzable(case)
                job = AIOrchestrator.new_job(case.case_id)
                case.latest_job_id = job.job_id
                case.status = CaseLifecycleStatus.ANALYZING
                case.updated_at = _now()
                self._repo.save_case(case)
                self._repo.save_job(job)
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
        """Persist checkpoint progress without clobbering cooperative cancel flags.

        One compare-and-set step (``change_job``): a cancel written by another process (the API,
        while an RQ worker runs the job) between our read and our write is never overwritten.
        """
        ended = {JobStatus.COMPLETED, JobStatus.FAILED, JobStatus.CANCELLED, JobStatus.TIMED_OUT}

        def carry_progress(stored: AnalysisJob) -> None:
            cancel = stored.cancel_requested or stored.status == JobStatus.CANCEL_REQUESTED
            if cancel:
                job.cancel_requested = True
                if job.status == JobStatus.RUNNING:
                    job.status = JobStatus.CANCEL_REQUESTED
            for name in AnalysisJob.model_fields:
                setattr(stored, name, getattr(job, name))

        with self._lock:
            for _ in range(8):
                if self._repo.change_job(job.job_id, when=lambda s: s.status not in ended, change=carry_progress):
                    return
                stored = self._repo.get_job(job.job_id)
                if stored is None or stored.status in ended:
                    return
            _log.warning("job progress not saved: job %s kept changing", job.job_id)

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
            if not terminal_fail:
                latest.not_analyzed_reasons = list(working.not_analyzed_reasons)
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

    def _still_queued(self, job_id: str) -> bool:
        """False once a waiting job was cancelled, closed or deleted. A failed read keeps it waiting:
        a database that is away for a moment must not end a job nobody would then close."""
        try:
            job = self._repo.get_job(job_id)
        except Exception as exc:  # noqa: BLE001
            _log.warning("queued job %s could not be read, still waiting: %s", job_id, type(exc).__name__)
            return True
        return (
            job is not None and job.status == JobStatus.QUEUED and not job.cancel_requested and self._is_mine(job)
        )

    @property
    def _me(self) -> str:
        return self.instances.instance_id if self.instances is not None else INSTANCE_ID

    def _is_mine(self, job: AnalysisJob) -> bool:
        """May this process run the job? Another process may have taken a waiting job over. RQ
        hands a job to one worker itself, and ``runner_id`` then names the API process."""
        return not isinstance(self._jobs, ThreadJobBackend) or job.runner_id in (None, self._me)

    def _begin_queued_run(
        self, case_id: str, job_id: str, has_slot: bool
    ) -> tuple[CaseRecord, AnalysisJob] | None:
        """Mark a queued job running. None: it was cancelled, closed, discarded or taken over meanwhile."""
        with self._lock:
            current = self._repo.get_case(case_id)
            queued = self._repo.get_job(job_id)
            if current is None or queued is None:
                return None
            if not self._is_mine(queued):
                return None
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
                return None
            if not has_slot or queued.status not in (JobStatus.QUEUED, JobStatus.RUNNING):
                return None  # closed by someone else while it waited: not ours to run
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
                return None
            if current.draft_report is not None and self._orchestrator.outside_ai_module(current):
                # Queued before the limit or before a correction: running it would take the draft away.
                queued.status = JobStatus.FAILED
                queued.outcome = PipelineOutcome.FAILED
                queued.error_message = "Analysis not run: the AI does not support this kind of study. The draft was kept."
                queued.completed_at = _now()
                if current.status == CaseLifecycleStatus.ANALYZING and current.latest_job_id == job_id:
                    current.status = CaseLifecycleStatus.AWAITING_REVIEW
                    apply_review_sla(current)
                    current.updated_at = _now()
                    self._repo.save_case(current)
                self._repo.save_job(queued)
                return None
            working = current.model_copy(deep=True)
            if queued.status == JobStatus.RUNNING:
                if isinstance(self._jobs, ThreadJobBackend):
                    return None  # it has begun already
                return working, queued.model_copy(deep=True)  # RQ gave the job to a worker again
            # Expose running + 0–stage progress before the long orchestrator body. In one step:
            # a process that takes the job over at this moment wins or loses, never both run it.
            begun = self._repo.change_job(
                job_id,
                when=lambda j: j.status == JobStatus.QUEUED and not j.cancel_requested and self._is_mine(j),
                change=_mark_running,
            )
            return (working, begun.model_copy(deep=True)) if begun is not None else None

    def run_queued_analyze(
        self, case_id: str, job_id: str, *, time_limit: Callable[[], ContextManager[object]] = nullcontext
    ) -> None:
        """Execute a previously enqueued job (thread worker or RQ).

        Waits for its turn at the durable gate, first come first served in this process. Cancelling
        ends the wait. An analysis is never refused for being one too many. ``time_limit`` is held
        only while the analysis itself runs: waiting costs it no time.
        """
        has_slot = False
        working: CaseRecord | None = None
        result: PipelineResult | None = None
        try:
            has_slot = self._start_queue.wait_turn(job_id, still_wanted=lambda: self._still_queued(job_id))
            begun = self._begin_queued_run(case_id, job_id, has_slot)
            if begun is None:
                return
            working, job_working = begun
            report_language = self._resolve_report_language(working)
            with time_limit():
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
        except Exception as exc:
            # Usually the database is unreachable, so nothing can be written down now either.
            # RQ workers have no scheduler: there the job fails in Redis as before.
            if isinstance(self._jobs, ThreadJobBackend):
                if working is None and _database_away(exc):
                    self._not_begun.add(job_id)
                else:
                    self._unsaved_runs[job_id] = (case_id, working, result)
            raise
        finally:
            if has_slot:
                self._release_analyze_slot()
            self._in_hand.discard(job_id)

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
        Shares the same durable concurrency gate as sync analyze, but waits for a slot
        (``run_queued_analyze``) where sync analyze answers 429.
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

            job = AIOrchestrator.new_job(case.case_id)
            job.status = JobStatus.QUEUED
            job.queued_at = _now()
            job.runner_id = self._me
            if key:
                job.idempotency_key = key
            case.latest_job_id = job.job_id
            case.status = CaseLifecycleStatus.ANALYZING
            case.updated_at = _now()
            self._repo.save_case(case)
            self._repo.save_job(job)
            self._in_hand.add(job.job_id)

        try:
            self._start_waiting(job)
        except Exception as exc:
            if isinstance(self._jobs, ThreadJobBackend):
                raise
            # RQ: nothing sweeps a job that never reached the queue (recover_* are thread-only), so
            # it would stay QUEUED and the case ANALYZING for good. Close it now; the user retries.
            _log.warning("analysis queue unreachable case=%s job=%s: %s", job.case_id, job.job_id, type(exc).__name__)
            self.close_ended_run(job.case_id, job.job_id, "The analysis queue could not be reached; start the analysis again.")
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=api_error("analysis_queue_unavailable", "The analysis queue could not be reached. Try again shortly."),
            ) from exc
        return job

    def _start_waiting(self, job: AnalysisJob) -> None:
        """Give a queued job its place in line and the thread that waits there."""
        if isinstance(self._jobs, ThreadJobBackend):
            self._in_hand.add(job.job_id)
            self._start_queue.join(job.job_id, asked_at=job.queued_at.timestamp() if job.queued_at else None)
        try:
            self._jobs.enqueue_analyze(
                job.case_id, job.job_id, partial(self.run_queued_analyze, job.case_id, job.job_id)
            )
        except Exception:
            # Never block those behind it; the scheduler starts it again (``recover_stale_jobs``).
            self._start_queue.leave(job.job_id)
            self._in_hand.discard(job.job_id)
            raise

    def recover_interrupted_jobs(self) -> int:
        """Close analyses a previous process left unfinished (#118). Returns how many.

        With the thread job backend an analysis lives only in the process that started it.
        After a restart its job stays queued/running in the database and the case stays
        ANALYZING, so re-analyze answers 409 and cancel never completes. Call once at
        startup, before any request: a job that had started is failed, its case goes back to the
        prior draft (or FAILED), and the analyze gate's leaked slots are released. A job that
        only waited for its turn lost nothing: it waits here again, in the same order (#528).

        Not for RQ (jobs survive in Redis and the gate is shared with workers). With several
        API processes on one database, a job whose runner process still beats
        (services/instance_registry.py) is another replica's live work and is left alone.
        """
        if not isinstance(self._jobs, ThreadJobBackend):
            return 0
        instances = self.instances
        if instances is None or not instances.others_alive():
            # The gate is shared on this host: free it only when no other process could hold a
            # slot, and before the jobs below ask for one.
            self._analyze_gate.reset()
        return self._recover_open_jobs(startup=True)

    def recover_stale_jobs(self) -> int:
        """Close analyses whose process on this machine has exited since. Returns how many.

        A quick restart (``--reload``) starts the new process while the killed one's last beat
        is still fresh, so ``recover_interrupted_jobs`` leaves its analysis alone as live work,
        and nothing looked at it again: the case stayed ANALYZING for good. The background
        scheduler calls this every tick. A started job is closed only when its runner ran on
        this host and no longer exists: a live process whose beat stalls is never judged
        dead, and another host's jobs wait for its restart as before. One process wins a
        per-job lease, so only it closes the job. The gate frees a dead process's slot itself.

        A job that still waits has more ways back into the line, because taking it over is one
        step (``change_job``) and only its owner can start it: its runner is gone or silent, or
        it is ours and has no thread (the database was away when its turn came).
        """
        if not isinstance(self._jobs, ThreadJobBackend) or self.instances is None:
            return 0
        self._analyze_gate.forget_other_hosts(self.instances.alive)
        for job_id in list(self._not_begun):
            if job_id in self._in_hand:
                continue  # its thread is just ending
            # The answer to "it runs now" may have been lost, though it was written.
            self._repo.change_job(
                job_id, when=lambda j: j.status == JobStatus.RUNNING and self._is_mine(j), change=_mark_waiting
            )
            job = self._repo.get_job(job_id)
            if job is not None and job.status == JobStatus.CANCEL_REQUESTED:
                self._unsaved_runs[job_id] = (job.case_id, None, None)  # nobody runs it: close it
            self._not_begun.discard(job_id)
        return self._recover_open_jobs(startup=False)

    def _nobody_waits_with(self, job: AnalysisJob) -> bool:
        if job.runner_id == self._me:
            return job.job_id not in self._in_hand and job.job_id not in self._unsaved_runs
        instances = self.instances
        return instances is None or instances.exited_here(job.runner_id) or not instances.alive(job.runner_id)

    def _wait_again(self, job: AnalysisJob) -> None:
        """Take over a waiting job and put it back in line, at its old place. A failure leaves it
        to the next tick and does not keep the other jobs from theirs."""
        me = self._me

        def _now_mine(j: AnalysisJob) -> None:
            j.runner_id = me

        try:
            taken = self._repo.change_job(
                job.job_id,
                when=lambda j: j.status == JobStatus.QUEUED and not j.cancel_requested and j.runner_id == job.runner_id,
                change=_now_mine,
            )
            if taken is None:
                return  # cancelled, or another process was first
            self._start_waiting(taken)
            self._emit_audit("analysis.requeued", principal=None, resource=job.case_id, detail=job.job_id)
        except Exception as exc:  # noqa: BLE001
            _log.warning("waiting analysis %s could not be taken over (%s)", job.job_id, type(exc).__name__)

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
        if not self._is_mine(job):
            return  # it never began here, and another process has taken it over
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

    def close_ended_run(self, case_id: str, job_id: str, message: str) -> None:
        """Close a job whose run ended without closing it (RQ). One that did close stays as it is."""

        def _close() -> None:
            with self._lock:
                job = self._repo.get_job(job_id)
                case = self._repo.get_case(case_id)
                if job is None or case is None:
                    return
                if job.completed_at is not None and not (
                    case.latest_job_id == job_id and case.status == CaseLifecycleStatus.ANALYZING
                ):
                    return
                if job.cancel_requested:
                    self._close_open_job(job, case, JobStatus.CANCELLED, "Cancelled by request.")
                else:
                    self._close_open_job(job, case, JobStatus.FAILED, message)

        retry_on_conflict(_close, what=f"ended analysis {case_id}")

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

    def _recover_open_jobs(self, *, startup: bool) -> int:
        """Put the waiting jobs of processes that are gone back in line and close their started
        ones. Returns how many were closed."""
        instances = self.instances
        closed = 0
        with self._lock:
            # Read the open jobs, not the cases: a case can leave ANALYZING while its job
            # still runs (approved or rejected during a re-analysis), and that job must
            # be closed too. Only a case's latest job is closed, as before (#342).
            # Oldest first: a waiting job can start as soon as it is back in line.
            for open_job in sorted(self._repo.list_open_jobs(), key=_asked_order):
                case = self._repo.get_case(open_job.case_id)
                if case is None or case.latest_job_id != open_job.job_id:
                    continue
                if (
                    open_job.status == JobStatus.QUEUED
                    and open_job.queued_at is not None  # without it: from before the waiting line
                    and not open_job.cancel_requested
                    and case.status == CaseLifecycleStatus.ANALYZING
                ):
                    if self._nobody_waits_with(open_job):
                        self._wait_again(open_job)
                    continue
                if not startup:
                    # The operating system, not the beat, says whether a process here is gone.
                    if instances is None or not instances.exited_here(open_job.runner_id):
                        continue  # still running, elsewhere, or no runner id: only a restart may close it
                elif (
                    instances is not None
                    and open_job.runner_id != instances.instance_id  # this process just started: none of its jobs runs
                    and instances.alive(open_job.runner_id)
                ):
                    continue  # another replica is running it
                if not startup and self.leases is not None and not self.leases.try_claim(
                    f"recover:{open_job.job_id}", _RECOVER_LEASE_S
                ):
                    continue  # another process on this host closed it
                closed += 1
                self._close_open_job(
                    open_job,
                    case,
                    JobStatus.FAILED,
                    "Analysis interrupted: the server restarted. Start the analysis again.",
                )
        return closed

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
        if job.status == JobStatus.QUEUED:
            # Every clinic shares the machine, so the count spans all of them. Only the number leaves.
            return AnalysisTimeLeft(state="queued", ahead=queued_ahead(job, self._repo.list_open_jobs()))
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

