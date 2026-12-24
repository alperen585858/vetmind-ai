"""#118: analyses a restarted process left unfinished are closed at startup."""

from __future__ import annotations

import dataclasses
import time
from datetime import datetime, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.container import AppContainer
from app.main import create_app
from app.schemas.enums import CaseLifecycleStatus, JobStatus
from app.schemas.jobs import AnalysisJob
from app.settings import Settings
from tests.conftest import make_payload


def _settings(tmp_path: Path) -> Settings:
    return Settings(
        storage_backend="sqlite",
        sqlite_path=tmp_path / "vetmind.sqlite3",
        quarantine_root=tmp_path / "quarantine",
        analyze_gate_path=tmp_path / "analyze_gate.count",
        max_concurrent_analyze=2,
    )


def _leave_analysis_running(container: AppContainer, status: JobStatus) -> tuple[str, str]:
    """What a killed process leaves behind: job in flight, case ANALYZING, slots held."""
    client = TestClient(create_app(container))
    case_id = client.post("/api/v1/cases", json=make_payload().model_dump(mode="json")).json()["case_id"]
    repo = container.repo
    job = AnalysisJob(
        job_id="job-interrupted",
        case_id=case_id,
        status=status,
        started_at=datetime.now(timezone.utc),
    )
    repo.save_job(job)
    case = repo.get_case(case_id)
    case.latest_job_id = job.job_id
    case.status = CaseLifecycleStatus.ANALYZING
    repo.save_case(case)
    gate = container.cases._analyze_gate
    assert gate.try_acquire() and gate.try_acquire()
    assert not gate.try_acquire()  # both slots leaked
    return case_id, job.job_id


@pytest.mark.parametrize("status", [JobStatus.QUEUED, JobStatus.RUNNING, JobStatus.CANCEL_REQUESTED])
def test_restart_closes_interrupted_job_and_allows_reanalyze(tmp_path: Path, status: JobStatus) -> None:
    settings = _settings(tmp_path)
    case_id, job_id = _leave_analysis_running(AppContainer(settings=settings), status)

    # Before the fix the new process answered 409 analysis_in_progress forever.
    restarted = AppContainer(settings=settings)
    assert restarted.analysis.recover_interrupted_jobs() == 1

    job = restarted.repo.get_job(job_id)
    assert job.status == JobStatus.FAILED
    assert "restarted" in (job.error_message or "")
    assert job.completed_at is not None
    assert restarted.repo.get_case(case_id).status == CaseLifecycleStatus.FAILED

    client = TestClient(create_app(restarted))
    again = client.post(f"/api/v1/cases/{case_id}/analyze")
    assert again.status_code == 200, again.text  # gate slots released too (no 429)
    assert again.json()["job"]["status"] == JobStatus.COMPLETED.value


def test_restart_keeps_prior_draft_reviewable(tmp_path: Path) -> None:
    settings = _settings(tmp_path)
    container = AppContainer(settings=settings)
    client = TestClient(create_app(container))
    case_id = client.post("/api/v1/cases", json=make_payload().model_dump(mode="json")).json()["case_id"]
    assert client.post(f"/api/v1/cases/{case_id}/analyze").status_code == 200

    # Re-analyze interrupted by a restart must not throw away the existing draft.
    case = container.repo.get_case(case_id)
    job = AnalysisJob(job_id="job-rerun", case_id=case_id, status=JobStatus.RUNNING)
    container.repo.save_job(job)
    case.latest_job_id = job.job_id
    case.status = CaseLifecycleStatus.ANALYZING
    container.repo.save_case(case)

    restarted = AppContainer(settings=settings)
    assert restarted.analysis.recover_interrupted_jobs() == 1
    recovered = restarted.repo.get_case(case_id)
    assert recovered.status == CaseLifecycleStatus.AWAITING_REVIEW
    assert recovered.draft_report is not None


def test_finished_jobs_are_left_alone(tmp_path: Path) -> None:
    settings = _settings(tmp_path)
    container = AppContainer(settings=settings)
    client = TestClient(create_app(container))
    case_id = client.post("/api/v1/cases", json=make_payload().model_dump(mode="json")).json()["case_id"]
    done = client.post(f"/api/v1/cases/{case_id}/analyze").json()

    restarted = AppContainer(settings=settings)
    assert restarted.analysis.recover_interrupted_jobs() == 0
    assert restarted.repo.get_job(done["job"]["job_id"]).status == JobStatus.COMPLETED
    assert restarted.repo.get_case(case_id).status == container.repo.get_case(case_id).status


def test_rq_backend_is_not_touched(tmp_path: Path) -> None:
    """RQ jobs survive in Redis and its workers share the gate: nothing to recover here."""
    container = AppContainer(settings=_settings(tmp_path))
    container.cases._jobs = object()  # anything but the thread backend
    case_id, job_id = _leave_analysis_running(container, JobStatus.RUNNING)
    assert container.analysis.recover_interrupted_jobs() == 0
    assert container.repo.get_job(job_id).status == JobStatus.RUNNING



def _exited_pid() -> int:
    """The pid of a process that has finished (what --reload leaves behind)."""
    import subprocess
    import sys

    child = subprocess.Popen([sys.executable, "-c", "pass"])
    child.wait()
    return child.pid


def test_asking_whether_a_process_lives_sends_no_signal_on_windows(monkeypatch: pytest.MonkeyPatch) -> None:
    """There signal 0 is Ctrl+C: the question used to interrupt the process it asked about."""
    import os
    import sys

    from app.services.instance_registry import InstanceRegistry

    gone = _exited_pid()
    if sys.platform == "win32":
        monkeypatch.setattr(os, "kill", lambda *_: pytest.fail("a signal was sent"))
    assert InstanceRegistry._pid_exists(os.getppid())  # noqa: SLF001
    assert not InstanceRegistry._pid_exists(gone)  # noqa: SLF001


def _stamp_runner(container: AppContainer, job_id: str, runner: str) -> None:
    job = container.repo.get_job(job_id)
    job.runner_id = runner
    container.repo.save_job(job)


def _another(container: AppContainer, n: int) -> str:
    client = TestClient(create_app(container))
    case_id = client.post("/api/v1/cases", json=make_payload().model_dump(mode="json")).json()["case_id"]
    job = AnalysisJob(job_id=f"job-open-{n}", case_id=case_id, status=JobStatus.RUNNING,
                      started_at=datetime.now(timezone.utc))
    container.repo.save_job(job)
    case = container.repo.get_case(case_id)
    case.latest_job_id, case.status = job.job_id, CaseLifecycleStatus.ANALYZING
    container.repo.save_case(case)
    return job.job_id


def test_a_quick_reload_closes_the_killed_process_job_on_the_next_tick(tmp_path: Path) -> None:
    """--reload restarts within seconds: at startup the killed process still looks alive by its
    beat, so its analysis was skipped and then stayed "running" for good (2026-12-20, 41%)."""
    from app.services.instance_registry import _HOST, InstanceRegistry
    from app.workers.scheduler import BackgroundScheduler

    settings = _settings(tmp_path)
    old = AppContainer(settings=settings)
    case_id, job_id = _leave_analysis_running(old, JobStatus.RUNNING)
    killed = f"{_HOST}:{_exited_pid()}:deadbeef"
    InstanceRegistry(old.app_settings, instance_id=killed).beat()  # its last beat is fresh
    _stamp_runner(old, job_id, killed)

    restarted = AppContainer(settings=settings)
    assert restarted.analysis.recover_interrupted_jobs() == 0  # looks like a live replica
    assert restarted.repo.get_job(job_id).status == JobStatus.RUNNING

    BackgroundScheduler(restarted, tick_s=1).run_once()

    job = restarted.repo.get_job(job_id)
    assert job.status == JobStatus.FAILED and "restarted" in (job.error_message or "")
    assert restarted.repo.get_case(case_id).status == CaseLifecycleStatus.FAILED
    # The closed job's slot comes back (one per job), so a new analysis is not refused with 429;
    # the helper's second leaked slot belongs to no job and stays taken.
    gate = restarted.cases._analyze_gate
    assert gate.try_acquire()
    assert not gate.try_acquire()


def test_a_dead_process_job_that_only_waited_gives_no_slot_back(tmp_path: Path) -> None:
    from app.services.instance_registry import _HOST

    container = AppContainer(settings=_settings(tmp_path))
    _, job_id = _leave_analysis_running(container, JobStatus.QUEUED)
    _stamp_runner(container, job_id, f"{_HOST}:{_exited_pid()}:gone")
    assert container.analysis.recover_stale_jobs() == 1
    assert not container.cases._analyze_gate.try_acquire()  # both slots belong to others


def test_the_periodic_check_leaves_running_and_unknown_jobs_alone(tmp_path: Path) -> None:
    """Live here (a stalled beat is not death), another host, this process, no runner id."""
    import os

    from app.services.instance_registry import _HOST

    container = AppContainer(settings=_settings(tmp_path))
    jobs = [_leave_analysis_running(container, JobStatus.RUNNING)[1]] + [_another(container, n) for n in (1, 2, 3)]
    runners = (
        f"{_HOST}:{os.getppid()}:alive",  # a live process on this host whose beat is stale
        f"elsewhere.example:{_exited_pid()}:x",  # another host: its pids mean nothing here
        container.instances.instance_id,
    )
    for job_id, runner in zip(jobs, runners):  # the fourth has no runner id
        _stamp_runner(container, job_id, runner)
    assert container.analysis.recover_stale_jobs() == 0
    assert all(container.repo.get_job(j).status == JobStatus.RUNNING for j in jobs)


def test_two_processes_close_a_dead_job_once_and_give_its_slot_back_once(tmp_path: Path) -> None:
    from app.services.instance_registry import _HOST

    settings = _settings(tmp_path)
    first = AppContainer(settings=settings)
    _, job_id = _leave_analysis_running(first, JobStatus.RUNNING)
    _stamp_runner(first, job_id, f"{_HOST}:{_exited_pid()}:gone")
    second = AppContainer(settings=settings)
    assert first.leases is not None and second.leases is not None  # shared through the database

    assert first.analysis.recover_stale_jobs() + second.analysis.recover_stale_jobs() == 1
    gate = first.cases._analyze_gate
    assert gate.try_acquire()  # one slot given back
    assert not gate.try_acquire()  # not two


def test_the_periodic_check_skips_rq_and_a_failure_does_not_stop_the_sla_sweep(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.workers.scheduler import BackgroundScheduler

    container = AppContainer(settings=_settings(tmp_path))
    container.cases._jobs = object()  # anything but the thread backend
    assert container.analysis.recover_stale_jobs() == 0

    def broken() -> int:
        raise RuntimeError("database away")

    monkeypatch.setattr(container.analysis, "recover_stale_jobs", broken)
    scheduler = BackgroundScheduler(container, tick_s=1)
    scheduler.run_once()
    assert scheduler.runs == 1 and scheduler.failures == 0


def _waiting_jobs(container: AppContainer, n: int) -> list[str]:
    """``n`` analyses of a stopped process that never got their turn; the ids run against the order."""
    ids = [_another(container, 10 - i) for i in range(n)]
    for i, job_id in enumerate(ids):
        job = container.repo.get_job(job_id)
        job.status, job.started_at = JobStatus.QUEUED, None
        job.queued_at = datetime(2026, 12, 24, 10, i, tzinfo=timezone.utc)
        container.repo.save_job(job)
    return ids


def _until_done(container: AppContainer, ids: list[str]) -> list[AnalysisJob]:
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        jobs = [container.repo.get_job(j) for j in ids]
        if all(j.completed_at is not None for j in jobs):
            return jobs
        time.sleep(0.05)
    raise AssertionError([j.status for j in jobs])


def test_a_restart_keeps_the_waiting_line_in_order_and_runs_each_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = dataclasses.replace(_settings(tmp_path), max_concurrent_analyze=1)
    old = AppContainer(settings=settings)
    running = _another(old, 1)
    ids = _waiting_jobs(old, 3)
    cancelled = old.repo.get_job(ids[1])
    cancelled.cancel_requested = True
    old.repo.save_job(cancelled)

    restarted = AppContainer(settings=settings)
    ran: list[str] = []
    real_run = restarted.orchestrator.run

    def run(case, job, **kwargs):
        ran.append(job.job_id)
        return real_run(case, job, **kwargs)

    monkeypatch.setattr(restarted.orchestrator, "run", run)
    assert restarted.analysis.recover_interrupted_jobs() == 2  # the running one and the cancelled one
    first, last = _until_done(restarted, [ids[0], ids[2]])
    assert ran == [ids[0], ids[2]]
    assert first.status == last.status == JobStatus.COMPLETED
    assert restarted.repo.get_job(running).status == JobStatus.FAILED
    assert restarted.repo.get_job(ids[1]).status == JobStatus.FAILED


def test_two_processes_take_a_waiting_job_over_once(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from app.services.instance_registry import _HOST

    settings = _settings(tmp_path)
    first, second = AppContainer(settings=settings), AppContainer(settings=settings)
    (job_id,) = _waiting_jobs(first, 1)
    _stamp_runner(first, job_id, f"{_HOST}:{_exited_pid()}:gone")
    taken: list[str] = []
    for container in (first, second):
        # Both read the job before either wrote its name on it.
        stale = container.repo.get_job(job_id)
        monkeypatch.setattr(container.repo, "list_open_jobs", lambda job=stale: [job])
        monkeypatch.setattr(container.analysis, "_wait_again", lambda jobs: taken.extend(j.job_id for j in jobs))
    assert first.analysis.recover_stale_jobs() == second.analysis.recover_stale_jobs() == 0
    assert taken == [job_id]
    assert first.repo.get_job(job_id).runner_id == first.analysis.instances.instance_id
