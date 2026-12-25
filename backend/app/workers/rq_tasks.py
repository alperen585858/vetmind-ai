"""RQ task entrypoints — must be importable by the worker process."""

from __future__ import annotations

import faulthandler
import logging
import subprocess
import sys
from contextlib import contextmanager
from typing import TYPE_CHECKING, Any, Iterator

from app.workers.job_backend import rq_job_timeout_s

if TYPE_CHECKING:
    from rq import Worker

logger = logging.getLogger(__name__)

_ENDED = "The analysis took too long or its process ended. Start the analysis again."


@contextmanager
def analysis_time_limit() -> Iterator[None]:
    """End this job's process once the analysis runs longer than ``VETMIND_RQ_JOB_TIMEOUT_S``.

    The process ends, no exception: the pipeline catches those (a model that fails must not end
    the analysis) and would carry on. The timer is a C thread, so code that holds the interpreter
    lock cannot stop it either. It writes to stderr (2) where the code was, without any values.
    The worker then closes the job and its case (``close_killed_job``).
    """
    faulthandler.dump_traceback_later(rq_job_timeout_s(), exit=True, file=2)
    try:
        yield
    finally:
        faulthandler.cancel_dump_traceback_later()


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
        container.analysis.close_ended_run(case_id, job_id, "RQ worker error: unexpected exception.")


def close_killed_job(job: Any, _pid: int, _status: int, _usage: object) -> None:
    """The worker calls this when the process of a job ended before the job did: over its time
    limit, or killed (out of memory). Nobody else would close the case.

    In a process of its own: the worker forks its next jobs, which must not inherit an open
    database connection. It never raises, so RQ still marks its own job failed.
    """
    try:
        case_id, job_id = job.args
        subprocess.run([sys.executable, "-m", "app.workers.rq_tasks", case_id, job_id], check=True, timeout=300)
    except Exception as exc:  # noqa: BLE001
        logger.error("RQ job %s ended and its case could not be closed (%s)", job.id, type(exc).__name__)


def build_worker(queue: str, connection: Any) -> Worker:
    from rq import Worker

    return Worker([queue], connection=connection, work_horse_killed_handler=close_killed_job)


def main() -> int:
    from app.container import AppContainer

    case_id, job_id = sys.argv[1:]
    try:
        AppContainer().analysis.close_ended_run(case_id, job_id, _ENDED)
    except Exception as exc:  # noqa: BLE001
        # Only the type: a database message can hold report text.
        print(f"case {case_id} of job {job_id} could not be closed ({type(exc).__name__})", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
