"""A "shared with the owner" mark pressed by mistake can be taken back within a day."""

from __future__ import annotations

from datetime import timedelta

from fastapi.testclient import TestClient

from app.clock import utcnow
from tests.test_phase12_reporting import _analyze_to_review


def _approved_and_shared(client: TestClient) -> str:
    case_id = _analyze_to_review(client)
    approved = client.post(
        f"/api/v1/cases/{case_id}/review",
        json={"reviewer_id": "expert-demo", "action": "approve", "comment": "ok"},
    )
    assert approved.status_code == 200, approved.text
    assert client.post(f"/api/v1/cases/{case_id}/report/deliver").json()["report_delivered_at"]
    return case_id


def test_the_shared_mark_is_taken_back_and_the_report_is_unchanged(client: TestClient) -> None:
    case_id = _approved_and_shared(client)
    before = client.get(f"/api/v1/cases/{case_id}").json()["draft_report"]
    undone = client.delete(f"/api/v1/cases/{case_id}/report/deliver")
    assert undone.status_code == 200, undone.text
    body = undone.json()
    assert body["report_delivered_at"] is None
    assert body["draft_report"] == before
    assert any(a["kind"] == "report_delivered_undone" for a in body["activity"])
    # It can be marked shared again.
    assert client.post(f"/api/v1/cases/{case_id}/report/deliver").json()["report_delivered_at"]


def test_after_a_day_the_shared_mark_stays(client: TestClient) -> None:
    case_id = _approved_and_shared(client)
    container = client.app.state.container  # type: ignore[attr-defined]
    case = container.repo.get_case(case_id)
    case.report_delivered_at = utcnow() - timedelta(hours=25)
    container.repo.save_case(case)
    res = client.delete(f"/api/v1/cases/{case_id}/report/deliver")
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "delivery_undo_expired"
