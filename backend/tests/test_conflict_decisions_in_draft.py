"""A radiologist's model-conflict decision reaches the rewritten draft; the stored findings stay."""

from __future__ import annotations

from app.services.model_decisions import decided_findings_view
from tests.test_model_conflict_decisions import _entry, _resolve
from tests.test_model_runs import A, B, _analyze


def _view(container, case_id):
    case = container.repo.get_case(case_id)
    runs = container.repo.list_model_runs(case_id)[case.latest_job_id]
    return case, decided_findings_view(
        case.structured_findings, runs, container.repo.list_model_decisions(case_id), case.latest_job_id
    )


def _models(findings) -> set[str]:
    return {f.source_model for f in findings.findings}


def test_without_a_decision_the_writer_sees_everything(client, container) -> None:
    case_id, _ = _analyze(client)
    case, view = _view(container, case_id)
    assert view.applied == ()
    assert view.findings == case.structured_findings


def test_one_model_held_drops_the_other_reading_and_the_conflict(client, container) -> None:
    case_id, _ = _analyze(client)
    _resolve(client, case_id, _entry(client, case_id), conflict_choice="model", right_model_id=A)
    case, view = _view(container, case_id)
    assert len(view.applied) == 1
    assert _models(view.findings) == {A}
    assert view.findings.potential_conflicts == []
    # Only the writer's copy changes: the stored record keeps both models and the conflict.
    stored = container.repo.get_case(case_id).structured_findings
    assert _models(stored) == {A, B} and stored.potential_conflicts


def test_neither_held_drops_both_readings(client, container) -> None:
    # In this demo each model has one finding, and the two conflict: neither is left for the writer.
    case_id, _ = _analyze(client)
    _resolve(client, case_id, _entry(client, case_id), conflict_choice="none")
    _, view = _view(container, case_id)
    assert len(view.applied) == 1
    assert view.findings.findings == [] and view.findings.potential_conflicts == []


def test_cannot_tell_and_withdrawn_keep_the_hedge(client, container) -> None:
    case_id, _ = _analyze(client)
    entry = _entry(client, case_id)
    _resolve(client, case_id, entry, conflict_choice="cannot_tell")
    case, view = _view(container, case_id)
    assert view.applied == () and view.findings == case.structured_findings
    _resolve(client, case_id, entry, conflict_choice="model", right_model_id=B)
    _resolve(client, case_id, entry, withdraw=True)
    case, view = _view(container, case_id)
    assert view.applied == () and view.findings == case.structured_findings


def test_a_decision_on_another_analysis_is_not_applied(client, container) -> None:
    case_id, _ = _analyze(client)
    _resolve(client, case_id, _entry(client, case_id), conflict_choice="model", right_model_id=A)
    assert client.post(f"/api/v1/cases/{case_id}/analyze").status_code == 200
    case, view = _view(container, case_id)
    assert view.applied == () and view.findings == case.structured_findings


def test_a_changed_decision_counts_not_the_first(client, container) -> None:
    case_id, _ = _analyze(client)
    entry = _entry(client, case_id)
    _resolve(client, case_id, entry, conflict_choice="model", right_model_id=A)
    _resolve(client, case_id, entry, conflict_choice="model", right_model_id=B)
    _, view = _view(container, case_id)
    assert _models(view.findings) == {B}
