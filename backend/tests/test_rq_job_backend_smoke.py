"""RQ job backend wiring smoke (skipped when Redis unavailable)."""

from __future__ import annotations

import os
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
from app.schemas.enums import JobStatus
from app.settings import Settings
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


def test_the_time_limit_starts_when_the_analysis_starts(tmp_path: Path) -> None:
    container, case_id, job_id, _ = _waiting_case(tmp_path)
    gate = container.cases._analyze_gate
    assert gate.try_acquire()  # another analysis runs
    status_at_start: list[JobStatus] = []

    @contextmanager
    def limit() -> Iterator[None]:
        status_at_start.append(container.repo.get_job(job_id).status)
        yield

    waiting = threading.Thread(
        target=container.analysis.run_queued_analyze, args=(case_id, job_id), kwargs={"time_limit": limit}
    )
    waiting.start()
    time.sleep(0.7)
    assert status_at_start == []
    gate.release()
    waiting.join(timeout=20)
    assert status_at_start == [JobStatus.RUNNING]
    assert container.repo.get_job(job_id).status == JobStatus.COMPLETED


@pytest.mark.skipif(not _redis_available() or not hasattr(os, "fork"), reason="Needs Redis and a forking RQ worker")
@pytest.mark.parametrize("too_slow", [False, True])
def test_a_real_worker_counts_the_analysis_not_the_wait(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, too_slow: bool
) -> None:
    from redis import Redis
    from rq import Queue, Worker

    import app.container
    from app.workers import rq_tasks

    container, case_id, job_id, _ = _waiting_case(tmp_path)
    connection = Redis.from_url(os.getenv("VETMIND_REDIS_URL", "redis://127.0.0.1:6379/0"))
    queue = Queue(f"vetmind-test-{job_id}", connection=connection)
    backend = RqJobBackend.__new__(RqJobBackend)
    backend._queue = queue
    backend.enqueue_analyze(case_id, job_id, lambda: None)

    # The worker's child process inherits these.
    monkeypatch.setattr(rq_tasks, "rq_job_timeout_s", lambda: 2)
    monkeypatch.setattr(app.container, "AppContainer", lambda: container)
    if too_slow:
        monkeypatch.setattr(container.orchestrator, "run", lambda *_a, **_k: time.sleep(20))
    gate = container.cases._analyze_gate
    if not too_slow:
        assert gate.try_acquire()
        threading.Timer(4, gate.release).start()  # the wait alone is twice the limit
    started = time.monotonic()
    try:
        Worker([queue], connection=connection).work(burst=True, with_scheduler=False)
    finally:
        queue.delete(delete_jobs=True)
    took = time.monotonic() - started
    job = container.repo.get_job(job_id)
    if too_slow:
        assert job.status == JobStatus.FAILED and took < 15
    else:
        assert job.status == JobStatus.COMPLETED and took >= 4
    assert gate.held() == 0
