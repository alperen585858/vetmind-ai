"""Per-model run records: what each model said, kept apart from fusion and expert edits."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.container import AppContainer
from app.main import create_app
from app.models.interfaces import ImagingAdapterError
from app.models.normalizer import normalize_outputs
from app.schemas.enums import ModelExecutionStatus, SourceKind
from app.schemas.findings import StructuredFindings
from app.settings import Settings
from tests.conftest import make_payload

A, B = "mock-brain-mri-v1", "mock-brain-mri-alt-v1"


class _Wrap:
    """A registered adapter whose result is altered or replaced by a test."""

    def __init__(self, inner, *, status=None, exc=None, version="9.9.9", mutate=None) -> None:
        self.inner, self.status, self.exc, self.mutate = inner, status, exc, mutate
        self.model_id, self.version = inner.model_id, version

    def analyze(self, case):
        if self.exc is not None:
            raise self.exc
        out = self.inner.analyze(case)
        if self.status is not None:
            out.execution_status = self.status
        if self.status == ModelExecutionStatus.FAILED:
            out.findings = []
        if self.mutate:
            self.mutate(out)
        return out


def _wrap(container: AppContainer, model_id: str, **kw) -> None:
    models = container.orchestrator._models
    models[model_id] = _Wrap(models[model_id], **kw)


def _analyze(client: TestClient, scenario: str = "conflicting") -> tuple[str, dict]:
    case_id = client.post("/api/v1/cases", json=make_payload(scenario=scenario).model_dump(mode="json")).json()["case_id"]
    res = client.post(f"/api/v1/cases/{case_id}/analyze")
    assert res.status_code == 200, res.text
    return case_id, res.json()


def test_one_returned_failure_keeps_the_other_models_findings(client, container) -> None:
    _wrap(container, B, status=ModelExecutionStatus.FAILED)
    _, body = _analyze(client)
    assert body["outcome"] == "partial"
    assert [f["source_model"] for f in body["findings"]["findings"]] == [A]


def _runs(client: TestClient, case_id: str, **kw) -> dict[str, dict]:
    res = client.get(f"/api/v1/cases/{case_id}/model-runs", **kw)
    assert res.status_code == 200, res.text
    return {r["model_id"]: r for r in res.json()[0]["runs"]}


def test_each_models_original_output_is_stored(client) -> None:
    case_id, body = _analyze(client)
    runs = _runs(client, case_id)
    assert set(runs) == {A, B}
    for model_id, run in runs.items():
        assert run["outcome"] == "findings" and run["execution_status"] == "success"
        assert run["model_version"] == run["output"]["source_model_version"]
        assert run["declared_source_kind"] in {"mock", None} and run["source_kind"] == "mock"
        assert run["duration_ms"] >= 0 and run["started_at"] and run["completed_at"]
        assert run["job_id"] == body["job"]["job_id"] and len(run["output_sha256"]) == 64
        assert {f["source_model"] for f in run["output"]["findings"]} == {model_id}
        # Conflict marks belong to fusion, not to what the model said.
        assert all(f["conflict_group_id"] is None for f in run["output"]["findings"])
    assert body["findings"]["potential_conflicts"]
    assert {f["source_model"] for f in body["findings"]["findings"]} == {A, B}


def test_no_findings_failed_and_not_run_are_different(client, container) -> None:
    _wrap(container, A, mutate=lambda out: out.findings.clear())
    del container.orchestrator._models[B]
    case_id, body = _analyze(client)
    runs = _runs(client, case_id)
    assert runs[A]["outcome"] == "no_findings" and runs[A]["output"]["findings"] == []
    assert runs[B]["outcome"] == "not_run" and runs[B]["not_run_reason"] == "adapter_missing"
    assert runs[B]["output"] is None and runs[B]["started_at"] is None
    assert body["outcome"] == "partial"


def test_raised_error_keeps_class_but_not_the_message(client, container) -> None:
    _wrap(container, B, exc=ImagingAdapterError("failed on /data/Pax_Yilmaz/slice.dcm"))
    case_id, body = _analyze(client)
    assert body["outcome"] == "partial"
    assert [f["source_model"] for f in body["findings"]["findings"]] == [A]
    res = client.get(f"/api/v1/cases/{case_id}/model-runs")
    run = {r["model_id"]: r for r in res.json()[0]["runs"]}[B]
    assert run["outcome"] == "failed" and run["model_version"] == "9.9.9" and run["duration_ms"] >= 0
    assert run["error"] == {"code": "adapter_error", "error_type": "ImagingAdapterError"}
    assert "Pax_Yilmaz" not in str(run)


def test_one_timeout_does_not_mark_the_running_job_finished(client, container) -> None:
    _wrap(container, A, exc=ImagingAdapterError("request timed out"))
    seen: list[str] = []
    real = container.orchestrator.run

    def spy(*args, **kw):
        inner = kw["on_progress"]
        kw["on_progress"] = lambda job: (seen.append(job.status.value), inner(job))
        return real(*args, **kw)

    container.orchestrator.run = spy
    case_id, body = _analyze(client)
    assert body["job"]["status"] == "completed" and body["outcome"] == "partial"
    assert "timed_out" not in seen
    assert _runs(client, case_id)[A]["outcome"] == "timed_out"


@pytest.mark.parametrize("returned", [True, False])
def test_all_models_failing_fails_the_analysis_but_keeps_the_runs(client, container, returned) -> None:
    for model_id in (A, B):
        if returned:
            _wrap(container, model_id, status=ModelExecutionStatus.FAILED)
        else:
            _wrap(container, model_id, exc=RuntimeError("boom"))
    case_id, body = _analyze(client)
    assert body["outcome"] == "failed" and body["job"]["status"] == "failed" and body["report"] is None
    assert {r["outcome"] for r in _runs(client, case_id).values()} == {"failed"}


def test_expert_review_does_not_change_the_stored_output(client) -> None:
    case_id, body = _analyze(client, "brain_mri_suspected")
    before = _runs(client, case_id)
    evidence = body["findings"]["findings"][0]["evidence_references"][0]["evidence_id"]
    res = client.post(f"/api/v1/cases/{case_id}/evidence/{evidence}/review", json={"action": "reject"})
    assert res.status_code == 200, res.text
    reviewed = res.json()["findings"][0]["evidence_references"][0]["review_status"]
    assert reviewed == "rejected"
    assert _runs(client, case_id) == before


def test_reanalysis_adds_a_record_and_keeps_the_old_one(client) -> None:
    case_id, _ = _analyze(client)
    first = client.get(f"/api/v1/cases/{case_id}/model-runs").json()[0]
    assert client.post(f"/api/v1/cases/{case_id}/analyze").status_code == 200
    history = client.get(f"/api/v1/cases/{case_id}/model-runs").json()
    assert len(history) == 2 and [h["is_latest"] for h in history] == [True, False]
    assert history[1]["runs"] == first["runs"]


def test_runs_survive_in_the_database_and_old_jobs_still_load(tmp_path: Path) -> None:
    from app.schemas.jobs import AnalysisJob

    def build() -> AppContainer:
        return AppContainer(settings=Settings(
            storage_backend="sqlite", sqlite_path=tmp_path / "v.sqlite3", quarantine_root=tmp_path / "q",
            analyze_gate_path=tmp_path / "gate.count", async_analyze_delay_ms=0,
        ))

    case_id, _ = _analyze(TestClient(create_app(build())))
    again = build()
    stored = again.repo.list_model_runs(case_id)
    (job_id, runs), = stored.items()
    assert {r.model_id for r in runs} == {A, B}
    from app.schemas.model_runs import output_digest

    assert all(r.output_sha256 == output_digest(r.output) for r in runs)
    assert AnalysisJob.model_validate_json('{"job_id": "job-old", "case_id": "case-old"}').model_runs == []
    assert again.repo.list_model_runs("case-other") == {}
    # A job loaded without its runs and saved again (cancel, recovery) must not lose them.
    again.repo.save_job(again.repo.get_job(job_id))
    assert again.repo.list_model_runs(case_id) == stored
    # What older code reads must not contain anything new.
    with again.repo._lock as conn:
        rows = conn.execute("SELECT job_id, payload FROM jobs", ()).fetchall()
    job_rows = [r for r in rows if not r["job_id"].startswith("runs:")]
    assert len(rows) == 2 and "model_runs" not in job_rows[0]["payload"]
    assert again.repo.get_job("runs:" + job_id) is None
    assert again.repo.delete_case(case_id) and again.repo.list_model_runs(case_id) == {}


def test_only_reviewers_can_read_runs_and_job_responses_leave_them_out(tmp_path: Path) -> None:
    from tests.test_phase5_security import _auth, _client, _token

    client = _client(tmp_path)
    vet = _auth(_token(client, "vet@demo.local"))
    expert = _auth(_token(client, "expert@demo.local"))
    payload = make_payload(scenario="conflicting").model_dump(mode="json")
    case_id = client.post("/api/v1/cases", json=payload, headers=vet).json()["case_id"]
    body = client.post(f"/api/v1/cases/{case_id}/analyze", headers=vet).json()
    assert "model_runs" not in body["job"]
    assert "model_runs" not in client.get(f"/api/v1/jobs/{body['job']['job_id']}", headers=vet).json()
    assert client.get(f"/api/v1/cases/{case_id}/model-runs", headers=vet).status_code == 403
    assert client.get(f"/api/v1/cases/{case_id}/model-runs").status_code in {401, 403}
    assert set(_runs(client, case_id, headers=expert)) == {A, B}


def test_policy_excluded_mock_is_recorded_and_still_not_run(client, container) -> None:
    """exclusive_real keeps mocks out; the record only says so."""
    import dataclasses

    router = container.orchestrator._router
    caps = router.list_capabilities()
    mock = next(c for c in caps if c.model_id == A)
    real = dataclasses.replace(mock, model_id="real-brain-v1", source_kind=SourceKind.REAL, model_version="3.1")
    router.replace_capabilities([*caps, real])
    container.orchestrator._execution_policy.replace_capabilities([*caps, real])

    def as_real(out: StructuredFindings) -> None:
        out.source_model_id, out.source_model_version, out.source_kind = "real-brain-v1", "3.1", SourceKind.REAL
        out.contributing_source_kinds = [SourceKind.REAL]

    container.orchestrator._models["real-brain-v1"] = _Wrap(container.orchestrator._models[A], mutate=as_real)
    case_id, body = _analyze(client, "brain_mri_suspected")
    runs = _runs(client, case_id)
    assert runs[A]["outcome"] == "not_run" and runs[A]["not_run_reason"] == "excluded_by_policy"
    assert runs["real-brain-v1"]["declared_source_kind"] == "real"
    assert body["findings"]["source_kind"] == "real"


def test_input_incompatible_and_cancelled_models_are_recorded(client, container) -> None:
    import dataclasses

    from app.routing.capabilities import INPUT_PIXELS_3D

    router = container.orchestrator._router
    caps = router.list_capabilities()
    pixel = dataclasses.replace(
        next(c for c in caps if c.model_id == A), model_id="pixel-v1",
        input_requirements=frozenset({INPUT_PIXELS_3D}),
    )
    router.replace_capabilities([*caps, pixel])
    real = container.orchestrator.run

    def cancel_after_first(case, job, **kw):
        kw["cancel_probe"] = lambda: any(r.model_id == A for r in job.model_runs)
        return real(case, job, **kw)

    container.orchestrator.run = cancel_after_first
    case_id, body = _analyze(client)
    runs = _runs(client, case_id)
    assert runs["pixel-v1"]["not_run_reason"] == "input_incompatible"
    assert runs[A]["outcome"] == "findings"
    assert runs[B]["not_run_reason"] == "cancelled" and body["job"]["status"] == "cancelled"


def _outputs(container: AppContainer) -> list[StructuredFindings]:
    client = TestClient(create_app(container))
    case_id, _ = _analyze(client)
    (runs,) = container.repo.list_model_runs(case_id).values()
    return [r.output.model_copy(deep=True) for r in runs]


def test_fusion_keeps_metadata_coverage_and_ids_of_every_model(container) -> None:
    from app.schemas.analysis_coverage import AnalysisCoverage

    a, b = _outputs(container)
    a.processing_metadata = {"adapter": "x", "only_a": "1"}
    b.processing_metadata = {"adapter": "y"}
    a.analysis_coverage = AnalysisCoverage(frames_detected=20, frames_detected_non_localizer=20, frames_visually_analyzed=20)
    b.analysis_coverage = AnalysisCoverage(frames_detected=20, frames_detected_non_localizer=20, frames_visually_analyzed=2)
    b.findings[0].finding_id = a.findings[0].finding_id
    before = [o.model_dump() for o in (a, b)]
    merged = normalize_outputs([a, b])
    assert merged.processing_metadata == {
        "adapter": "x", f"{A}::adapter": "x", f"{B}::adapter": "y", "only_a": "1",
    }
    assert merged.analysis_coverage.frames_visually_analyzed == 2  # never overstated
    ids = [f.finding_id for f in merged.findings]
    assert len(ids) == len(set(ids)) == 2
    assert [o.model_dump() for o in (a, b)] == before  # inputs untouched


def test_failed_real_model_does_not_make_mock_result_look_mixed(container) -> None:
    a, b = _outputs(container)
    b.source_kind, b.execution_status, b.findings = SourceKind.REAL, ModelExecutionStatus.FAILED, []
    b.contributing_source_kinds = [SourceKind.REAL]
    merged = normalize_outputs([a, b])
    assert merged.source_kind == SourceKind.MOCK
    assert merged.execution_status == ModelExecutionStatus.PARTIAL
    assert merged.contributing_model_ids == [A]
    assert any(B in w for w in merged.warnings)


def test_conflicts_are_computed_from_the_originals_even_after_expert_review(client) -> None:
    case_id, _ = _analyze(client)
    entry = client.get(f"/api/v1/cases/{case_id}/model-runs").json()[0]
    (conflict,) = entry["conflicts"]
    assert {m["model_id"] for m in conflict["members"]} == {A, B}
    by_model = {r["model_id"]: r for r in entry["runs"]}
    for m in conflict["members"]:
        assert m["finding_id"] in [f["finding_id"] for f in by_model[m["model_id"]]["output"]["findings"]]
    assert all(f["conflict_group_id"] is None for r in entry["runs"] for f in r["output"]["findings"])


def test_no_conflict_is_reported_for_a_model_that_failed(client, container) -> None:
    _wrap(container, B, status=ModelExecutionStatus.FAILED)
    case_id, _ = _analyze(client)
    assert client.get(f"/api/v1/cases/{case_id}/model-runs").json()[0]["conflicts"] == []


def test_conflict_row_key_is_fixed_and_order_free() -> None:
    from app.orchestration.model_runs import conflict_key

    a = conflict_key([(A, "f1"), (B, "f2")])
    assert a == conflict_key([(B, "f2"), (A, "f1"), (A, "f1")])
    assert a.startswith("mc-") and len(a) == 19
    assert a != conflict_key([(A, "f1"), (B, "f3")])


def test_conflict_rows_name_both_models_and_match_the_worklist_count(client) -> None:
    from app.orchestration.model_runs import conflicting_findings
    from app.schemas.model_runs import ModelRun

    case_id, _ = _analyze(client)
    entry = client.get(f"/api/v1/cases/{case_id}/model-runs").json()[0]
    (row,) = entry["conflict_rows"]
    assert {m["model_id"] for m in row["members"]} == {A, B}
    assert row["key"].startswith("mc-")
    # Reading the same analysis again gives the same key.
    again = client.get(f"/api/v1/cases/{case_id}/model-runs").json()[0]["conflict_rows"][0]["key"]
    assert again == row["key"]
    runs = [ModelRun.model_validate(r) for r in entry["runs"]]
    assert conflicting_findings(runs) == len(entry["conflict_rows"])


def test_no_conflict_row_for_a_model_that_failed(client, container) -> None:
    _wrap(container, B, status=ModelExecutionStatus.FAILED)
    case_id, _ = _analyze(client)
    assert client.get(f"/api/v1/cases/{case_id}/model-runs").json()[0]["conflict_rows"] == []
