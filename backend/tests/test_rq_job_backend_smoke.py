"""RQ job backend wiring smoke (skipped when Redis unavailable)."""

from __future__ import annotations

import importlib
import os
import signal
import subprocess
import sys
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from typing import Iterator

import pytest
from fastapi.testclient import TestClient

from app.container import AppContainer
from app.main import create_app
from app.schemas.enums import CaseLifecycleStatus, JobStatus
from app.settings import Settings
from app.workers import rq_tasks
from app.workers.job_backend import RqJobBackend, build_job_backend
from tests.conftest import make_payload


def _redis_available() -> bool:
    url = os.getenv("VETMIND_REDIS_URL", "redis://127.0.0.1:6379/0")
    try:
        from redis import Redis

        client = Redis.from_url(url, socket_connect_timeout=0.5)
        client.ping()
        return True
    except Exception:
        return False


@pytest.mark.skipif(not _redis_available(), reason="Redis not reachable for RQ smoke")
def test_rq_job_backend_enqueue_smoke() -> None:
    url = os.getenv("VETMIND_REDIS_URL", "redis://127.0.0.1:6379/0")
    backend = build_job_backend(backend="rq", delay_ms=0, redis_url=url)
    assert backend.name == "rq"
    assert isinstance(backend, RqJobBackend)


def test_the_job_has_no_limit_in_rq_itself() -> None:
    """RQ counts from the moment a worker takes the job, so also while it waits for a slot."""
    seen: dict[str, object] = {}
    backend = RqJobBackend.__new__(RqJobBackend)
    backend._queue = SimpleNamespace(enqueue=lambda *args, **kwargs: seen.update(kwargs, args=args[1:]))
    backend.enqueue_analyze("case-1", "job-1", lambda: None)
    assert seen == {"args": ("case-1", "job-1"), "job_timeout": -1}


def _waiting_case(tmp_path: Path) -> tuple[AppContainer, str, str, list]:
    container = AppContainer(settings=Settings(
        storage_backend="sqlite", sqlite_path=tmp_path / "db.sqlite3", quarantine_root=tmp_path / "q",
        analyze_gate_path=tmp_path / "gate", max_concurrent_analyze=1, background_jobs=False,
    ))
    case_id = TestClient(create_app(container)).post(
        "/api/v1/cases", json=make_payload().model_dump(mode="json")
    ).json()["case_id"]
    queued: list = []
    container.cases._jobs = SimpleNamespace(name="rq", enqueue_analyze=lambda c, j, _work: queued.append((c, j)))
    return container, case_id, container.analysis.enqueue_analyze(case_id).job_id, queued


def test_the_time_limit_covers_the_analysis_and_not_the_wait(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    container, case_id, job_id, _ = _waiting_case(tmp_path)
    gate = container.cases._analyze_gate
    assert gate.try_acquire()  # another analysis runs
    steps: list[object] = []
    run = container.orchestrator.run
    monkeypatch.setattr(container.orchestrator, "run", lambda *a, **k: (steps.append("runs"), run(*a, **k))[1])

    @contextmanager
    def limit() -> Iterator[None]:
        steps.append(container.repo.get_job(job_id).status)
        yield
        steps.append("limit ends")

    waiting = threading.Thread(
        target=container.analysis.run_queued_analyze, args=(case_id, job_id), kwargs={"time_limit": limit}
    )
    waiting.start()
    time.sleep(0.7)
    assert steps == []
    gate.release()
    waiting.join(timeout=20)
    assert steps == [JobStatus.RUNNING, "runs", "limit ends"]
    assert container.repo.get_job(job_id).status == JobStatus.COMPLETED


def test_the_time_limit_ends_the_process_even_if_the_code_catches_everything() -> None:
    code = (
        "import time\nfrom app.workers import rq_tasks\nrq_tasks.rq_job_timeout_s = lambda: 1\n"
        "with rq_tasks.analysis_time_limit():\n"
        "    for _ in range(200):\n"
        "        try:\n            time.sleep(0.1)\n"
        "        except BaseException:\n            pass\n"
    )
    ended = subprocess.run([sys.executable, "-c", code], capture_output=True, timeout=60)
    assert ended.returncode == 1


def test_the_worker_runs_an_analysis_with_the_time_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    """RQ itself has no limit any more, so without this one an analysis could run for ever."""
    import app.container

    seen: dict[str, object] = {}
    analysis = SimpleNamespace(run_queued_analyze=lambda *args, **kwargs: seen.update(kwargs, args=args))
    monkeypatch.setattr(app.container, "AppContainer", lambda: SimpleNamespace(analysis=analysis))
    rq_tasks.run_analyze_job("case-1", "job-1")
    assert seen == {"args": ("case-1", "job-1"), "time_limit": rq_tasks.analysis_time_limit}


@pytest.mark.parametrize("module", ["rq_worker", "rq_gpu_worker"])
def test_both_workers_close_the_case_of_an_ended_job(monkeypatch: pytest.MonkeyPatch, module: str) -> None:
    seen: dict[str, object] = {}

    def _worker(queues: list[str], **kwargs: object) -> SimpleNamespace:
        seen.update(kwargs, queues=queues)
        return SimpleNamespace(work=lambda **_kwargs: None)

    monkeypatch.setitem(sys.modules, "rq", SimpleNamespace(Worker=_worker))
    monkeypatch.setitem(
        sys.modules, "redis", SimpleNamespace(Redis=SimpleNamespace(from_url=lambda _url: "connection"))
    )
    monkeypatch.setenv("VETMIND_RQ_QUEUE", "q")
    monkeypatch.setenv("VETMIND_LOCAL_TORCH_DEVICE", "cpu")
    assert importlib.import_module(f"app.workers.{module}").main() == 0
    assert seen == {
        "queues": ["q"], "connection": "connection", "work_horse_killed_handler": rq_tasks.close_killed_job,
    }


def test_closing_a_case_writes_no_database_message(
    monkeypatch: pytest.MonkeyPatch, capfd: pytest.CaptureFixture[str]
) -> None:
    import app.container

    def _away() -> None:
        raise RuntimeError("report text")

    monkeypatch.setattr(app.container, "AppContainer", _away)
    monkeypatch.setattr(sys, "argv", ["rq_tasks", "case-1", "job-1"])
    assert rq_tasks.main() == 1
    err = capfd.readouterr().err
    assert "RuntimeError" in err and "report text" not in err


def test_an_analysis_within_its_limit_is_left_alone(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(rq_tasks, "rq_job_timeout_s", lambda: 1)
    with rq_tasks.analysis_time_limit():
        pass
    time.sleep(1.3)  # a timer still set would end the test run here


def _same_database(monkeypatch: pytest.MonkeyPatch, container: AppContainer) -> None:
    """For the process that closes the case: it reads its settings from the environment."""
    monkeypatch.setenv("VETMIND_STORAGE", "sqlite")
    monkeypatch.setenv("VETMIND_SQLITE_PATH", str(container.settings.sqlite_path))
    monkeypatch.setenv("VETMIND_QUARANTINE_ROOT", str(container.settings.quarantine_root))
    monkeypatch.setenv("VETMIND_ANALYZE_GATE_PATH", str(container.settings.analyze_gate_path))
    monkeypatch.setenv("VETMIND_JOB_BACKEND", "thread")


def test_the_worker_closes_the_case_of_a_job_whose_process_ended(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    container, case_id, job_id, _ = _waiting_case(tmp_path)
    container.repo.change_job(job_id, when=lambda _j: True, change=lambda j: setattr(j, "status", JobStatus.RUNNING))
    _same_database(monkeypatch, container)
    rq_tasks.close_killed_job(SimpleNamespace(id="rq-1", args=(case_id, job_id)), 1, 256, None)
    job = container.repo.get_job(job_id)
    assert job.status == JobStatus.FAILED and job.completed_at is not None
    assert container.repo.get_case(case_id).status == CaseLifecycleStatus.FAILED
    assert container.analysis.enqueue_analyze(case_id).job_id != job_id  # it can be analyzed again


def test_a_run_that_did_end_is_not_closed_again(tmp_path: Path) -> None:
    container, case_id, job_id, _ = _waiting_case(tmp_path)
    container.analysis.run_queued_analyze(case_id, job_id)
    before = container.repo.get_case(case_id).status
    container.analysis.close_ended_run(case_id, job_id, "late")
    assert container.repo.get_job(job_id).status == JobStatus.COMPLETED
    assert container.repo.get_case(case_id).status == before


def test_a_failure_to_close_the_case_does_not_reach_rq() -> None:
    rq_tasks.close_killed_job(SimpleNamespace(id="rq-1", args=()), 1, 256, None)


@pytest.mark.skipif(not _redis_available() or not hasattr(os, "fork"), reason="Needs Redis and a forking RQ worker")
@pytest.mark.parametrize("ending", ["in_time", "too_slow", "killed"])
def test_a_real_worker_counts_the_analysis_not_the_wait(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, ending: str
) -> None:
    from redis import Redis
    from rq import Queue

    import app.container

    container, case_id, job_id, _ = _waiting_case(tmp_path)
    connection = Redis.from_url(os.getenv("VETMIND_REDIS_URL", "redis://127.0.0.1:6379/0"))
    queue = Queue(f"vetmind-test-{job_id}", connection=connection)
    backend = RqJobBackend.__new__(RqJobBackend)
    backend._queue = queue
    backend.enqueue_analyze(case_id, job_id, lambda: None)
    _same_database(monkeypatch, container)

    # The worker's child process inherits these.
    monkeypatch.setattr(rq_tasks, "rq_job_timeout_s", lambda: 2)
    monkeypatch.setattr(app.container, "AppContainer", lambda: container)

    def _progress(*_args: object) -> None:  # the pipeline catches what is raised in here
        if ending == "killed":
            os.kill(os.getpid(), signal.SIGKILL)
        time.sleep(20)

    gate = container.cases._analyze_gate
    if ending == "in_time":
        assert gate.try_acquire()
        threading.Timer(4, gate.release).start()  # the wait alone is twice the limit
    else:
        monkeypatch.setattr(container.analysis, "_persist_job_progress", _progress)
    started = time.monotonic()
    try:
        rq_tasks.build_worker(queue.name, connection).work(burst=True, with_scheduler=False)
    finally:
        queue.delete(delete_jobs=True)
    took = time.monotonic() - started
    job = container.repo.get_job(job_id)
    if ending == "in_time":
        assert job.status == JobStatus.COMPLETED and took >= 4
    else:
        assert job.status == JobStatus.FAILED and took < 18
        assert container.repo.get_case(case_id).status == CaseLifecycleStatus.FAILED
    assert gate.try_acquire()  # the ended process holds no slot
    gate.release()


def test_a_job_that_never_reaches_redis_is_closed_not_left_queued(tmp_path: Path) -> None:
    """Redis down at enqueue: nothing would ever sweep the job (recovery is thread-only)."""
    from fastapi import HTTPException

    container = AppContainer(settings=Settings(
        storage_backend="sqlite", sqlite_path=tmp_path / "db.sqlite3", quarantine_root=tmp_path / "q",
        analyze_gate_path=tmp_path / "gate", background_jobs=False,
    ))
    case_id = TestClient(create_app(container)).post(
        "/api/v1/cases", json=make_payload().model_dump(mode="json")
    ).json()["case_id"]

    def down(*_args: object) -> None:
        raise ConnectionError("redis down")

    container.cases._jobs = SimpleNamespace(name="rq", enqueue_analyze=down)
    with pytest.raises(HTTPException) as refused:
        container.analysis.enqueue_analyze(case_id)
    assert refused.value.status_code == 503
    case = container.repo.get_case(case_id)
    assert case.status != CaseLifecycleStatus.ANALYZING
    assert container.repo.get_job(case.latest_job_id).status == JobStatus.FAILED

    # Redis back: a new analysis starts instead of returning the dead job.
    queued: list = []
    container.cases._jobs = SimpleNamespace(name="rq", enqueue_analyze=lambda c, j, _w: queued.append(j))
    job = container.analysis.enqueue_analyze(case_id)
    assert job.status == JobStatus.QUEUED and queued == [job.job_id]


def test_progress_from_a_worker_never_overwrites_a_cancel(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The worker read the job before the API stored the cancel: its progress write keeps the cancel."""
    container, case_id, job_id, _ = _waiting_case(tmp_path)
    running = container.repo.get_job(job_id).model_copy(update={"status": JobStatus.RUNNING})
    container.repo.save_job(running)
    worker_copy = running.model_copy(update={"progress_pct": 50})
    container.analysis.request_cancel_job(job_id)
    assert container.repo.get_job(job_id).cancel_requested

    stale = worker_copy.model_copy()
    monkeypatch.setattr(container.repo, "get_job", lambda _id: stale)  # what the worker last read
    container.analysis._persist_job_progress(worker_copy)
    monkeypatch.undo()

    stored = container.repo.get_job(job_id)
    assert stored.cancel_requested
    assert stored.progress_pct == 50
