"""An analysis whose result could not be stored does not stay "analyzing" until a restart."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.container import AppContainer
from app.main import create_app
from app.schemas.enums import CaseLifecycleStatus, JobStatus
from app.settings import Settings
from app.workers.scheduler import BackgroundScheduler
from tests.conftest import make_payload


class _Database:
    """Makes the chosen writes fail, as they do while the database is unreachable."""

    def __init__(self, container: AppContainer, monkeypatch: pytest.MonkeyPatch) -> None:
        self.down = False
        self.cases_only = False
        for name in ("save_case", "save_job"):
            monkeypatch.setattr(container.repo, name, self._guard(name, getattr(container.repo, name)))

    def _guard(self, name, original):  # noqa: ANN001, ANN202
        def call(*args, **kwargs):  # noqa: ANN002, ANN003, ANN202
            if self.down and not (self.cases_only and name == "save_job"):
                raise sqlite3.OperationalError("database is unreachable")
            return original(*args, **kwargs)

        return call


class _Run:
    def __init__(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
        self.container = AppContainer(
            settings=Settings(
                storage_backend="sqlite",
                sqlite_path=tmp_path / "vetmind.sqlite3",
                quarantine_root=tmp_path / "quarantine",
                analyze_gate_path=tmp_path / "analyze_gate.count",
                max_concurrent_analyze=1,
                background_jobs=False,
            )
        )
        self.client = TestClient(create_app(self.container))
        self.db = _Database(self.container, monkeypatch)
        self.scheduler = BackgroundScheduler(self.container)
        self.case_id = self.client.post("/api/v1/cases", json=make_payload().model_dump(mode="json")).json()["case_id"]
        # Queue without a thread: the test runs the worker itself.
        self.works: list = []
        monkeypatch.setattr(self.container.cases._jobs, "enqueue_analyze", lambda _c, _j, work: self.works.append(work))
        run = self.orchestrate = self.container.cases._orchestrator.run

        def run_then_lose_database(*args, **kwargs):  # noqa: ANN002, ANN003, ANN202
            result = run(*args, **kwargs)
            self.db.down = True
            return result

        monkeypatch.setattr(self.container.cases._orchestrator, "run", run_then_lose_database)

    def analyze(self) -> str:
        job = self.container.analysis.enqueue_analyze(self.case_id)
        with pytest.raises(sqlite3.OperationalError):  # the job thread logs it and ends
            self.works.pop()()
        return job.job_id

    def case(self):  # noqa: ANN201
        return self.container.repo.get_case(self.case_id)

    def job(self, job_id: str):  # noqa: ANN201
        return self.container.repo.get_job(job_id)


@pytest.fixture()
def run(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> _Run:
    return _Run(tmp_path, monkeypatch)


@pytest.mark.parametrize("cases_only", [False, True])
def test_the_result_is_stored_once_the_database_is_back(run: _Run, cases_only: bool) -> None:
    run.db.cases_only = cases_only
    job_id = run.analyze()
    run.scheduler.run_once()
    assert run.case().status == CaseLifecycleStatus.ANALYZING  # still down: nothing to do yet

    run.db.down = False
    run.scheduler.run_once()
    assert run.job(job_id).status == JobStatus.COMPLETED
    assert run.case().status == CaseLifecycleStatus.AWAITING_REVIEW
    assert run.case().draft_report is not None
    assert len(run.case().report_versions) == 1

    run.scheduler.run_once()  # stored once, not again on every tick
    assert len(run.case().report_versions) == 1


def test_a_result_that_cannot_be_stored_fails_the_analysis(run: _Run, monkeypatch: pytest.MonkeyPatch) -> None:
    job_id = run.analyze()
    run.db.down = False

    def broken(*_args, **_kwargs):  # noqa: ANN002, ANN003, ANN202
        raise ValueError("cannot merge")

    monkeypatch.setattr(run.container.analysis, "_persist_pipeline_result", broken)
    run.scheduler.run_once()
    assert run.case().status == CaseLifecycleStatus.ANALYZING  # a short lock must not cost the result
    for _ in range(3):
        run.scheduler.run_once()
    assert run.job(job_id).status == JobStatus.FAILED
    assert "Start the analysis again" in (run.job(job_id).error_message or "")
    assert run.case().status == CaseLifecycleStatus.FAILED
    # The slot came back too: a new analysis is accepted.
    assert run.container.analysis.enqueue_analyze(run.case_id).job_id != job_id


def test_a_short_second_failure_does_not_cost_the_result(run: _Run, monkeypatch: pytest.MonkeyPatch) -> None:
    job_id = run.analyze()
    run.db.down = False
    persist = run.container.analysis._persist_pipeline_result
    calls = []

    def locked_once(*args, **kwargs):  # noqa: ANN002, ANN003, ANN202
        calls.append(1)
        if len(calls) == 1:
            raise sqlite3.OperationalError("database is locked")
        return persist(*args, **kwargs)

    monkeypatch.setattr(run.container.analysis, "_persist_pipeline_result", locked_once)
    run.scheduler.run_once()
    run.scheduler.run_once()
    assert run.job(job_id).status == JobStatus.COMPLETED
    assert run.case().draft_report is not None


def test_a_run_that_broke_before_a_result_is_closed(run: _Run, monkeypatch: pytest.MonkeyPatch) -> None:
    def broken(*_args, **_kwargs):  # noqa: ANN002, ANN003, ANN202
        raise sqlite3.OperationalError("database is unreachable")

    monkeypatch.setattr(run.container.cases._orchestrator, "run", broken)
    job_id = run.analyze()
    run.scheduler.run_once()
    assert run.job(job_id).status == JobStatus.FAILED
    assert run.case().status == CaseLifecycleStatus.FAILED


def test_a_write_that_arrived_after_all_is_left_alone(run: _Run, monkeypatch: pytest.MonkeyPatch) -> None:
    persist = run.container.analysis._persist_pipeline_result

    def answer_lost(*args, **kwargs):  # noqa: ANN002, ANN003, ANN202
        run.db.down = False
        persist(*args, **kwargs)
        raise sqlite3.OperationalError("connection lost")

    monkeypatch.setattr(run.container.analysis, "_persist_pipeline_result", answer_lost)
    job_id = run.analyze()
    before = run.case().model_dump()
    run.scheduler.run_once()
    assert run.job(job_id).status == JobStatus.COMPLETED
    assert run.case().model_dump() == before


def test_a_case_approved_during_the_outage_stays_as_it_is(run: _Run) -> None:
    job_id = run.analyze()
    run.db.down = False
    case = run.case()
    case.status = CaseLifecycleStatus.APPROVED
    run.container.repo.save_case(case)
    before = run.case().model_dump()
    run.scheduler.run_once()
    assert run.case().model_dump() == before
    assert run.job(job_id).status == JobStatus.FAILED
    assert "approved" in (run.job(job_id).error_message or "")


def test_a_cancel_during_the_outage_wins(run: _Run) -> None:
    job_id = run.analyze()
    run.db.down = False
    run.container.analysis.request_cancel_job(job_id)
    run.scheduler.run_once()
    assert run.job(job_id).status == JobStatus.CANCELLED
    assert run.case().status == CaseLifecycleStatus.FAILED
    assert run.case().draft_report is None


def _slots(run: _Run) -> int:
    return run.container.cases._analyze_gate.held()


def test_an_unsaved_run_gives_its_slot_back(run: _Run) -> None:
    """Whether its result was stored or not, it no longer computes, and nobody else could free it."""
    job_id = run.analyze()
    assert _slots(run) == 0
    run.db.down = False
    run.scheduler.run_once()
    assert run.job(job_id).status == JobStatus.COMPLETED
    assert _slots(run) == 0


def test_an_outage_when_its_turn_comes_only_delays_a_waiting_analysis(
    run: _Run, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(run.container.cases._orchestrator, "run", run.orchestrate)
    job = run.container.analysis.enqueue_analyze(run.case_id)
    change_job = run.container.repo.change_job

    def away(*_args, **_kwargs):  # noqa: ANN002, ANN003, ANN202
        raise sqlite3.OperationalError("database is unreachable")

    monkeypatch.setattr(run.container.repo, "change_job", away)
    with pytest.raises(sqlite3.OperationalError):
        run.works.pop()()
    assert _slots(run) == 0
    run.scheduler.run_once()  # still away
    assert run.works == []

    monkeypatch.setattr(run.container.repo, "change_job", change_job)
    run.scheduler.run_once()
    run.scheduler.run_once()  # it stands in line already: not a second time
    (work,) = run.works
    work()
    assert run.job(job.job_id).status == JobStatus.COMPLETED
    assert len(run.case().report_versions) == 1
    assert _slots(run) == 0


@pytest.mark.parametrize("cancelled", [False, True])
def test_a_start_whose_answer_was_lost_waits_again(
    run: _Run, monkeypatch: pytest.MonkeyPatch, cancelled: bool
) -> None:
    monkeypatch.setattr(run.container.cases._orchestrator, "run", run.orchestrate)
    job = run.container.analysis.enqueue_analyze(run.case_id)
    change_job = run.container.repo.change_job

    def answer_lost(*args, **kwargs):  # noqa: ANN002, ANN003, ANN202
        change_job(*args, **kwargs)
        raise sqlite3.OperationalError("connection lost")

    monkeypatch.setattr(run.container.repo, "change_job", answer_lost)
    with pytest.raises(sqlite3.OperationalError):
        run.works.pop()()
    assert run.job(job.job_id).status == JobStatus.RUNNING
    monkeypatch.setattr(run.container.repo, "change_job", change_job)
    run.container.analysis._in_hand.add(job.job_id)  # the thread is just ending: not yet, and not forgotten
    run.scheduler.run_once()
    assert run.job(job.job_id).status == JobStatus.RUNNING
    run.container.analysis._in_hand.discard(job.job_id)
    if cancelled:
        run.container.analysis.request_cancel_job(job.job_id)
    run.scheduler.run_once()
    if cancelled:
        assert run.works == [] and run.job(job.job_id).status == JobStatus.CANCELLED
        return
    run.works.pop()()
    assert run.job(job.job_id).status == JobStatus.COMPLETED


def test_a_lasting_error_at_its_turn_closes_the_analysis(run: _Run, monkeypatch: pytest.MonkeyPatch) -> None:
    job = run.container.analysis.enqueue_analyze(run.case_id)

    def unreadable(*_args, **_kwargs):  # noqa: ANN002, ANN003, ANN202
        raise ValueError("unreadable record")

    monkeypatch.setattr(run.container.analysis, "_begin_queued_run", unreadable)
    with pytest.raises(ValueError):
        run.works.pop()()
    run.scheduler.run_once()
    assert run.job(job.job_id).status == JobStatus.FAILED
    assert run.works == [] and _slots(run) == 0
