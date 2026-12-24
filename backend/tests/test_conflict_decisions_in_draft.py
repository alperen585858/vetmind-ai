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


NOTE = "Lütfen bulguları kısaltın ve sonucu netleştirin."


def _rewrite(client, case_id) -> dict:
    res = client.post(f"/api/v1/cases/{case_id}/report/regenerate", json={"reviewer_id": "expert-demo", "note": NOTE})
    assert res.status_code == 200, res.text
    return res.json()


def _draft_text(case: dict) -> str:
    r = case["draft_report"]
    return " ".join((r[s] or {}).get("text", "") for s in ("technique", "findings", "impression", "recommendations"))


def _description(case: dict, model: str) -> str:
    return next(f["description"] for f in case["structured_findings"]["findings"] if f["source_model"] == model)


def test_a_rewrite_states_the_reading_the_radiologist_kept(client) -> None:
    case_id, _ = _analyze(client)
    before = _rewrite(client, case_id)
    held, ruled_out = _description(before, A), _description(before, B)
    assert held in _draft_text(before) and ruled_out in _draft_text(before)  # undecided: both are there

    _resolve(client, case_id, _entry(client, case_id), conflict_choice="model", right_model_id=A)
    after = _rewrite(client, case_id)
    assert held in _draft_text(after)
    assert ruled_out not in _draft_text(after)
    assert "model çelişkisi kararı uygulandı" in after["draft_report"]["revision_notes"]
    # The stored analysis is unchanged: both readings and the conflict stay on record.
    assert {f["source_model"] for f in after["structured_findings"]["findings"]} == {A, B}
    assert after["structured_findings"]["potential_conflicts"]


def test_a_rewrite_with_cannot_tell_keeps_both_readings(client) -> None:
    case_id, _ = _analyze(client)
    _resolve(client, case_id, _entry(client, case_id), conflict_choice="cannot_tell")
    after = _rewrite(client, case_id)
    assert _description(after, A) in _draft_text(after) and _description(after, B) in _draft_text(after)


def test_the_writer_gets_the_kept_reading_and_is_told_which_one_to_drop(client) -> None:
    from app.llm.chat_providers import OpenAICompatibleProvider
    from tests.test_llm_chat_providers import _sequence_transport

    case_id, _ = _analyze(client)
    case = client.get(f"/api/v1/cases/{case_id}").json()
    ruled_out = _description(case, B)
    _resolve(client, case_id, _entry(client, case_id), conflict_choice="model", right_model_id=A)
    calls: list = []
    body = {
        "technique": "Köpek, beyin MR incelemesi.",
        "findings": "Olfaktör bulbus yakınında şüpheli kitle etkisi [F1].",
        "impression": "Kitle etkisi şüphesi; uzman değerlendirmesi gerekir [F1].",
        "recommendations": "Uzman radyolog incelemesi gereklidir.",
    }
    client.app.state.container.llm.set_provider(OpenAICompatibleProvider(
        model_id="m", api_key="k", prompt_version="vetmind-report-v3", transport=_sequence_transport(body, calls=calls),
    ))
    _rewrite(client, case_id)
    user = calls[0]["messages"][1]["content"]
    assert "hangi okumanın geçerli olduğuna karar verdi" in user  # the writer knows it was the radiologist
    assert "POTENTIAL CONFLICTS" not in user  # no conflict left to hedge
    # The ruled-out reading is only named as one to drop, and in the old draft being rewritten;
    # it is not among the findings the writer is given.
    note = user.find("Radyoloğun reddettiği")
    previous = user.find("PREVIOUS DRAFT")
    assert note >= 0 and previous >= 0
    at, seen = 0, []
    while (i := user.find(ruled_out, at)) >= 0:
        seen.append(i)
        at = i + 1
    assert seen and all(note < i < note + 1500 or i > previous for i in seen)
    assert any(note < i < note + 1500 for i in seen)


def test_after_a_decision_the_old_draft_cites_the_kept_finding_by_its_new_number(client) -> None:
    from app.llm.chat_providers import OpenAICompatibleProvider
    from tests.test_llm_chat_providers import _sequence_transport

    case_id, _ = _analyze(client)
    findings = client.get(f"/api/v1/cases/{case_id}").json()["structured_findings"]["findings"]
    assert len(findings) == 2
    calls: list = []
    body = {
        "technique": "Köpek, beyin MR incelemesi.",
        "findings": "- Birinci okuma olası [F1].\n- İkinci okuma olası [F2].",
        "impression": "İki okuma birlikte değerlendirilmelidir [F1, F2].",
        "recommendations": "Uzman radyolog incelemesi gereklidir.",
    }
    client.app.state.container.llm.set_provider(OpenAICompatibleProvider(
        model_id="m", api_key="k", prompt_version="vetmind-report-v3",
        transport=_sequence_transport(*[body] * 6, calls=calls),
    ))
    _rewrite(client, case_id)
    # The second finding's reading holds: the first one goes, and the second becomes F1.
    _resolve(client, case_id, _entry(client, case_id), conflict_choice="model", right_model_id=findings[1]["source_model"])
    calls.clear()
    _rewrite(client, case_id)
    old_draft = calls[0]["messages"][1]["content"].split("PREVIOUS DRAFT", 1)[1]
    assert "İkinci okuma olası [F1]" in old_draft
    assert "Birinci okuma olası." in old_draft  # its finding was ruled out: no number left to misread
