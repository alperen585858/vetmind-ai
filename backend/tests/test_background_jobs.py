"""Initiative 1 phase C: periodic work off the request path, one worker per interval."""

from __future__ import annotations

import os
import threading
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.container import AppContainer
from app.main import create_app
from app.services.sqlite_repository import SqliteCaseRepository
from app.settings import Settings
from app.storage.leases import LeaseStore
from app.storage.sql import Database, run_migrations
from app.workers.scheduler import BackgroundScheduler

PG_URL = os.getenv("VETMIND_TEST_DATABASE_URL")


@pytest.fixture(params=["sqlite", pytest.param("postgres", marks=pytest.mark.postgres)])
def db(request, tmp_path: Path) -> Database:
    if request.param == "sqlite":
        return Database.sqlite(tmp_path / "leases.sqlite3")
    if not PG_URL:
        pytest.skip("Set VETMIND_TEST_DATABASE_URL to run the Postgres tests.")
    import psycopg

    with psycopg.connect(PG_URL, autocommit=True) as conn:
        conn.execute("DROP SCHEMA public CASCADE")
        conn.execute("CREATE SCHEMA public")
    run_migrations(Database(PG_URL).url)
    return Database(PG_URL)


class _Clock:
    def __init__(self) -> None:
        self.now = 1_000_000.0

    def __call__(self) -> float:
        return self.now


def test_a_lease_has_one_holder_until_it_expires(db: Database) -> None:
    clock = _Clock()
    a, b = LeaseStore(db.connect(), clock=clock), LeaseStore(db.connect(), clock=clock)
    try:
        _one_holder(a, b, clock)
    finally:
        a.close()
        b.close()


def _one_holder(a: LeaseStore, b: LeaseStore, clock: _Clock) -> None:
    assert a.try_claim("sla_sweep", 60) is True
    assert b.try_claim("sla_sweep", 60) is False
    assert a.try_claim("sla_sweep", 60) is False  # once per interval, even for the holder
    assert a.holder_of("sla_sweep") == a.holder
    clock.now += 61
    assert b.try_claim("sla_sweep", 60) is True
    assert a.holder_of("sla_sweep") == b.holder
    assert a.try_claim("other_job", 60) is True  # leases are per job


def test_simultaneous_claims_have_exactly_one_winner(db: Database) -> None:
    stores = [LeaseStore(db.connect()) for _ in range(8)]
    start = threading.Barrier(len(stores))
    wins: list[bool] = []

    def claim(store: LeaseStore) -> None:
        start.wait()
        wins.append(store.try_claim("sla_sweep", 60))

    threads = [threading.Thread(target=claim, args=(s,)) for s in stores]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    for s in stores:
        s.close()
    assert sorted(wins) == [False] * 7 + [True]


def test_memory_leases_work_without_a_database() -> None:
    clock = _Clock()
    store = LeaseStore(None, clock=clock)
    assert store.try_claim("x", 10) and not store.try_claim("x", 10)
    clock.now += 11
    assert store.try_claim("x", 10)


def _container(tmp_path: Path, **extra: object) -> AppContainer:
    settings = Settings(
        storage_backend="sqlite",
        sqlite_path=tmp_path / "s.sqlite3",
        quarantine_root=tmp_path / "q",
        async_analyze_delay_ms=0,
        rag_backend="embedding",
        malware_scan_required=False,
        audit_log_path=tmp_path / "audit.jsonl",
        analyze_gate_path=tmp_path / "gate.count",
        **extra,  # type: ignore[arg-type]
    )
    return AppContainer(repo=SqliteCaseRepository(tmp_path / "s.sqlite3"), settings=settings)


def test_two_workers_sharing_a_database_sweep_once_per_interval(tmp_path: Path) -> None:
    workers = [_container(tmp_path), _container(tmp_path)]
    runs: list[int] = []
    for i, w in enumerate(workers):
        w.cases.backfill_and_emit_sla_warnings = lambda i=i: runs.append(i) or 0  # type: ignore[method-assign]
    for w in workers:
        w.cases.sweep_sla_if_due()
    for w in workers:
        w.cases.sweep_sla_if_due()
    assert len(runs) == 1


def test_scheduler_runs_the_sweep_and_requests_stop_paying_for_it(tmp_path: Path) -> None:
    container = _container(tmp_path, sla_sweep_interval_s=0.0)
    runs: list[str] = []
    container.cases.backfill_and_emit_sla_warnings = lambda: runs.append("sweep") or 0  # type: ignore[method-assign]
    app = create_app(container)
    with TestClient(app) as client:
        scheduler = app.state.scheduler
        assert isinstance(scheduler, BackgroundScheduler) and scheduler.running
        assert container.cases.sla_sweep_in_background is True
        before = len(runs)
        assert client.get("/api/v1/cases/worklist").status_code == 200
        assert client.get("/api/v1/cases").status_code == 200
        # The request path no longer sweeps (the thread may have run meanwhile; only it adds).
        assert container.cases.sweep_sla_if_due() == 0
        assert scheduler.run_once() == 0 and len(runs) > before
    assert not scheduler.running
    assert container.cases.sla_sweep_in_background is False


def test_a_failing_sweep_is_logged_and_the_scheduler_keeps_going(tmp_path: Path) -> None:
    container = _container(tmp_path, sla_sweep_interval_s=0.0)
    calls = {"n": 0}

    def flaky() -> int:
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("database hiccup")
        return 2

    container.cases.backfill_and_emit_sla_warnings = flaky  # type: ignore[method-assign]
    scheduler = BackgroundScheduler(container, tick_s=0.01)
    assert scheduler.run_once() == 0 and scheduler.failures == 1
    assert scheduler.run_once() == 2 and scheduler.runs == 1


def test_background_jobs_can_be_turned_off(tmp_path: Path) -> None:
    container = _container(tmp_path, background_jobs=False)
    app = create_app(container)
    with TestClient(app):
        assert app.state.scheduler is None
        assert container.cases.sla_sweep_in_background is False
