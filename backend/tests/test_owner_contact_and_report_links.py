"""Single-use report view links (legacy owner links stay revocable after the B2B switch)."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.container import AppContainer
from app.main import create_app
from app.services.report_view_tokens import (
    InMemoryReportViewTokenStore,
    ReportViewRecord,
    ReportViewTokenError,
    ReportViewTokenService,
    _hash,
)
from app.services.repository import InMemoryCaseRepository
from app.settings import Settings


def _client(tmp_path: Path, *, smtp_host: str | None = None) -> TestClient:
    settings = Settings(
        storage_backend="memory",
        sqlite_path=Path("unused.sqlite3"),
        quarantine_root=tmp_path / "q",
        auth_enabled=True,
        auth_api_key="test-api-key",
        jwt_secret="test-secret-owner-contact",
        tenant_isolation=True,
        async_analyze_delay_ms=0,
        smtp_host=smtp_host,
        public_base_url="http://localhost:5173",
        report_view_token_ttl_seconds=3600,
    )
    return TestClient(create_app(AppContainer(repo=InMemoryCaseRepository(), settings=settings)))


def _token(client: TestClient, email: str) -> str:
    res = client.post("/api/v1/auth/login", json={"email": email, "password": "demo1234"})
    assert res.status_code == 200, res.text
    return res.json()["access_token"]


def _hdr(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _case_body(**overrides):
    body = {
        "patient_name": "Pax",
        "species": "canine",
        "breed": "Golden",
        "modality": "MR",
        "anatomical_region": "BRAIN",
        "clinical_history": "Synthetic demo",
        "owner_name": "Ayşe Yılmaz",
        "owner_email": "guest-owner@example.com",
        "owner_email_consent": True,
    }
    body.update(overrides)
    return body


def test_report_view_token_consume_revoke_expire() -> None:
    store = InMemoryReportViewTokenStore()
    svc = ReportViewTokenService(store, ttl_seconds=60)
    raw = svc.issue(case_id="case-1", report_version=1)
    peeked = svc.peek(raw)
    assert peeked.case_id == "case-1"
    consumed = svc.consume(raw)
    assert consumed.case_id == "case-1"
    try:
        svc.consume(raw)
        raise AssertionError("expected used")
    except ReportViewTokenError as exc:
        assert exc.reason == "used"

    raw2 = svc.issue(case_id="case-1", report_version=1)
    n = svc.revoke_case("case-1")
    assert n >= 1
    try:
        svc.consume(raw2)
        raise AssertionError("expected revoked")
    except ReportViewTokenError as exc:
        assert exc.reason == "revoked"

    # Expired (ttl floor is 60s; write a past-dated record directly).
    raw3 = "expired-token-raw-value-xxxxxxxx"
    store.save(
        ReportViewRecord(
            token_hash=_hash(raw3),
            case_id="case-2",
            report_version=1,
            created_at=1.0,
            expires_at=2.0,
        )
    )
    try:
        svc.consume(raw3)
        raise AssertionError("expected expired")
    except ReportViewTokenError as exc:
        assert exc.reason == "expired"


def test_public_report_view_and_revoke_endpoint(tmp_path: Path) -> None:
    client = _client(tmp_path, smtp_host="smtp.example.com")
    vet = _token(client, "vet@demo.local")
    expert = _token(client, "expert@demo.local")

    created = client.post(
        "/api/v1/cases",
        json=_case_body(owner_email="guest-only@example.com", pet_owner_subject=None),
        headers=_hdr(vet),
    )
    case_id = created.json()["case_id"]
    analyze = client.post(f"/api/v1/cases/{case_id}/analyze", headers=_hdr(vet))
    assert analyze.status_code == 200, analyze.text
    review = client.post(
        f"/api/v1/cases/{case_id}/review",
        json={
            "reviewer_id": "expert@demo.local",
            "action": "approve",
            "edited_technique": "Teknik",
            "edited_findings": "Bulgular",
            "edited_impression": "Yorum",
            "edited_recommendations": "Öneri",
        },
        headers=_hdr(expert),
    )
    assert review.status_code == 200, review.text

    container = client.app.state.container  # type: ignore[attr-defined]
    raw = container.report_view_tokens.issue(case_id=case_id, report_version=1)

    # #84: checking the link returns no report content and does not count as a view.
    status_res = client.post("/api/v1/public/report-link", json={"token": raw})
    assert status_res.status_code == 200, status_res.text
    assert status_res.json()["report_version"] == 1
    assert "findings" not in status_res.json()
    views = lambda: [e for e in container.audit.list_events(limit=200) if e["event_type"] == "report_link.view"]  # noqa: E731
    assert views() == []

    # The report can be opened again (refresh / second click) until expiry or revoke.
    for _ in range(3):
        ok = client.post("/api/v1/public/report-view", json={"token": raw})
        assert ok.status_code == 200, ok.text
        assert ok.json()["patient_name"] == "Pax"
    assert len(views()) == 3

    raw2 = container.report_view_tokens.issue(case_id=case_id, report_version=1)
    revoked = client.post(f"/api/v1/cases/{case_id}/report-view-links/revoke", headers=_hdr(vet))
    assert revoked.status_code == 200, revoked.text
    gone = client.post("/api/v1/public/report-view", json={"token": raw2})
    assert gone.status_code == 410
    assert gone.json()["detail"]["code"] == "report_link_revoked"
    assert client.post("/api/v1/public/report-link", json={"token": raw2}).status_code == 410


def test_expired_link_is_refused(tmp_path: Path) -> None:
    client = _client(tmp_path)
    container = client.app.state.container  # type: ignore[attr-defined]
    raw = container.report_view_tokens.issue(case_id="case-x", report_version=1)
    rec = container.report_view_tokens._store.get(_hash(raw))  # noqa: SLF001
    container.report_view_tokens._store.save(ReportViewRecord(**{**rec.__dict__, "expires_at": 0.0}))  # noqa: SLF001
    res = client.post("/api/v1/public/report-view", json={"token": raw})
    assert res.status_code == 410
    assert res.json()["detail"]["code"] == "report_link_expired"
    assert client.post("/api/v1/public/report-link", json={"token": raw}).status_code == 410


def _approved_case(client: TestClient, vet: str, expert: str) -> str:
    case_id = client.post("/api/v1/cases", json=_case_body(), headers=_hdr(vet)).json()["case_id"]
    assert client.post(f"/api/v1/cases/{case_id}/analyze", headers=_hdr(vet)).status_code == 200
    review = client.post(
        f"/api/v1/cases/{case_id}/review",
        json={
            "reviewer_id": "expert@demo.local",
            "action": "approve",
            "edited_technique": "Teknik",
            "edited_findings": "Bulgular",
            "edited_impression": "Yorum [F1, S2].",
            "edited_recommendations": "Öneri",
        },
        headers=_hdr(expert),
    )
    assert review.status_code == 200, review.text
    return case_id


def test_vet_issues_share_link_for_approved_report(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _token(client, "vet@demo.local")
    expert = _token(client, "expert@demo.local")
    case_id = _approved_case(client, vet, expert)

    res = client.post(f"/api/v1/cases/{case_id}/report-view-links", headers=_hdr(vet))
    assert res.status_code == 201, res.text
    assert res.headers["cache-control"] == "no-store"
    body = res.json()
    assert body["report_version"] == 1
    assert body["expires_at"] > 0

    # The issued token opens the public page, repeatedly, and is audited.
    assert client.post("/api/v1/public/report-link", json={"token": body["token"]}).status_code == 200
    for _ in range(2):
        ok = client.post("/api/v1/public/report-view", json={"token": body["token"]})
        assert ok.status_code == 200, ok.text
        assert ok.json()["findings"] == "Bulgular"
        assert ok.json()["impression"] == "Yorum."  # source tags stay in the stored version only
    container = client.app.state.container  # type: ignore[attr-defined]
    issued = [e for e in container.audit.list_events(limit=200) if e["event_type"] == "report_link.issue"]
    assert len(issued) == 1
    assert body["token"] not in str(issued)

    # A new link replaces the old one.
    second = client.post(f"/api/v1/cases/{case_id}/report-view-links", headers=_hdr(vet)).json()
    assert client.post("/api/v1/public/report-view", json={"token": body["token"]}).status_code == 410
    assert client.post("/api/v1/public/report-view", json={"token": second["token"]}).status_code == 200

    # Revoke invalidates the issued link.
    assert client.post(f"/api/v1/cases/{case_id}/report-view-links/revoke", headers=_hdr(vet)).status_code == 200
    gone = client.post("/api/v1/public/report-view", json={"token": second["token"]})
    assert gone.status_code == 410
    assert gone.json()["detail"]["code"] == "report_link_revoked"
    revoked = [e for e in container.audit.list_events(limit=200) if e["event_type"] == "report_link.revoke"]
    assert len(revoked) == 1


def test_share_link_refused_for_other_clinic_and_unapproved(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _token(client, "vet@demo.local")
    expert = _token(client, "expert@demo.local")
    vet_b = _token(client, "vet-b@demo.local")

    draft_id = client.post("/api/v1/cases", json=_case_body(), headers=_hdr(vet)).json()["case_id"]
    not_approved = client.post(f"/api/v1/cases/{draft_id}/report-view-links", headers=_hdr(vet))
    assert not_approved.status_code == 409
    assert not_approved.json()["detail"]["code"] == "report_not_approved"

    case_id = _approved_case(client, vet, expert)
    other = client.post(f"/api/v1/cases/{case_id}/report-view-links", headers=_hdr(vet_b))
    assert other.status_code in {403, 404}
    by_expert = client.post(f"/api/v1/cases/{case_id}/report-view-links", headers=_hdr(expert))
    assert by_expert.status_code == 403
    assert by_expert.json()["detail"]["code"] == "forbidden"
    assert client.post(f"/api/v1/cases/{case_id}/report-view-links").status_code in {401, 403}
    container = client.app.state.container  # type: ignore[attr-defined]
    assert not [e for e in container.audit.list_events(limit=200) if e["event_type"] == "report_link.issue"]


def test_clinic_owner_shares_own_clinic_report_only(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _token(client, "vet@demo.local")
    expert = _token(client, "expert@demo.local")
    owner_a = _token(client, "clinic-owner@demo.local")
    vet_b = _token(client, "vet-b@demo.local")
    case_id = _approved_case(client, vet, expert)

    res = client.post(f"/api/v1/cases/{case_id}/report-view-links", headers=_hdr(owner_a))
    assert res.status_code == 201, res.text
    assert client.post("/api/v1/public/report-view", json={"token": res.json()["token"]}).status_code == 200

    # The clinic owner can take the link back too; the specialist cannot.
    by_expert = client.post(f"/api/v1/cases/{case_id}/report-view-links/revoke", headers=_hdr(expert))
    assert by_expert.status_code == 403
    assert by_expert.json()["detail"]["code"] == "forbidden"
    assert client.post(f"/api/v1/cases/{case_id}/report-view-links/revoke", headers=_hdr(owner_a)).status_code == 200
    assert client.post("/api/v1/public/report-view", json={"token": res.json()["token"]}).status_code == 410

    # Another clinic's case: clinic A's owner gets no link.
    other = client.post("/api/v1/cases", json=_case_body(), headers=_hdr(vet_b)).json()["case_id"]
    refused = client.post(f"/api/v1/cases/{other}/report-view-links", headers=_hdr(owner_a))
    assert refused.status_code in {403, 404}
    refused_revoke = client.post(f"/api/v1/cases/{other}/report-view-links/revoke", headers=_hdr(owner_a))
    assert refused_revoke.status_code in {403, 404}


def test_shared_page_carries_the_approved_owner_note_of_that_version_only(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _token(client, "vet@demo.local")
    expert = _token(client, "expert@demo.local")
    case_id = _approved_case(client, vet, expert)
    container = client.app.state.container  # type: ignore[attr-defined]
    raw = container.report_view_tokens.issue(case_id=case_id, report_version=1)
    view = lambda: client.post("/api/v1/public/report-view", json={"token": raw}).json()  # noqa: E731

    # No note yet, then a draft note: the owner sees only the report.
    assert view()["owner_note"] is None
    made = client.post(f"/api/v1/cases/{case_id}/owner-summary", json={"language": "tr"}, headers=_hdr(vet))
    assert made.status_code == 200, made.text
    assert view()["owner_note"] is None

    # Approved by the vet: the owner reads it, with the "not a diagnosis" line.
    edited = client.put(f"/api/v1/cases/{case_id}/owner-summary", json={"text": "Sade not."}, headers=_hdr(vet))
    assert edited.status_code == 200, edited.text
    assert client.post(f"/api/v1/cases/{case_id}/owner-summary/approve", headers=_hdr(vet)).status_code == 200
    body = view()
    assert body["owner_note"] == "Sade not."
    assert "tanı veya tedavi önerisi değildir" in body["owner_note_disclaimer"]

    # A note written from another report version is never shown beside this one.
    case = container.repo.get_case(case_id)
    case.owner_summary = case.owner_summary.model_copy(update={"report_version": 2})
    container.repo.save_case(case)
    res = client.post("/api/v1/public/report-view", json={"token": raw})
    assert res.status_code == 200, res.text
    assert res.json()["owner_note"] is None
    assert res.json()["owner_note_disclaimer"] is None


def test_the_shared_link_has_no_field_for_the_urgent_note() -> None:
    from app.api.report_links import PublicReportView

    assert not [f for f in PublicReportView.model_fields if "critical" in f or "urgent" in f]
