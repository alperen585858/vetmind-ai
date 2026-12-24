"""Startup recovery leaves the analyses of other live API processes alone."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from app.services.app_settings_store import InMemoryAppSettingsStore
from app.services.instance_registry import STALE_AFTER_S, InstanceRegistry
from tests.test_no_full_case_scans import world  # noqa: F401  (fixture)


class _Clock:
    def __init__(self) -> None:
        self.now = datetime(2026, 12, 19, 12, tzinfo=timezone.utc)

    def __call__(self) -> datetime:
        return self.now


def test_a_replica_is_alive_until_it_stops_beating() -> None:
    store, clock = InMemoryAppSettingsStore(), _Clock()
    a = InstanceRegistry(store, instance_id="a", clock=clock)
    b = InstanceRegistry(store, instance_id="b", clock=clock)
    b.beat()
    a.beat()
    assert a.alive("b") and a.others_alive() and not a.alive(None) and not a.alive("ghost")
    clock.now += timedelta(seconds=STALE_AFTER_S + 1)
    a.beat()
    assert not a.alive("b") and not a.others_alive()


def test_recovery_skips_a_live_replica_job_and_closes_a_dead_one(world) -> None:  # noqa: F811
    from app.schemas.enums import CaseLifecycleStatus
    from app.schemas.jobs import JobStatus

    _, container, full, _ = world
    cases = [c for c in (container.repo.get_case(f.case_id) for f in full) if c and c.latest_job_id][:2]
    clock = _Clock()
    me = InstanceRegistry(container.app_settings, instance_id="me", clock=clock)
    InstanceRegistry(container.app_settings, instance_id="other", clock=clock).beat()
    jobs = []
    for case, runner in zip(cases, ("other", "gone")):
        job = container.repo.get_job(case.latest_job_id)
        job.status, job.runner_id = JobStatus.RUNNING, runner
        container.repo.save_job(job)
        case.status = CaseLifecycleStatus.ANALYZING
        container.repo.save_case(case)
        jobs.append(job.job_id)
    container.analysis.instances = me
    try:
        assert container.analysis.recover_interrupted_jobs() == 1
    finally:
        container.analysis.instances = None
    assert container.repo.get_job(jobs[0]).status == JobStatus.RUNNING  # another live replica runs it
    assert container.repo.get_job(jobs[1]).status == JobStatus.FAILED


def test_an_mfa_ticket_is_single_use_across_processes(tmp_path) -> None:
    import pytest

    from app.auth.mfa_challenge import MfaChallengeError, MfaChallenges
    from app.storage.leases import LeaseStore
    from app.storage.sql import Database

    db = Database.sqlite(tmp_path / "leases.sqlite3")
    a = MfaChallenges("s", leases=LeaseStore(db.connect()))
    b = MfaChallenges("s", leases=LeaseStore(db.connect()))
    ticket = a.issue("vet@demo.local", 0)
    assert b.peek(ticket)["sub"] == "vet@demo.local"
    a.consume(ticket)
    with pytest.raises(MfaChallengeError):
        b.peek(ticket)
    with pytest.raises(MfaChallengeError):
        b.consume(ticket)


def test_online_on_another_process_counts_until_it_stops_beating() -> None:
    store, clock = InMemoryAppSettingsStore(), _Clock()
    a = InstanceRegistry(store, instance_id="a", clock=clock)
    b = InstanceRegistry(store, instance_id="b", clock=clock)
    b.online_here = lambda: {"vet@demo.local"}
    b.beat()
    assert a.online_elsewhere() == {"vet@demo.local"} and b.online_elsewhere() == set()
    clock.now += timedelta(seconds=STALE_AFTER_S + 1)
    assert a.online_elsewhere() == set()


def test_a_process_that_stops_says_so() -> None:
    store = InMemoryAppSettingsStore()
    a, b = InstanceRegistry(store, instance_id="a"), InstanceRegistry(store, instance_id="b")
    b.start()
    assert a.alive("b")
    b.stop()
    assert not a.alive("b")
