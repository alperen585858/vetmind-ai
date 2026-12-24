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

    from app.workers.process_id import pid_exists

    gone = _exited_pid()
    if sys.platform == "win32":
        monkeypatch.setattr(os, "kill", lambda *_: pytest.fail("a signal was sent"))
    assert pid_exists(os.getppid())
    assert not pid_exists(gone)


def _one_slot_was_theirs(container: AppContainer, runner: str) -> None:
    """Of the two slots the helper took, one belongs to ``runner``; the other to a live process."""
    gate = container.cases._analyze_gate
    gate.release()
    gate.path.write_text(gate.path.read_text(encoding="utf-8") + f"{runner}\n", encoding="utf-8")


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
    from app.services.instance_registry import InstanceRegistry
    from app.workers.process_id import _HOST
    from app.workers.scheduler import BackgroundScheduler

    settings = _settings(tmp_path)
    old = AppContainer(settings=settings)
    case_id, job_id = _leave_analysis_running(old, JobStatus.RUNNING)
    killed = f"{_HOST}:{_exited_pid()}:deadbeef"
    InstanceRegistry(old.app_settings, instance_id=killed).beat()  # its last beat is fresh
    _stamp_runner(old, job_id, killed)
    _one_slot_was_theirs(old, killed)

    restarted = AppContainer(settings=settings)
    assert restarted.analysis.recover_interrupted_jobs() == 0  # looks like a live replica
    assert restarted.repo.get_job(job_id).status == JobStatus.RUNNING

    BackgroundScheduler(restarted, tick_s=1).run_once()

    job = restarted.repo.get_job(job_id)
    assert job.status == JobStatus.FAILED and "restarted" in (job.error_message or "")
    assert restarted.repo.get_case(case_id).status == CaseLifecycleStatus.FAILED
    # The killed process's slot is free, so a new analysis is not refused with 429; the other
    # slot belongs to a live process and stays taken.
    gate = restarted.cases._analyze_gate
    assert gate.try_acquire()
    assert not gate.try_acquire()


def test_a_dead_process_job_that_only_waited_gives_no_slot_back(tmp_path: Path) -> None:
    from app.workers.process_id import _HOST

    container = AppContainer(settings=_settings(tmp_path))
    _, job_id = _leave_analysis_running(container, JobStatus.QUEUED)
    _stamp_runner(container, job_id, f"{_HOST}:{_exited_pid()}:gone")
    assert container.analysis.recover_stale_jobs() == 1
    assert not container.cases._analyze_gate.try_acquire()  # both slots belong to others


def test_the_periodic_check_leaves_running_and_unknown_jobs_alone(tmp_path: Path) -> None:
    """Live here (a stalled beat is not death), another host, this process, no runner id."""
    import os

    from app.workers.process_id import _HOST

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
    from app.workers.process_id import _HOST

    settings = _settings(tmp_path)
    first = AppContainer(settings=settings)
    _, job_id = _leave_analysis_running(first, JobStatus.RUNNING)
    gone = f"{_HOST}:{_exited_pid()}:gone"
    _stamp_runner(first, job_id, gone)
    _one_slot_was_theirs(first, gone)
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


def test_the_oldest_waiting_job_starts_first_whatever_its_id(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    settings = dataclasses.replace(_settings(tmp_path), max_concurrent_analyze=1, async_analyze_delay_ms=0)
    old = AppContainer(settings=settings)
    ids = [_another(old, 9 - i) for i in range(4)]  # the newest sorts first by id
    for i, job_id in enumerate(ids):
        job = old.repo.get_job(job_id)
        job.status, job.started_at = JobStatus.QUEUED, None
        job.queued_at = datetime(2026, 12, 24, 10, i, tzinfo=timezone.utc)
        old.repo.save_job(job)
    restarted = AppContainer(settings=settings)
    ran: list[str] = []
    real_run, real_change = restarted.orchestrator.run, restarted.repo.change_job

    def run(case, job, **kwargs):
        ran.append(job.job_id)
        return real_run(case, job, **kwargs)

    def slow_change(*args, **kwargs):
        time.sleep(0.05)  # time enough for a thread that is already in line to start
        return real_change(*args, **kwargs)

    monkeypatch.setattr(restarted.orchestrator, "run", run)
    monkeypatch.setattr(restarted.repo, "change_job", slow_change)
    restarted.analysis.recover_interrupted_jobs()
    _until_done(restarted, ids)
    assert ran == ids


def _process(settings: Settings, name: str, monkeypatch: pytest.MonkeyPatch) -> tuple[AppContainer, list]:
    """Another process on the same database: its own id, and the work it would run on a thread."""
    container = AppContainer(settings=settings)
    monkeypatch.setattr(container.instances, "instance_id", name)
    works: list = []
    monkeypatch.setattr(container.cases._jobs, "enqueue_analyze", lambda _c, _j, work: works.append(work))
    return container, works


def test_two_processes_take_a_waiting_job_over_once(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from app.workers.process_id import _HOST

    settings = _settings(tmp_path)
    first, works = _process(settings, "one:1:a", monkeypatch)
    second, more = _process(settings, "two:1:b", monkeypatch)
    (job_id,) = _waiting_jobs(first, 1)
    _stamp_runner(first, job_id, f"{_HOST}:{_exited_pid()}:gone")
    for container in (first, second):
        # Both read the job before either wrote its name on it.
        stale = container.repo.get_job(job_id)
        monkeypatch.setattr(container.repo, "list_open_jobs", lambda job=stale: [job])
    assert first.analysis.recover_stale_jobs() == second.analysis.recover_stale_jobs() == 0
    assert (len(works), len(more)) == (1, 0)
    assert first.repo.get_job(job_id).runner_id == "one:1:a"


def _runner_after_restart(kind: str) -> str:
    import os

    from app.workers.process_id import _HOST

    # A restarted container gives the new process the old pid; a replaced one has a new host name.
    return f"{_HOST}:{os.getpid()}:before" if kind == "same pid" else "replaced-container:1:before"


@pytest.mark.parametrize("kind", ["same pid", "new host"])
def test_a_quick_container_restart_keeps_the_waiting_job(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    from datetime import timedelta

    from app.services.instance_registry import STALE_AFTER_S, InstanceRegistry

    container, works = _process(_settings(tmp_path), "me:1:now", monkeypatch)
    (job_id,) = _waiting_jobs(container, 1)
    before = _runner_after_restart(kind)
    _stamp_runner(container, job_id, before)
    InstanceRegistry(container.app_settings, instance_id=before).beat()  # its last beat is fresh
    container.analysis.recover_interrupted_jobs()
    if kind == "new host":
        assert works == []  # as far as anyone can tell, a live replica has it
        later = datetime.now(timezone.utc) + timedelta(seconds=STALE_AFTER_S + 1)
        monkeypatch.setattr(container.instances, "_clock", lambda: later)
        container.analysis.recover_stale_jobs()
    (work,) = works
    work()
    assert container.repo.get_job(job_id).status == JobStatus.COMPLETED


def test_a_process_that_lost_its_waiting_job_does_not_run_it(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Its beat stalled, another process took the job over, and then it woke up."""
    settings = _settings(tmp_path)
    slow, slow_works = _process(settings, "slow:1:a", monkeypatch)
    other, other_works = _process(settings, "other:1:b", monkeypatch)
    client = TestClient(create_app(slow))
    case_id = client.post("/api/v1/cases", json=make_payload().model_dump(mode="json")).json()["case_id"]
    job = slow.analysis.enqueue_analyze(case_id)
    # At the last moment: it already holds the slot and has seen the job as its own.
    begin = slow.analysis._begin_queued_run

    def taken_meanwhile(*args):  # noqa: ANN002, ANN202
        other.analysis.recover_stale_jobs()
        return begin(*args)

    monkeypatch.setattr(slow.analysis, "_begin_queued_run", taken_meanwhile)
    slow_works.pop()()
    assert other.repo.get_job(job.job_id).status == JobStatus.QUEUED
    other_works.pop()()
    assert other.repo.get_job(job.job_id).status == JobStatus.COMPLETED
    assert len(other.repo.get_case(case_id).report_versions) == 1
    assert slow.cases._analyze_gate.held() == 0


@pytest.mark.parametrize("broken", ["change_job", "enqueue", "audit"])
def test_one_failure_while_taking_over_does_not_lose_or_block_the_others(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, broken: str
) -> None:
    container, works = _process(_settings(tmp_path), "me:1:now", monkeypatch)
    ids = _waiting_jobs(container, 3)
    where = {"change_job": container.repo, "enqueue": container.cases._jobs, "audit": container.analysis}[broken]
    name = {"change_job": "change_job", "enqueue": "enqueue_analyze", "audit": "_emit_audit"}[broken]
    real, calls = getattr(where, name), []

    def second_fails(*args, **kwargs):  # noqa: ANN002, ANN003, ANN202
        calls.append(1)
        if len(calls) == 2:
            raise RuntimeError("database away")
        return real(*args, **kwargs)

    monkeypatch.setattr(where, name, second_fails)
    container.analysis.recover_stale_jobs()
    assert len(works) == (3 if broken == "audit" else 2)
    container.analysis.recover_stale_jobs()
    assert len(works) == 3
    assert [job for _, job in container.cases._start_queue._waiting] == ids  # by the time they were asked for
    for i in range(3):
        next(w for w in works if w.args[1] == ids[i])()
    assert all(container.repo.get_job(j).status == JobStatus.COMPLETED for j in ids)


def test_the_slot_of_a_process_that_is_gone_frees_itself(tmp_path: Path) -> None:
    from app.workers.analyze_gate import AnalyzeGate
    from app.workers.process_id import _HOST

    path = tmp_path / "gate"
    for gone in (f"{_HOST}:{_exited_pid()}:x", _runner_after_restart("same pid")):
        assert AnalyzeGate(max_concurrent=1, path=path, holder=lambda gone=gone: gone).try_acquire()
        gate = AnalyzeGate(max_concurrent=1, path=path)
        assert gate.try_acquire() and not gate.try_acquire()
        gate.release()
        gate.release()  # more than it holds: nothing
        assert gate.held() == 0

    elsewhere = AnalyzeGate(max_concurrent=1, path=path, holder=lambda: "replaced:1:x")
    assert elsewhere.try_acquire()
    gate.forget_other_hosts(lambda _id: True)
    assert not gate.try_acquire()
    gate.forget_other_hosts(lambda _id: False)
    assert gate.try_acquire()


def test_the_old_number_in_the_slot_file_blocks_nothing(tmp_path: Path) -> None:
    from app.workers.analyze_gate import AnalyzeGate

    (tmp_path / "gate").write_text("2\n", encoding="utf-8")
    assert AnalyzeGate(max_concurrent=1, path=tmp_path / "gate").try_acquire()
