"""Radiologist decisions on model outputs: append-only, apart from the output, never training data."""

from __future__ import annotations

from collections import Counter
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.container import AppContainer
from app.evaluation.model_review import CaseReview, source_label, summarize_reviews, wilson
from app.main import create_app
from app.schemas.enums import ModelExecutionStatus, SourceKind
from app.schemas.model_runs import ModelRun
from app.settings import Settings
from tests.test_model_runs import A, B, _analyze, _runs, _wrap


def _url(case_id: str) -> str:
    return f"/api/v1/cases/{case_id}/model-decisions"


def _post(client, case_id, status=201, headers=None, **body):
    res = client.post(_url(case_id), json=body, headers=headers)
    assert res.status_code == status, res.text
    return res.json()


def _decide(client, case_id, run, verdict, note="", **kw):
    return _post(client, case_id, job_id=run["job_id"], kind="finding", run_id=run["run_id"],
                 finding_index=0, verdict=verdict, note=note, **kw)


@pytest.mark.parametrize("verdict", ["correct", "incorrect", "partially_correct", "not_assessable"])
def test_every_verdict_is_stored_and_the_model_output_stays(client, verdict) -> None:
    case_id, _ = _analyze(client)
    before = _runs(client, case_id)
    made = _decide(client, case_id, before[A], verdict, "kenarda")
    assert made["verdict"] == verdict and made["note"] == "kenarda" and made["reviewer_id"]
    assert made["runs"][0]["model_id"] == A and made["runs"][0]["output_sha256"] == before[A]["output_sha256"]
    assert made["runs"][0]["source_kind"] == "mock"
    assert _runs(client, case_id) == before
    assert client.get(f"/api/v1/cases/{case_id}").json()["structured_findings"] is not None


def test_changes_and_withdrawals_are_new_records(client) -> None:
    case_id, _ = _analyze(client)
    run = _runs(client, case_id)[A]
    first = _decide(client, case_id, run, "correct")
    second = _decide(client, case_id, run, "incorrect", "yanlış kesit")
    third = _post(client, case_id, job_id=run["job_id"], kind="finding", run_id=run["run_id"], finding_index=0, withdraw=True)
    history = client.get(_url(case_id)).json()
    assert [h["decision_id"] for h in history] == [first["decision_id"], second["decision_id"], third["decision_id"]]
    assert [h["verdict"] for h in history] == ["correct", "incorrect", None]
    assert [h["replaces"] for h in history] == [None, first["decision_id"], second["decision_id"]]
    assert history[0] == first  # the old record is untouched
    _post(client, case_id, 409, job_id=run["job_id"], kind="finding", run_id=run["run_id"], finding_index=0, withdraw=True)


def test_missed_finding_can_be_added_edited_and_withdrawn(client) -> None:
    case_id, _ = _analyze(client)
    runs = _runs(client, case_id)
    body = dict(job_id=runs[A]["job_id"], kind="missed", missed_by_run_ids=[runs[A]["run_id"], runs[B]["run_id"]])
    first = _post(client, case_id, missed={"description": "Sol ventrikül genişlemesi"}, **body)
    assert {r["model_id"] for r in first["runs"]} == {A, B} and first["verdict"] is None
    second = _post(client, case_id, thread_id=first["thread_id"], missed={"description": "Bilateral genişleme"}, **body)
    assert second["replaces"] == first["decision_id"]
    gone = _post(client, case_id, job_id=body["job_id"], kind="missed", thread_id=first["thread_id"], withdraw=True)
    assert gone["withdrawn"] and len(client.get(_url(case_id)).json()) == 3


def test_a_model_that_failed_cannot_be_judged_or_miss_a_finding(client, container) -> None:
    _wrap(container, B, status=ModelExecutionStatus.FAILED)
    case_id, _ = _analyze(client)
    run = _runs(client, case_id)[B]
    _post(client, case_id, 404, job_id=run["job_id"], kind="finding", run_id=run["run_id"], finding_index=0, verdict="correct")
    _post(client, case_id, 422, job_id=run["job_id"], kind="missed", missed={"description": "xyz"}, missed_by_run_ids=[run["run_id"]])


@pytest.mark.parametrize("bad", [
    {"kind": "finding", "run_id": "run-x", "finding_index": 0, "verdict": "correct"},
    {"kind": "finding", "verdict": "correct"},
    {"kind": "finding", "run_id": "run-x", "finding_index": 0},
    {"kind": "finding", "run_id": "run-x", "finding_index": -1, "verdict": "correct"},
    {"kind": "finding", "run_id": "run-x", "finding_index": 0, "verdict": "perfect"},
    {"kind": "missed", "missed": {"description": "  "}, "missed_by_run_ids": ["run-x"]},
    {"kind": "missed", "missed": {"description": "abc"}},
])
def test_bad_input_is_refused(client, bad) -> None:
    case_id, body = _analyze(client)
    res = client.post(_url(case_id), json={"job_id": body["job"]["job_id"], **bad})
    assert res.status_code in {404, 422}
    assert client.get(_url(case_id)).json() == []


def test_decisions_of_another_case_do_not_leak(client) -> None:
    a, _ = _analyze(client)
    b, _ = _analyze(client)
    run = _runs(client, a)[A]
    _decide(client, a, run, "correct")
    assert client.get(_url(b)).json() == []
    _post(client, b, 404, job_id=run["job_id"], kind="finding", run_id=run["run_id"], finding_index=0, verdict="correct")


def test_roles_reviewer_identity_and_training(tmp_path: Path) -> None:
    from tests.conftest import make_payload
    from tests.test_phase5_security import _auth, _client, _token

    client = _client(tmp_path)
    vet = _auth(_token(client, "vet@demo.local"))
    expert = _auth(_token(client, "expert@demo.local"))
    admin = _auth(_token(client, "admin@demo.local"))
    payload = make_payload(scenario="conflicting").model_dump(mode="json")
    case_id = client.post("/api/v1/cases", json=payload, headers=vet).json()["case_id"]
    assert client.post(f"/api/v1/cases/{case_id}/analyze", headers=vet).status_code == 200
    run = _runs(client, case_id, headers=expert)[A]
    body = dict(job_id=run["job_id"], kind="finding", run_id=run["run_id"], finding_index=0, verdict="correct")
    assert client.get(_url(case_id), headers=vet).status_code == 403
    _post(client, case_id, 403, headers=vet, **body)
    assert client.post(_url(case_id), json=body).status_code in {401, 403}
    # The reviewer comes from the session, never from the request.
    _post(client, case_id, 422, headers=expert, reviewer_id="someone-else", **body)
    mine = _post(client, case_id, headers=expert, **body)
    assert mine["reviewer_role"] == "expert"
    # Another reviewer's decision is kept beside it, not instead of it.
    other = _post(client, case_id, headers=admin, **{**body, "verdict": "incorrect"})
    seen = {d["decision_id"]: d["mine"] for d in client.get(_url(case_id), headers=expert).json()}
    assert seen == {mine["decision_id"]: True, other["decision_id"]: False}
    assert other["replaces"] is None and other["reviewer_id"] != mine["reviewer_id"]
    assert client.get("/api/v1/models/review-summary", headers=expert).status_code == 403
    summary = client.get("/api/v1/models/review-summary", headers=admin).json()
    row = next(m for m in summary["models"] if m["model_id"] == A)
    assert row["verdicts"]["disputed"] == 1 and row["verdicts"]["correct"] == 0
    assert case_id not in str(summary)
    # No decision puts anything into a training export.
    exported = client.post("/api/v1/training/export", headers=admin,
                           json={"dataset_version": "t1", "case_ids": [case_id], "policy": "all"})
    assert exported.status_code == 200 and exported.json()["manifest"]["row_count"] == 0
    assert client.get(f"/api/v1/cases/{case_id}", headers=admin).json()["training_opt_in"] is False


def test_decisions_survive_in_the_database_and_cannot_be_overwritten(tmp_path: Path) -> None:
    def build() -> AppContainer:
        return AppContainer(settings=Settings(
            storage_backend="sqlite", sqlite_path=tmp_path / "v.sqlite3", quarantine_root=tmp_path / "q",
            analyze_gate_path=tmp_path / "gate.count", async_analyze_delay_ms=0,
        ))

    client = TestClient(create_app(build()))
    case_id, _ = _analyze(client)
    _decide(client, case_id, _runs(client, case_id)[A], "correct")
    repo = build().repo
    (stored,) = repo.list_model_decisions(case_id)
    with pytest.raises(Exception):  # noqa: B017 — sqlite / psycopg integrity errors differ
        repo.add_model_decision(stored.model_copy(update={"note": "changed"}))
    repo = build().repo
    assert repo.list_model_decisions(case_id) == [stored]
    assert len(repo.list_model_runs(case_id)) == 1 and repo.get_job("decision:" + stored.decision_id) is None
    assert repo.delete_case(case_id) and repo.list_model_decisions(case_id) == []


def test_summary_counts_the_newest_reviewed_analysis_once_and_compares_pairs(client) -> None:
    case_id, _ = _analyze(client)
    old = _runs(client, case_id)
    _decide(client, case_id, old[A], "incorrect")
    client.post(f"/api/v1/cases/{case_id}/analyze")
    new = _runs(client, case_id)
    _decide(client, case_id, new[A], "correct")
    summary = client.get("/api/v1/models/review-summary", headers={"X-VetMind-Demo-Role": "admin"}).json()
    row = next(m for m in summary["models"] if m["model_id"] == A)
    assert row["verdicts"]["correct"] == 1 and row["verdicts"]["incorrect"] == 0
    assert row["reviewed_cases"] == 1 and row["outcomes"] == {"findings": 2}
    assert row["source"] == "mock" and row["correct_share"] is None
    assert summary["pairs"] == []  # the other model is not reviewed yet
    _decide(client, case_id, new[B], "incorrect")
    (pair,) = client.get("/api/v1/models/review-summary", headers={"X-VetMind-Demo-Role": "admin"}).json()["pairs"]
    sides = {s["model_id"]: s["verdicts"] for s in (pair["a"], pair["b"])}
    assert pair["shared_cases"] == 1 and sides == {A: {"correct": 1}, B: {"incorrect": 1}}


def _review(client, kind: SourceKind, n: int) -> list[CaseReview]:
    """n copies of one reviewed case, relabelled as ``kind``."""
    from app.schemas.model_decisions import ModelDecision

    case_id, _ = _analyze(client)
    run = _runs(client, case_id)[A]
    made = ModelDecision.model_validate({k: v for k, v in _decide(client, case_id, run, "correct").items() if k != "mine"})
    base = ModelRun.model_validate(run)
    out = []
    for i in range(n):
        rid = f"run-{i}"
        r = base.model_copy(update={"run_id": rid, "declared_source_kind": kind, "source_kind": kind})
        d = made.model_copy(update={"thread_id": f"{rid}#0", "runs": (made.runs[0].model_copy(update={"run_id": rid}),)})
        out.append(CaseReview(f"case-{i}", {"j": [r]}, [d]))
    return out


def test_rates_need_enough_real_data(client) -> None:
    assert summarize_reviews(_review(client, SourceKind.MOCK, 40))["models"][0]["correct_share"] is None
    assert summarize_reviews(_review(client, SourceKind.REAL, 29))["models"][0]["correct_share"] is None
    row = summarize_reviews(_review(client, SourceKind.REAL, 30))["models"][0]
    assert row["correct_share"] == 1.0 and row["correct_share_ci95"][0] < 0.9
    mixed = summarize_reviews(_review(client, SourceKind.REAL, 2) + _review(client, SourceKind.MOCK, 3))["models"]
    assert Counter(m["source"] for m in mixed) == {"real": 1, "mock": 1}


def test_minimums_are_adjustable_and_never_count_as_evidence(client, monkeypatch) -> None:
    from app.settings import load_settings

    reviews = _review(client, SourceKind.REAL, 3)
    out = summarize_reviews(reviews, min_decisions=3, min_cases=3)
    assert out["models"][0]["correct_share"] == 1.0 and out["clinical_evidence"] is False
    assert summarize_reviews(reviews, min_decisions=3, min_cases=4)["models"][0]["correct_share"] is None
    # Mock stays without a share however low the minimums are.
    assert summarize_reviews(_review(client, SourceKind.MOCK, 3), min_decisions=1, min_cases=1)["models"][0]["correct_share"] is None
    for raw, want in (("5", 5), ("0", 30), ("-3", 30), ("abc", 30)):
        monkeypatch.setenv("VETMIND_REVIEW_MIN_DECISIONS", raw)
        assert load_settings().review_min_decisions == want
    monkeypatch.setenv("VETMIND_REVIEW_MIN_CASES", "7")
    assert load_settings().review_min_cases == 7


def test_minimums_from_settings_reach_the_endpoint(tmp_path: Path) -> None:
    from app.services.repository import InMemoryCaseRepository

    container = AppContainer(repo=InMemoryCaseRepository(), settings=Settings(
        storage_backend="memory", sqlite_path=tmp_path / "u", quarantine_root=tmp_path / "q",
        analyze_gate_path=tmp_path / "g", review_min_decisions=4, review_min_cases=2,
    ))
    body = TestClient(create_app(container)).get(
        "/api/v1/models/review-summary", headers={"X-VetMind-Demo-Role": "admin"}).json()
    assert (body["min_decided_for_rate"], body["min_cases_for_rate"]) == (4, 2)


def test_decisions_reach_no_training_or_feedback_output(client, container) -> None:
    """Even on an approved case: only the radiologist's own training switch opens the case, and the
    decisions themselves (verdicts, notes, missed findings) are in none of the exports."""
    from app.llm.feedback import collect_feedback, export_chat_jsonl, export_jsonl
    from app.ml.training_export import export_jsonl as export_annotations

    case_id, body = _analyze(client, "brain_mri_suspected")
    run = _runs(client, case_id)[A]
    assert client.post(f"/api/v1/cases/{case_id}/review", json={"reviewer_id": "expert-demo", "action": "approve"}).status_code == 200
    before = container.repo.get_case(case_id).model_dump_json()
    _decide(client, case_id, run, "incorrect", "GIZLI-KARAR-NOTU")
    _post(client, case_id, job_id=run["job_id"], kind="missed", missed={"description": "KACIRILAN-BULGU"}, missed_by_run_ids=[run["run_id"]])
    # The case itself is not touched: no opt-in, no evidence verification, no report change.
    assert container.repo.get_case(case_id).model_dump_json() == before

    def outputs() -> str:
        cases = container.repo.list_cases()
        return "\n".join([
            export_jsonl(collect_feedback(cases)), export_chat_jsonl(cases),
            *(export_annotations(cases, dataset_version="v", policy=p) for p in ("verified_only", "accepted_or_verified", "all")),
            client.get("/api/v1/feedback/export", headers={"X-VetMind-Demo-Role": "admin"}).text,
            client.get("/api/v1/llm/feedback/export", headers={"X-VetMind-Demo-Role": "admin"}).text,
        ])

    closed = outputs()
    assert "GIZLI-KARAR-NOTU" not in closed and "KACIRILAN-BULGU" not in closed
    assert export_annotations(container.repo.list_cases(), dataset_version="v", policy="all").strip() == ""
    mark = client.put(f"/api/v1/cases/{case_id}/report/training", json={"opt_in": True})
    assert mark.status_code == 200, mark.text
    opened = outputs()
    assert "GIZLI-KARAR-NOTU" not in opened and "KACIRILAN-BULGU" not in opened


def test_fused_findings_and_runs_do_not_change_whatever_is_decided(client, container) -> None:
    case_id, _ = _analyze(client)
    runs = _runs(client, case_id)
    case_before = container.repo.get_case(case_id).model_dump_json()
    digests = {m: r["output_sha256"] for m, r in runs.items()}
    for verdict in ("correct", "incorrect", "partially_correct", "not_assessable"):
        for run in runs.values():
            _decide(client, case_id, run, verdict)
    assert container.repo.get_case(case_id).model_dump_json() == case_before
    after = _runs(client, case_id)
    assert after == runs and {m: r["output_sha256"] for m, r in after.items()} == digests
    assert len(client.get(_url(case_id)).json()) == 8  # 4 verdicts x 2 models, nothing replaced


@pytest.mark.parametrize("email", ["vet@demo.local", "vet-b@demo.local", "clinic-owner@demo.local"])
def test_no_other_role_can_read_or_write_decisions(tmp_path: Path, email) -> None:
    from tests.test_phase5_security import _auth, _client, _token

    client = _client(tmp_path)
    headers = _auth(_token(client, email))
    for path in ("/api/v1/cases/case-x/model-decisions", "/api/v1/cases/case-x/model-runs", "/api/v1/models/review-summary"):
        assert client.get(path, headers=headers).status_code == 403, path
    body = {"job_id": "j", "kind": "finding", "run_id": "r", "finding_index": 0, "verdict": "correct"}
    assert client.post("/api/v1/cases/case-x/model-decisions", json=body, headers=headers).status_code == 403


def test_there_is_no_way_to_edit_or_delete_a_decision(client) -> None:
    case_id, _ = _analyze(client)
    made = _decide(client, case_id, _runs(client, case_id)[A], "correct")
    for method in ("put", "patch", "delete"):
        for path in (_url(case_id), f"{_url(case_id)}/{made['decision_id']}"):
            assert getattr(client, method)(path).status_code in {404, 405}
    assert client.get(_url(case_id)).json() == [made]


def test_source_label_and_interval() -> None:
    assert source_label(SourceKind.MOCK, SourceKind.REAL) == "mismatch"
    assert source_label(None, SourceKind.REAL) == "unknown"
    assert source_label(SourceKind.REAL, SourceKind.REAL) == "real"
    low, high = wilson(8, 10)
    assert 0.49 < low < 0.50 and 0.94 < high < 0.95


def _areas(client, model: str) -> dict:
    body = client.get("/api/v1/models/review-summary", headers={"X-VetMind-Demo-Role": "admin"}).json()
    areas = next(m for m in body["models"] if m["model_id"] == model)["areas"]
    return {(a["by"], a["name"]): a for a in areas}


def test_summary_shows_where_each_model_was_wrong(client) -> None:
    case_id, _ = _analyze(client)
    runs = _runs(client, case_id)
    assert _areas(client, A) == {}  # nothing decided: no row, not a zero
    _decide(client, case_id, runs[A], "incorrect")
    _post(client, case_id, job_id=runs[A]["job_id"], kind="missed",
          missed={"description": "Ventrikül genişlemesi"}, missed_by_run_ids=[runs[A]["run_id"]])
    areas = _areas(client, A)
    region = areas[("region", runs[A]["output"]["anatomical_region"])]
    assert (region["incorrect"], region["correct"], region["missed"]) == (1, 0, 1)
    (kind,) = [a for (by, _), a in areas.items() if by == "finding"]
    assert kind["incorrect"] == 1 and kind["missed"] is None
    assert _areas(client, B) == {}
    assert "Ventrikül" not in str(areas)


def test_a_code_the_model_made_up_is_pooled_and_a_dispute_is_left_out(client) -> None:
    (review,) = _review(client, SourceKind.REAL, 1)
    (run,) = review.runs_by_job["j"]
    out = run.output.model_copy(deep=True)
    out.findings[0].finding_code = "Boncuk adlı köpek"
    review.runs_by_job["j"] = [run.model_copy(update={"output": out})]
    areas = summarize_reviews([review])["models"][0]["areas"]
    assert [a["name"] for a in areas if a["by"] == "finding"] == ["OTHER"]
    first = review.decisions[0]
    review.decisions.append(first.model_copy(update={"decision_id": "d2", "reviewer_id": "other", "verdict": "incorrect"}))
    assert summarize_reviews([review])["models"][0]["areas"] == []
