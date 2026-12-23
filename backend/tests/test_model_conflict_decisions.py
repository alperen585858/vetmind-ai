"""Radiologist decisions on conflicts between models: which reading holds, append-only."""

from __future__ import annotations

from pathlib import Path

import pytest

from app.models.interfaces import ImagingAdapterError
from app.schemas.enums import JobStatus
from tests.test_model_decisions import _post, _url
from tests.test_model_runs import A, B, _analyze, _wrap


def _entry(client, case_id, **kw) -> dict:
    res = client.get(f"/api/v1/cases/{case_id}/model-runs", **kw)
    assert res.status_code == 200, res.text
    return res.json()[0]


def _resolve(client, case_id, entry, status=201, **body):
    row = entry["conflict_rows"][0]
    return _post(client, case_id, status, job_id=entry["job_id"], kind="conflict", conflict_key=row["key"], **body)


def test_a_conflict_is_resolved_for_one_model_and_the_runs_stay(client) -> None:
    case_id, _ = _analyze(client)
    entry = _entry(client, case_id)
    assert entry["conflict_rows"][0]["resolved"] is False
    made = _resolve(client, case_id, entry, conflict_choice="model", right_model_id=A, note="sol taraf doğru")
    assert made["kind"] == "conflict" and made["conflict_choice"] == "model" and made["right_model_id"] == A
    assert made["thread_id"] == f"{entry['job_id']}/{entry['conflict_rows'][0]['key']}"
    assert {r["model_id"] for r in made["runs"]} == {A, B}
    assert made["verdict"] is None and made["note"] == "sol taraf doğru"
    after = _entry(client, case_id)
    assert after["conflict_rows"][0]["resolved"] is True
    assert after["runs"] == entry["runs"]  # the model outputs are not touched


def test_none_and_cannot_tell_need_no_model(client) -> None:
    case_id, _ = _analyze(client)
    entry = _entry(client, case_id)
    assert _resolve(client, case_id, entry, conflict_choice="none")["right_model_id"] is None
    assert _resolve(client, case_id, entry, conflict_choice="cannot_tell")["conflict_choice"] == "cannot_tell"


def test_bad_conflict_decisions_are_refused(client) -> None:
    case_id, _ = _analyze(client)
    entry = _entry(client, case_id)
    job = entry["job_id"]
    # Unknown key, or a model that is not in the conflict.
    _post(client, case_id, 404, job_id=job, kind="conflict", conflict_key="mc-0000000000000000", conflict_choice="none")
    _resolve(client, case_id, entry, 422, conflict_choice="model", right_model_id="some-other-model")
    # The shape: a model only with "model", and "model" only with a model.
    _resolve(client, case_id, entry, 422, conflict_choice="model")
    _resolve(client, case_id, entry, 422, conflict_choice="none", right_model_id=A)
    _resolve(client, case_id, entry, 422)
    assert client.get(_url(case_id)).json() == []


def test_changes_and_withdrawals_are_new_records_and_reopen_the_row(client) -> None:
    case_id, _ = _analyze(client)
    entry = _entry(client, case_id)
    first = _resolve(client, case_id, entry, conflict_choice="model", right_model_id=A)
    second = _resolve(client, case_id, entry, conflict_choice="model", right_model_id=B)
    third = _resolve(client, case_id, entry, withdraw=True)
    history = client.get(_url(case_id)).json()
    assert [h["decision_id"] for h in history] == [first["decision_id"], second["decision_id"], third["decision_id"]]
    assert [h["right_model_id"] for h in history] == [A, B, None]
    assert history[0] == first
    assert _entry(client, case_id)["conflict_rows"][0]["resolved"] is False
    _resolve(client, case_id, entry, 409, withdraw=True)


def test_a_decision_on_an_older_analysis_does_not_resolve_the_new_one(client) -> None:
    case_id, _ = _analyze(client)
    old = _entry(client, case_id)
    _resolve(client, case_id, old, conflict_choice="none")
    assert client.post(f"/api/v1/cases/{case_id}/analyze").status_code == 200
    entries = client.get(f"/api/v1/cases/{case_id}/model-runs").json()
    latest = next(e for e in entries if e["is_latest"])
    assert latest["job_id"] != old["job_id"]
    assert all(not r["resolved"] for r in latest["conflict_rows"])


def test_only_reviewers_decide_and_the_reviewer_comes_from_the_session(tmp_path: Path) -> None:
    from tests.conftest import make_payload
    from tests.test_phase5_security import _auth, _client, _token

    client = _client(tmp_path)
    vet = _auth(_token(client, "vet@demo.local"))
    expert = _auth(_token(client, "expert@demo.local"))
    payload = make_payload(scenario="conflicting").model_dump(mode="json")
    case_id = client.post("/api/v1/cases", json=payload, headers=vet).json()["case_id"]
    assert client.post(f"/api/v1/cases/{case_id}/analyze", headers=vet).status_code == 200
    entry = _entry(client, case_id, headers=expert)
    body = dict(job_id=entry["job_id"], kind="conflict", conflict_key=entry["conflict_rows"][0]["key"],
                conflict_choice="cannot_tell")
    _post(client, case_id, 403, headers=vet, **body)
    _post(client, case_id, 422, headers=expert, reviewer_id="someone-else", **body)
    made = _post(client, case_id, headers=expert, **body)
    assert made["reviewer_role"] == "expert"


def test_conflict_decisions_are_left_out_of_the_regression_set(client, container) -> None:
    from collections import Counter

    from app.evaluation.decision_regression import _case_labels

    case_id, _ = _analyze(client)
    entry = _entry(client, case_id)
    _resolve(client, case_id, entry, conflict_choice="model", right_model_id=A)
    case = container.repo.get_case(case_id)
    labels, _ = _case_labels(
        case, container.repo.list_model_runs(case_id), container.repo.list_model_decisions(case_id),
        True, Counter(),
    )
    assert labels == []  # which model held is no label of what the image shows


def _approve(client, case_id, **extra):
    return client.post(f"/api/v1/cases/{case_id}/review", json={"reviewer_id": "expert-demo", "action": "approve", **extra})


def test_approval_waits_for_an_undecided_model_conflict(client) -> None:
    case_id, _ = _analyze(client)
    key = _entry(client, case_id)["conflict_rows"][0]["key"]
    res = _approve(client, case_id)
    assert res.status_code == 409, res.text
    detail = res.json()["detail"]
    assert detail["code"] == "model_conflicts_unresolved"
    assert detail["conflicts"] == [{"key": key, "models": sorted([A, B])}]
    assert client.get(f"/api/v1/cases/{case_id}").json()["status"] != "approved"  # nothing changed


def test_a_decided_conflict_lets_the_approval_through(client) -> None:
    case_id, _ = _analyze(client)
    _resolve(client, case_id, _entry(client, case_id), conflict_choice="cannot_tell")
    res = _approve(client, case_id)
    assert res.status_code == 200, res.text
    assert res.json()["status"] == "approved"


def test_an_acknowledged_conflict_lets_the_approval_through_and_is_audited(client, container) -> None:
    case_id, _ = _analyze(client)
    key = _entry(client, case_id)["conflict_rows"][0]["key"]
    assert _approve(client, case_id, acknowledged_model_conflicts=["mc-0000000000000000"]).status_code == 409
    res = _approve(client, case_id, acknowledged_model_conflicts=[key])
    assert res.status_code == 200, res.text
    events = [e for e in container.audit.list_events(limit=50) if e.get("resource", "").startswith(case_id)]
    assert any("model_conflicts=1" in (e.get("detail") or "") for e in events)


def test_a_withdrawn_decision_blocks_again(client) -> None:
    case_id, _ = _analyze(client)
    entry = _entry(client, case_id)
    _resolve(client, case_id, entry, conflict_choice="none")
    _resolve(client, case_id, entry, withdraw=True)
    assert _approve(client, case_id).status_code == 409


def test_a_case_whose_models_agree_is_not_held(client) -> None:
    case_id, _ = _analyze(client, scenario="brain_mri_suspected")
    assert _entry(client, case_id)["conflict_rows"] == []
    assert _approve(client, case_id).status_code == 200


def test_model_performance_counts_conflict_calls_without_calling_the_model_reviewed(client) -> None:
    case_id, _ = _analyze(client)
    _resolve(client, case_id, _entry(client, case_id), conflict_choice="model", right_model_id=A)
    summary = client.get("/api/v1/models/review-summary", headers={"X-VetMind-Demo-Role": "admin"}).json()
    by_model = {m["model_id"]: m for m in summary["models"]}
    assert by_model[A]["conflicts"] == {"held": 1, "not_held": 0, "neither": 0, "cannot_tell": 0}
    assert by_model[B]["conflicts"] == {"held": 0, "not_held": 1, "neither": 0, "cannot_tell": 0}
    # No finding was rated: a conflict decision is not a review of either model's findings.
    assert by_model[A]["reviewed_cases"] == 0 and by_model[A]["reviewers"] == 0
    assert by_model[A]["correct_share"] is None


def test_a_decision_whose_row_is_gone_counts_for_nothing(client, container) -> None:
    """After a conflict-rule change regroups the findings, an old decision's key is no row."""
    case_id, _ = _analyze(client)
    entry = _entry(client, case_id)
    made = _resolve(client, case_id, entry, conflict_choice="model", right_model_id=A)
    # Stand-in for a rule change: the stored decision now names a key that is no longer a row.

    stored = next(d for d in container.repo.list_model_decisions(case_id) if d.decision_id == made["decision_id"])
    container.repo.add_model_decision(stored.model_copy(update={
        "decision_id": "dec-orphan", "conflict_key": "mc-ffffffffffffffff",
        "thread_id": f"{entry['job_id']}/mc-ffffffffffffffff", "replaces": None,
    }))
    _resolve(client, case_id, entry, withdraw=True)  # the live row is undecided again
    assert _entry(client, case_id)["conflict_rows"][0]["resolved"] is False
    summary = client.get("/api/v1/models/review-summary", headers={"X-VetMind-Demo-Role": "admin"}).json()
    for m in summary["models"]:
        assert sum(m["conflicts"].values()) == 0, m  # the orphan is not counted
    assert _approve(client, case_id).status_code == 409  # nor does it let an approval through


def test_a_re_analysed_case_counts_once_on_model_performance(client) -> None:
    """Like the finding tallies: the newest analysis with conflict decisions, not every analysis."""
    case_id, _ = _analyze(client)
    _resolve(client, case_id, _entry(client, case_id), conflict_choice="model", right_model_id=A)
    assert client.post(f"/api/v1/cases/{case_id}/analyze").status_code == 200
    latest = next(e for e in client.get(f"/api/v1/cases/{case_id}/model-runs").json() if e["is_latest"])
    _resolve(client, case_id, latest, conflict_choice="model", right_model_id=B)
    summary = client.get("/api/v1/models/review-summary", headers={"X-VetMind-Demo-Role": "admin"}).json()
    by_model = {m["model_id"]: m["conflicts"] for m in summary["models"]}
    # One case, one count per model: the newer decision (B held), not both analyses added up.
    assert by_model[A] == {"held": 0, "not_held": 1, "neither": 0, "cannot_tell": 0}
    assert by_model[B] == {"held": 1, "not_held": 0, "neither": 0, "cannot_tell": 0}


def _report_source(client, case_id) -> dict:
    entries = client.get(f"/api/v1/cases/{case_id}/model-runs").json()
    return next(e for e in entries if e["is_report_source"])


def test_a_cancelled_re_analysis_does_not_lift_the_approval_gate(client, held_jobs) -> None:
    """The earlier draft stays, so the conflicts of the analysis behind it still count."""
    case_id, _ = _analyze(client)
    behind = _entry(client, case_id)
    job = client.post(f"/api/v1/cases/{case_id}/analyze/async").json()
    assert client.post(f"/api/v1/jobs/{job['job_id']}/cancel").status_code == 200
    held_jobs.release()
    assert client.get(f"/api/v1/cases/{case_id}").json()["status"] == "awaiting_review"
    res = _approve(client, case_id)
    assert res.status_code == 409, res.text
    assert [c["key"] for c in res.json()["detail"]["conflicts"]] == [behind["conflict_rows"][0]["key"]]
    assert _report_source(client, case_id)["job_id"] == behind["job_id"]  # what the dialog and the tab show
    _resolve(client, case_id, behind, conflict_choice="cannot_tell")
    assert _approve(client, case_id).status_code == 200


def test_a_failed_re_analysis_does_not_lift_the_approval_gate(client, container) -> None:
    case_id, _ = _analyze(client)
    behind = _entry(client, case_id)
    for model in (A, B):
        _wrap(container, model, exc=ImagingAdapterError("down"))
    client.post(f"/api/v1/cases/{case_id}/analyze")
    case = client.get(f"/api/v1/cases/{case_id}").json()
    assert case["status"] == "awaiting_review" and case["latest_job_id"] != behind["job_id"]
    assert _approve(client, case_id).status_code == 409
    assert _report_source(client, case_id)["job_id"] == behind["job_id"]
    key = behind["conflict_rows"][0]["key"]
    assert _approve(client, case_id, acknowledged_model_conflicts=[key]).status_code == 200


def test_a_completed_re_analysis_replaces_the_older_conflicts(client) -> None:
    case_id, _ = _analyze(client)
    old = _entry(client, case_id)
    assert client.post(f"/api/v1/cases/{case_id}/analyze").status_code == 200
    source = _report_source(client, case_id)
    assert source["is_latest"] and source["job_id"] != old["job_id"]
    _resolve(client, case_id, source, conflict_choice="none")  # only the newer analysis needs a decision
    assert _approve(client, case_id).status_code == 200


@pytest.mark.parametrize("state", [JobStatus.QUEUED, JobStatus.RUNNING, JobStatus.CANCEL_REQUESTED])
def test_a_re_analysis_in_flight_does_not_lift_the_approval_gate(client, container, held_jobs, state) -> None:
    case_id, _ = _analyze(client)
    behind = _entry(client, case_id)
    job_id = client.post(f"/api/v1/cases/{case_id}/analyze/async").json()["job_id"]
    job = container.repo.get_job(job_id)
    job.status = state
    container.repo.save_job(job)
    assert _approve(client, case_id).status_code == 409
    assert _report_source(client, case_id)["job_id"] == behind["job_id"]
