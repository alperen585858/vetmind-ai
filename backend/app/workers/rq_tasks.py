"""RQ task entrypoints — must be importable by the worker process."""

from __future__ import annotations

import logging
import os
import threading
from contextlib import contextmanager
from typing import Iterator

from app.workers.job_backend import rq_job_timeout_s

logger = logging.getLogger(__name__)


# How long an analysis that ignores its time limit (stuck in native code) is given to end.
_KILL_AFTER_S = 60


@contextmanager
def analysis_time_limit() -> Iterator[None]:
    """RQ's own time limit (``VETMIND_RQ_JOB_TIMEOUT_S``), from the start of the analysis on."""
    from rq.timeouts import JobTimeoutException, get_default_death_penalty_class

    limit = rq_job_timeout_s()
    # RQ kills the job's process 60 s after a limit it knows of; here it knows of none.
    kill = threading.Timer(limit + _KILL_AFTER_S, os._exit, (1,))
    kill.daemon = True
    kill.start()
    try:
        with get_default_death_penalty_class()(limit, JobTimeoutException):
            yield
    finally:
        kill.cancel()


def run_analyze_job(case_id: str, job_id: str) -> None:
    """Executed inside ``rq worker``. Rebuilds a process-local AppContainer.

    Uses run_queued_analyze so versioning, cancel probe, and
    approve-race guards match the thread backend path.
    """
    from app.container import AppContainer

    container = AppContainer()
    try:
        container.analysis.run_queued_analyze(case_id, job_id, time_limit=analysis_time_limit)
    except Exception:  # noqa: BLE001
        logger.exception("RQ analyze failed case=%s job=%s", case_id, job_id)
        from app.schemas.enums import CaseLifecycleStatus, JobStatus, PipelineOutcome

        job = container.repo.get_job(job_id)
        if job is not None and job.status not in {
            JobStatus.COMPLETED,
            JobStatus.CANCELLED,
            JobStatus.FAILED,
            JobStatus.TIMED_OUT,
        }:
            job.status = JobStatus.FAILED
            job.outcome = PipelineOutcome.FAILED
            job.error_message = "RQ worker error: unexpected exception."
            container.repo.save_job(job)
        def _mark_failed() -> None:
            latest = container.repo.get_case(case_id)
            if latest is not None and latest.status == CaseLifecycleStatus.ANALYZING:
                latest.status = CaseLifecycleStatus.FAILED
                container.repo.save_case(latest)

        container.cases.retry_on_conflict(_mark_failed, what=f"rq failure {case_id}")
