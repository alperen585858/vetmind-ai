"""The whole app on PostgreSQL (#102): a case written through the API is there after a
restart, and no SQLite file appears. Runs when VETMIND_TEST_DATABASE_URL is set."""

from __future__ import annotations

import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.container import AppContainer
from app.main import create_app
from app.settings import Settings
from tests.test_sql_stores import _reset_postgres

PG_URL = os.getenv("VETMIND_TEST_DATABASE_URL")
pytestmark = [
    pytest.mark.postgres,
    pytest.mark.skipif(not PG_URL, reason="Set VETMIND_TEST_DATABASE_URL to run the Postgres app test."),
]


def _app(tmp_path: Path) -> tuple[TestClient, AppContainer]:
    settings = Settings(
        storage_backend="postgres",
        database_url=PG_URL,
        sqlite_path=tmp_path / "data" / "vetmind.sqlite3",
        quarantine_root=tmp_path / "data" / "quarantine",
        analyze_gate_path=tmp_path / "data" / "gate.count",
        rag_backend="lexical",
        async_analyze_delay_ms=0,
    )
    container = AppContainer(settings=settings)
    return TestClient(create_app(container)), container


def test_case_survives_restart_and_no_sqlite_files(tmp_path: Path) -> None:
    from app.storage import sql

    _reset_postgres(PG_URL)
    sql._migrated.discard(sql.Database(PG_URL).url)  # schema was dropped: migrate again

    client, container = _app(tmp_path)
    assert container.storage_backend == "postgres"
    res = client.post(
        "/api/v1/cases",
        json={"patient_name": "Zeytin", "species": "canine", "modality": "XR", "anatomical_region": "THORAX"},
    )
    assert res.status_code in (200, 201), res.text
    case_id = res.json()["case_id"]
    container.audit.record(event_type="test.event", actor="t", resource="r")
    assert container.lessons is not None  # created against the database

    client2, container2 = _app(tmp_path)
    assert client2.get(f"/api/v1/cases/{case_id}").json()["patient_name"] == "Zeytin"
    assert any(e["event_type"] == "test.event" for e in container2.audit.list_events())
    assert not list(tmp_path.rglob("*.sqlite3"))


def test_only_one_of_two_writers_changes_a_waiting_job(tmp_path: Path) -> None:
    """The stored payload is JSONB: comparing it with what was read must still find the row."""
    from app.schemas.enums import JobStatus
    from app.schemas.jobs import AnalysisJob

    one, two = (_app(tmp_path)[1].repo for _ in range(2))
    job = AnalysisJob(job_id="job-change-once", case_id="case-change-once", status=JobStatus.QUEUED, runner_id="old")
    one.save_job(job)

    def take(name: str):  # noqa: ANN202
        def change(j: AnalysisJob) -> None:
            if name == "one":  # the other process writes between our read and our write
                assert two.change_job(job.job_id, when=lambda _: True, change=take("two")) is not None
            j.runner_id = name

        return change

    assert one.change_job(job.job_id, when=lambda j: j.runner_id == "old", change=take("one")) is None
    stored = one.get_job(job.job_id)
    assert stored is not None and stored.runner_id == "two"
    assert one.change_job(job.job_id, when=lambda j: j.runner_id == "old", change=take("three")) is None


def test_model_runs_roundtrip_in_jsonb(tmp_path: Path) -> None:
    """Per-model records survive a restart with the same digest, and the stored job has no new field."""
    from app.schemas.model_runs import output_digest
    from tests.conftest import make_payload

    client, _ = _app(tmp_path)
    case_id = client.post("/api/v1/cases", json=make_payload(scenario="conflicting").model_dump(mode="json")).json()["case_id"]
    assert client.post(f"/api/v1/cases/{case_id}/analyze").status_code == 200

    client, container = _app(tmp_path)
    ((job_id, runs),) = container.repo.list_model_runs(case_id).items()
    assert len(runs) == 2 and all(r.output_sha256 == output_digest(r.output) for r in runs)
    container.repo.save_job(container.repo.get_job(job_id))
    assert container.repo.list_model_runs(case_id) == {job_id: runs}
    with container.repo._lock as conn:
        row = conn.execute("SELECT payload FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
    assert "model_runs" not in row["payload"]
    entry = client.get(f"/api/v1/cases/{case_id}/model-runs").json()[0]
    assert len(entry["runs"]) == 2 and len(entry["conflicts"]) == 1
    assert container.repo.delete_case(case_id) and container.repo.list_model_runs(case_id) == {}


def test_model_decisions_roundtrip_in_jsonb(tmp_path: Path) -> None:
    from tests.conftest import make_payload

    client, _ = _app(tmp_path)
    case_id = client.post("/api/v1/cases", json=make_payload(scenario="conflicting").model_dump(mode="json")).json()["case_id"]
    client.post(f"/api/v1/cases/{case_id}/analyze")
    run = client.get(f"/api/v1/cases/{case_id}/model-runs").json()[0]["runs"][0]
    body = dict(job_id=run["job_id"], kind="finding", run_id=run["run_id"], finding_index=0, verdict="correct")
    for verdict in ("correct", "incorrect"):
        assert client.post(f"/api/v1/cases/{case_id}/model-decisions", json={**body, "verdict": verdict}).status_code == 201
    client, container = _app(tmp_path)
    stored = container.repo.list_model_decisions(case_id)
    assert [d.verdict.value for d in stored] == ["correct", "incorrect"]
    assert stored[1].replaces == stored[0].decision_id
    with pytest.raises(Exception):  # noqa: B017 — append only
        container.repo.add_model_decision(stored[0])
    assert container.repo.list_model_decisions(case_id) == stored
    assert container.repo.delete_case(case_id)
