"""#78 — clinics cancel drafts (kept, audited); only admins delete permanently."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.container import AppContainer
from app.main import create_app
from app.schemas.enums import CaseLifecycleStatus
from app.services.repository import InMemoryCaseRepository
from app.settings import Settings


def _client(tmp_path: Path) -> TestClient:
    settings = Settings(
        storage_backend="memory",
        sqlite_path=tmp_path / "unused.sqlite3",
        quarantine_root=tmp_path / "q",
        auth_enabled=True,
        auth_api_key="test-api-key",
        jwt_secret="test-secret-case-delete",
        tenant_isolation=True,
        async_analyze_delay_ms=0,
    )
    return TestClient(create_app(AppContainer(repo=InMemoryCaseRepository(), settings=settings)))


def _token(client: TestClient, email: str) -> str:
    res = client.post("/api/v1/auth/login", json={"email": email, "password": "demo1234"})
    assert res.status_code == 200, res.text
    return res.json()["access_token"]


def _hdr(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _new_case(client: TestClient, token: str, name: str) -> str:
    created = client.post(
        "/api/v1/cases",
        json={"patient_name": name, "species": "canine", "breed": "Mix", "modality": "MR", "anatomical_region": "BRAIN"},
        headers=_hdr(token),
    )
    assert created.status_code == 201, created.text
    return created.json()["case_id"]


def test_vet_cancels_draft_with_reason_and_record_is_kept(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _token(client, "vet@demo.local")
    case_id = _new_case(client, vet, "Yanlis")

    assert client.post(f"/api/v1/cases/{case_id}/cancel", json={"reason": ""}, headers=_hdr(vet)).status_code == 422
    res = client.post(f"/api/v1/cases/{case_id}/cancel", json={"reason": "Çift açılmış vaka"}, headers=_hdr(vet))
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["status"] == "cancelled"
    assert body["cancel_reason"] == "Çift açılmış vaka"
    assert body["cancelled_by"] == "vet@demo.local" and body["cancelled_at"]
    assert any(a["kind"] == "case_cancelled" for a in body["activity"])

    container = client.app.state.container  # type: ignore[attr-defined]
    assert container.repo.get_case(case_id) is not None  # not deleted
    events = [e for e in container.audit.list_events(limit=50) if e["event_type"] == "case.cancel"]
    assert events and events[0]["actor"] == "vet@demo.local"
    # Cancelled drafts cannot be analysed and stay off the worklist by default.
    assert client.post(f"/api/v1/cases/{case_id}/analyze", headers=_hdr(vet)).status_code == 409
    worklist = client.get("/api/v1/cases/worklist", headers=_hdr(vet))
    if worklist.status_code == 200:
        assert case_id not in {r["case_id"] for r in worklist.json()}


def test_case_a_specialist_started_cannot_be_cancelled_or_deleted(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _token(client, "vet@demo.local")
    expert = _token(client, "expert@demo.local")
    case_id = _new_case(client, vet, "Incelemede")
    assert client.post(f"/api/v1/cases/{case_id}/analyze", headers=_hdr(vet)).status_code == 200
    container = client.app.state.container  # type: ignore[attr-defined]
    assert container.repo.get_case(case_id).status == CaseLifecycleStatus.AWAITING_REVIEW
    saved = client.put(f"/api/v1/cases/{case_id}/report/draft", json={"findings": "Uzman metni", "editor_id": "expert@demo.local"}, headers=_hdr(expert))
    assert saved.status_code == 200, saved.text
    assert container.repo.get_case(case_id).review_started_at is not None

    res = client.post(f"/api/v1/cases/{case_id}/cancel", json={"reason": "Vazgeçtim"}, headers=_hdr(vet))
    assert res.status_code == 409
    assert client.delete(f"/api/v1/cases/{case_id}?reason=deneme", headers=_hdr(vet)).status_code == 403
    assert container.repo.get_case(case_id) is not None


def test_vet_withdraws_a_sent_case_no_specialist_started_and_the_specialist_is_told(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _token(client, "vet@demo.local")
    expert = _token(client, "expert@demo.local")
    case_id = _new_case(client, vet, "Cift")
    assert client.post(f"/api/v1/cases/{case_id}/analyze", headers=_hdr(vet)).status_code == 200
    container = client.app.state.container  # type: ignore[attr-defined]
    case = container.repo.get_case(case_id)
    assert case.status == CaseLifecycleStatus.AWAITING_REVIEW and case.review_started_at is None
    case.assigned_reviewer_id = "expert@demo.local"
    container.repo.save_case(case)

    # The specialist and another clinic cannot withdraw it.
    assert client.post(f"/api/v1/cases/{case_id}/cancel", json={"reason": "x yok"}, headers=_hdr(expert)).status_code == 403
    res = client.post(f"/api/v1/cases/{case_id}/cancel", json={"reason": "Çift gönderilmiş vaka"}, headers=_hdr(vet))
    assert res.status_code == 200, res.text
    assert res.json()["status"] == "cancelled"
    worklist = client.get("/api/v1/cases/worklist", headers=_hdr(expert))
    if worklist.status_code == 200:
        assert case_id not in {r["case_id"] for r in worklist.json()}
    told = client.get("/api/v1/notifications", headers=_hdr(expert)).json()
    items = told["items"] if isinstance(told, dict) else told
    assert any(n["kind"] == "case_withdrawn" and n.get("case_id") == case_id for n in items)


def test_a_withdrawn_case_cannot_be_saved_or_approved_by_the_specialist(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _token(client, "vet@demo.local")
    expert = _token(client, "expert@demo.local")
    case_id = _new_case(client, vet, "Geri")
    assert client.post(f"/api/v1/cases/{case_id}/analyze", headers=_hdr(vet)).status_code == 200
    assert client.post(f"/api/v1/cases/{case_id}/cancel", json={"reason": "Çift vaka"}, headers=_hdr(vet)).status_code == 200

    saved = client.put(
        f"/api/v1/cases/{case_id}/report/draft",
        json={"findings": "Uzman metni", "editor_id": "expert@demo.local"},
        headers=_hdr(expert),
    )
    assert saved.status_code == 409 and saved.json()["detail"]["code"] == "case_cancelled"
    review = client.post(
        f"/api/v1/cases/{case_id}/review",
        json={"reviewer_id": "expert@demo.local", "action": "approve", "comment": "ok"},
        headers=_hdr(expert),
    )
    assert review.status_code == 409 and review.json()["detail"]["code"] == "case_cancelled"
    container = client.app.state.container  # type: ignore[attr-defined]
    assert container.repo.get_case(case_id).status == CaseLifecycleStatus.CANCELLED
    # Nobody waits for it any more, and nobody can be asked to read it.
    assert container.repo.get_case(case_id).review_due_at is None
    assigned = client.patch(
        f"/api/v1/cases/{case_id}/assignment",
        json={"assigned_reviewer_id": "expert@demo.local"},
        headers=_hdr(_token(client, "admin@demo.local")),
    )
    assert assigned.status_code == 409 and assigned.json()["detail"]["code"] == "case_cancelled"


def test_a_draft_save_that_read_the_case_before_the_withdrawal_does_not_undo_it(tmp_path: Path) -> None:
    """The specialist's page read the case, then the vet withdrew it, then the save arrives."""
    from app.schemas.case import ReportDraftUpdate

    client = _client(tmp_path)
    vet = _token(client, "vet@demo.local")
    case_id = _new_case(client, vet, "Yaris")
    assert client.post(f"/api/v1/cases/{case_id}/analyze", headers=_hdr(vet)).status_code == 200
    container = client.app.state.container  # type: ignore[attr-defined]
    stale = container.repo.get_case(case_id).model_copy(deep=True)
    assert client.post(f"/api/v1/cases/{case_id}/cancel", json={"reason": "Çift vaka"}, headers=_hdr(vet)).status_code == 200

    reports = container.cases.reports
    reports.get_case = lambda *_a, **_k: stale.model_copy(deep=True)  # the copy read before the withdrawal
    import pytest
    from fastapi import HTTPException

    with pytest.raises(HTTPException) as err:
        reports.save_draft_report(case_id, ReportDraftUpdate(findings="Uzman metni", editor_id="expert@demo.local"))
    assert err.value.detail["code"] == "case_cancelled"
    assert container.repo.get_case(case_id).status == CaseLifecycleStatus.CANCELLED


def test_a_case_a_specialist_edited_before_the_marker_existed_cannot_be_withdrawn(tmp_path: Path) -> None:
    """Old stored case: review_started_at is empty, but the draft was edited after the AI made it."""
    from datetime import timedelta

    client = _client(tmp_path)
    vet = _token(client, "vet@demo.local")
    case_id = _new_case(client, vet, "Eski")
    assert client.post(f"/api/v1/cases/{case_id}/analyze", headers=_hdr(vet)).status_code == 200
    container = client.app.state.container  # type: ignore[attr-defined]
    case = container.repo.get_case(case_id)
    assert case.review_started_at is None and case.draft_report.updated_at == case.draft_report.created_at
    case.draft_report.updated_at = case.draft_report.created_at + timedelta(minutes=5)
    container.repo.save_case(case)
    res = client.post(f"/api/v1/cases/{case_id}/cancel", json={"reason": "Vazgeçtim"}, headers=_hdr(vet))
    assert res.status_code == 409
    assert container.repo.get_case(case_id).status == CaseLifecycleStatus.AWAITING_REVIEW


def test_a_specialist_verdict_on_a_warning_also_ends_the_withdrawal_window(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _token(client, "vet@demo.local")
    expert = _token(client, "expert@demo.local")
    case_id = _new_case(client, vet, "Uyari")
    assert client.post(f"/api/v1/cases/{case_id}/analyze", headers=_hdr(vet)).status_code == 200
    container = client.app.state.container  # type: ignore[attr-defined]
    case = container.repo.get_case(case_id)
    case.draft_report.validation_warnings = [*case.draft_report.validation_warnings, "Sentetik uyarı"]
    container.repo.save_case(case)
    res = client.put(
        f"/api/v1/cases/{case_id}/report/warning-verdict",
        json={"warning": "Sentetik uyarı", "verdict": "wrong"},
        headers=_hdr(expert),
    )
    assert res.status_code == 200, res.text
    assert container.repo.get_case(case_id).review_started_at is not None
    assert client.post(f"/api/v1/cases/{case_id}/cancel", json={"reason": "Vazgeçtim"}, headers=_hdr(vet)).status_code == 409


def test_a_refused_specialist_call_does_not_end_the_withdrawal_window(tmp_path: Path) -> None:
    """A verdict on an unknown warning or figures without a draft are refused and change nothing."""
    client = _client(tmp_path)
    vet = _token(client, "vet@demo.local")
    expert = _token(client, "expert@demo.local")
    case_id = _new_case(client, vet, "Reddedilen")
    assert client.post(f"/api/v1/cases/{case_id}/analyze", headers=_hdr(vet)).status_code == 200
    container = client.app.state.container  # type: ignore[attr-defined]
    res = client.put(
        f"/api/v1/cases/{case_id}/report/warning-verdict",
        json={"warning": "Böyle bir uyarı yok", "verdict": "wrong"},
        headers=_hdr(expert),
    )
    assert res.status_code == 422, res.text
    assert container.repo.get_case(case_id).review_started_at is None
    case = container.repo.get_case(case_id)
    case.draft_report = None
    container.repo.save_case(case)
    res = client.put(f"/api/v1/cases/{case_id}/report/figures", json={"figures": []}, headers=_hdr(expert))
    assert res.status_code in (409, 422), res.text
    assert container.repo.get_case(case_id).review_started_at is None


def test_evidence_review_by_the_specialist_ends_the_withdrawal_window(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _token(client, "vet@demo.local")
    expert = _token(client, "expert@demo.local")
    case_id = _new_case(client, vet, "Kanit")
    assert client.post(f"/api/v1/cases/{case_id}/analyze", headers=_hdr(vet)).status_code == 200
    container = client.app.state.container  # type: ignore[attr-defined]
    findings = container.repo.get_case(case_id).structured_findings
    evidence_id = next(e.evidence_id for f in findings.findings for e in f.evidence_references)
    res = client.post(
        f"/api/v1/cases/{case_id}/evidence/{evidence_id}/review", json={"action": "reject"}, headers=_hdr(expert)
    )
    assert res.status_code == 200, res.text
    assert container.repo.get_case(case_id).review_started_at is not None
    assert client.post(f"/api/v1/cases/{case_id}/cancel", json={"reason": "Vazgeçtim"}, headers=_hdr(vet)).status_code == 409


@pytest.mark.parametrize("trace", ["review_history", "second_version", "reviewed_by", "manual_init", "evidence_history"])
def test_an_old_case_with_any_specialist_trace_cannot_be_withdrawn(tmp_path: Path, trace: str) -> None:
    """Stored before review_started_at existed: what the specialist left behind decides."""
    from app.schemas.case import ReviewFeedback
    from app.schemas.enums import ReviewAction

    client = _client(tmp_path)
    vet = _token(client, "vet@demo.local")
    case_id = _new_case(client, vet, "Iz")
    assert client.post(f"/api/v1/cases/{case_id}/analyze", headers=_hdr(vet)).status_code == 200
    container = client.app.state.container  # type: ignore[attr-defined]
    case = container.repo.get_case(case_id)
    assert case.review_started_at is None and len(case.report_versions) == 1
    if trace == "review_history":
        case.review_history = [ReviewFeedback(reviewer_id="expert@demo.local", action=ReviewAction.REQUEST_REVISION)]
    elif trace == "second_version":
        case.report_versions = [*case.report_versions, case.report_versions[0].model_copy(update={"version": 2})]
    elif trace == "reviewed_by":
        case.draft_report.reviewed_by = "expert@demo.local"
    elif trace == "manual_init":
        case.draft_report.revision_notes = "manual-init"
    else:
        from app.services.activity import append_activity

        append_activity(case, kind="evidence_reject", actor_subject="expert@demo.local", detail="ev-1")
    container.repo.save_case(case)
    res = client.post(f"/api/v1/cases/{case_id}/cancel", json={"reason": "Vazgeçtim"}, headers=_hdr(vet))
    assert res.status_code == 409, trace
    assert container.repo.get_case(case_id).status == CaseLifecycleStatus.AWAITING_REVIEW


def test_another_clinic_cannot_withdraw_a_sent_case(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _token(client, "vet@demo.local")
    case_id = _new_case(client, vet, "Yabanci")
    assert client.post(f"/api/v1/cases/{case_id}/analyze", headers=_hdr(vet)).status_code == 200
    container = client.app.state.container  # type: ignore[attr-defined]
    case = container.repo.get_case(case_id)
    case.clinic_id = "another-clinic"
    case.owner_subject = "another-vet"
    container.repo.save_case(case)
    res = client.post(f"/api/v1/cases/{case_id}/cancel", json={"reason": "Başka klinik"}, headers=_hdr(vet))
    assert res.status_code == 404
    assert container.repo.get_case(case_id).status == CaseLifecycleStatus.AWAITING_REVIEW


def test_only_admin_deletes_permanently_with_reason(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _token(client, "vet@demo.local")
    expert = _token(client, "expert@demo.local")
    admin = _token(client, "admin@demo.local")
    case_id = _new_case(client, vet, "KVKK")

    assert client.delete(f"/api/v1/cases/{case_id}?reason=KVKK", headers=_hdr(vet)).status_code == 403
    assert client.delete(f"/api/v1/cases/{case_id}?reason=KVKK", headers=_hdr(expert)).status_code == 403
    assert client.delete(f"/api/v1/cases/{case_id}", headers=_hdr(admin)).status_code == 422
    assert client.delete(f"/api/v1/cases/{case_id}?reason=KVKK silme talebi", headers=_hdr(admin)).status_code == 204
    container = client.app.state.container  # type: ignore[attr-defined]
    assert container.repo.get_case(case_id) is None
    events = [e for e in container.audit.list_events(limit=50) if e["event_type"] == "case.delete"]
    assert events and events[0]["detail"] == "KVKK silme talebi"


def test_expert_hides_case_from_own_list_only(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _token(client, "vet@demo.local")
    expert = _token(client, "expert@demo.local")
    case_id = _new_case(client, vet, "Gizlenecek")
    container = client.app.state.container  # type: ignore[attr-defined]
    case = container.repo.get_case(case_id)
    case.status = CaseLifecycleStatus.APPROVED
    container.repo.save_case(case)

    assert client.post(f"/api/v1/cases/{case_id}/hide", headers=_hdr(expert)).status_code == 204
    assert container.repo.get_case(case_id) is not None
    expert_ids = {r["case_id"] for r in client.get("/api/v1/cases", headers=_hdr(expert)).json()}
    vet_ids = {r["case_id"] for r in client.get("/api/v1/cases", headers=_hdr(vet)).json()}
    assert case_id not in expert_ids
    assert case_id in vet_ids
