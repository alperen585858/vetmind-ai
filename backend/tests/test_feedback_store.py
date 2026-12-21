"""Feedback / Audit Store (ISS-AUD-01) — training-signal events."""

from __future__ import annotations

from pathlib import Path
from typing import Any, cast

from tests.test_phase6_e2e_journey import _auth_client, _client, _demo_upload_confirm_analyze, _hdr, _token


def test_reject_writes_feedback_event(tmp_path: Path) -> None:
    # GET /feedback is admin-only; allow_insecure_demo gives the auth-off principal full access.
    client = _client(tmp_path, feedback_log_path=None, allow_insecure_demo=True)
    case_id = _demo_upload_confirm_analyze(client)
    res = client.post(
        f"/api/v1/cases/{case_id}/review",
        json={
            "reviewer_id": "expert-demo",
            "action": "reject",
            "comment": "Bulgu yanlış lateralite içeriyor.",
            "reason_codes": ["wrong_finding", "report_quality"],
        },
    )
    assert res.status_code == 200, res.text

    listed = client.get("/api/v1/feedback").json()
    assert listed["count"] >= 1
    event = next(e for e in listed["events"] if e["case_id"] == case_id)
    assert event["decision"] == "reject"
    assert "wrong_finding" in event["reason_codes"]
    assert event["model_ids"]
    assert event["finding_ids"]
    assert event["source_kind"] in {"mock", "real", "mixed", "synthetic"}
    assert "Bulgu yanlış" in (event["free_text"] or "")


def test_feedback_export_admin_only(tmp_path: Path) -> None:
    client = _auth_client(tmp_path, feedback_log_path=tmp_path / "feedback.jsonl")
    expert = _token(client, "expert@demo.local")
    admin = _token(client, "admin@demo.local")
    case_id = _demo_upload_confirm_analyze(client, headers=_hdr(expert))
    rev = client.post(
        f"/api/v1/cases/{case_id}/review",
        headers=_hdr(expert),
        json={
            "reviewer_id": "expert-demo",
            "action": "request_revision",
            "comment": "Eksik bulgu eklenmeli — en az on karakter.",
            "reason_codes": ["missing_finding"],
        },
    )
    assert rev.status_code == 200, rev.text

    denied = client.get("/api/v1/feedback", headers=_hdr(expert))
    assert denied.status_code == 403

    ok = client.get("/api/v1/feedback/export", headers=_hdr(admin))
    assert ok.status_code == 200, ok.text
    assert case_id in ok.text
    assert "missing_finding" in ok.text


def test_a_stored_comment_names_neither_the_patient_nor_the_owner(tmp_path: Path) -> None:
    """The event outlives the case (also a KVKK erasure), so names must not reach it."""
    client = _client(tmp_path, feedback_log_path=None, allow_insecure_demo=True)
    case_id = _demo_upload_confirm_analyze(client)
    container = cast(Any, client.app).state.container
    case = container.repo.get_case(case_id)
    case.patient_name, case.owner_contact_name = "Boncuk", "Elif Kaya"
    container.repo.save_case(case)
    comment = "Boncuk için sol taraf yazılmış, Elif Kaya aradı; lezyon sağda."
    res = client.post(
        f"/api/v1/cases/{case_id}/review",
        json={"reviewer_id": "expert-demo", "action": "reject", "comment": comment},
    )
    assert res.status_code == 200, res.text
    event = next(e for e in client.get("/api/v1/feedback").json()["events"] if e["case_id"] == case_id)
    assert "Boncuk" not in event["free_text"] and "Kaya" not in event["free_text"]
    assert "lezyon sağda" in event["free_text"]
    # The case itself keeps the specialist's words.
    assert container.repo.get_case(case_id).review_history[-1].comment == comment
