"""Radiologist verdicts on draft warnings (PUT report/warning-verdict, GET llm/warning-feedback)."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.llm.warning_feedback import CHECK_KINDS, summarize_verdicts, warning_kind
from tests.conftest import make_payload

SIDE = 'Consistency: impression says right ("Sağ lobda kitle [F1].") but the cited finding is on the left side — verify.'


def _analyzed_case(client: TestClient) -> tuple[str, list[str]]:
    case_id = client.post("/api/v1/cases", json=make_payload().model_dump(mode="json")).json()["case_id"]
    client.post(f"/api/v1/cases/{case_id}/analyze")
    report = client.get(f"/api/v1/cases/{case_id}/report").json()
    return case_id, report["validation_warnings"]


def test_a_verdict_is_stored_replaced_and_cleared(client: TestClient) -> None:
    case_id, warnings = _analyzed_case(client)
    assert warnings
    url = f"/api/v1/cases/{case_id}/report/warning-verdict"
    first = client.put(url, json={"warning": warnings[0], "verdict": "wrong"})
    assert first.status_code == 200, first.text
    assert [(v["warning"], v["verdict"]) for v in first.json()["warning_verdicts"]] == [(warnings[0], "wrong")]
    again = client.put(url, json={"warning": warnings[0], "verdict": "useful"}).json()
    assert [v["verdict"] for v in again["warning_verdicts"]] == ["useful"]  # one verdict per warning
    cleared = client.put(url, json={"warning": warnings[0], "verdict": None}).json()
    assert cleared["warning_verdicts"] == []
    # the report text never changes
    assert cleared["impression"] == first.json()["impression"]


def test_a_warning_the_draft_does_not_have_is_refused(client: TestClient) -> None:
    case_id, _ = _analyzed_case(client)
    r = client.put(f"/api/v1/cases/{case_id}/report/warning-verdict", json={"warning": SIDE, "verdict": "wrong"})
    assert r.status_code == 422


def test_warning_text_maps_to_its_check() -> None:
    assert warning_kind(SIDE) == "side"
    assert warning_kind("Consistency: findings names level L4–L5 (\"x\") that no finding reports (findings: T13-L1)") == "level"
    assert warning_kind("Grounding: 2 uncited statement(s) in findings: a; b.") == "uncited"
    assert warning_kind("Yapısal doğrulama klinik doğruluğu kanıtlamaz.") is None
    assert len(set(CHECK_KINDS)) == len(CHECK_KINDS)


def test_summary_gives_a_false_alarm_rate_per_check(client: TestClient, container) -> None:  # noqa: ANN001
    case_id, _ = _analyzed_case(client)
    case = container.repo.get_case(case_id)
    case.draft_report.validation_warnings += [SIDE, SIDE.replace("Sağ lobda", "Sağda")]
    container.repo.save_case(case)
    url = f"/api/v1/cases/{case_id}/report/warning-verdict"
    client.put(url, json={"warning": SIDE, "verdict": "wrong"})
    summary = client.get("/api/v1/llm/warning-feedback", headers={"X-VetMind-Demo-Role": "admin"}).json()
    side = next(c for c in summary["checks"] if c["check"] == "side")
    assert side == {"check": "side", "shown": 2, "wrong": 1, "useful": 0, "wrong_rate": 1.0, "minor": False}
    assert summarize_verdicts([])["checks"] == []


def test_saving_a_draft_refreshes_only_the_text_warnings(client: TestClient, container) -> None:  # noqa: ANN001
    case_id, _ = _analyzed_case(client)
    case = container.repo.get_case(case_id)
    case.draft_report.generation.prompt_version = "test"  # an LLM draft: the grounding checks apply
    note = "Verification: model note that does not come from the text."
    case.draft_report.validation_warnings.append(note)
    container.repo.save_case(case)

    url = f"/api/v1/cases/{case_id}/report/draft"
    resp = client.put(url, json={"editor_id": "expert-1", "impression": "Kesin tanı menenjiyomdur."})
    assert resp.status_code == 200, resp.text
    added = resp.json()["validation_warnings"]
    assert any("menenjiyomdur" in w for w in added)  # the new overclaim shows up on save
    assert note in added  # not a text check: kept as it was

    fixed = client.put(url, json={"editor_id": "expert-1", "impression": "Menenjiyom olasıdır."}).json()
    assert not any("menenjiyomdur" in w for w in fixed["validation_warnings"])  # gone with the fix
    assert note in fixed["validation_warnings"]


def test_an_admin_can_demote_a_noisy_check_to_minor(client: TestClient) -> None:
    admin = {"X-VetMind-Demo-Role": "admin"}
    assert client.get("/api/v1/llm/warning-checks").json()["minor"] == []
    r = client.put("/api/v1/llm/warning-checks/size", json={"minor": True}, headers=admin)
    assert r.status_code == 200 and r.json()["minor"] == ["size"]
    assert client.get("/api/v1/llm/warning-checks").json()["minor"] == ["size"]  # every user's card reads it
    summary = client.get("/api/v1/llm/warning-feedback", headers=admin).json()
    assert summary["minor"] == ["size"]
    assert {"check": "size", "shown": 0, "wrong": 0, "useful": 0, "wrong_rate": None, "minor": True} in summary["checks"]
    assert client.put("/api/v1/llm/warning-checks/size", json={"minor": False}, headers=admin).json()["minor"] == []
    assert client.put("/api/v1/llm/warning-checks/nope", json={"minor": True}, headers=admin).status_code == 404
    assert client.put("/api/v1/llm/warning-checks/size", json={"minor": True}).status_code == 403  # not admin
