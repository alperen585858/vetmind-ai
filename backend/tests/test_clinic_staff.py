"""Clinic owner adds and removes the clinic's vets and radiologists."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.container import AppContainer
from app.main import create_app
from app.services.repository import InMemoryCaseRepository
from app.settings import Settings

STRONG = "Klinik-Sifre-2026!"


def _client(tmp_path: Path) -> TestClient:
    settings = Settings(
        storage_backend="memory",
        sqlite_path=tmp_path / "unused.sqlite3",
        quarantine_root=tmp_path / "q",
        auth_enabled=True,
        auth_api_key="test-api-key",
        jwt_secret="test-secret-clinic-staff",
        tenant_isolation=True,
        async_analyze_delay_ms=0,
    )
    return TestClient(create_app(AppContainer(repo=InMemoryCaseRepository(), settings=settings)))


def _login(client: TestClient, email: str, password: str = "demo1234"):
    return client.post("/api/v1/auth/login", json={"email": email, "password": password})


def _hdr(client: TestClient, email: str) -> dict[str, str]:
    res = _login(client, email)
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def test_owner_adds_and_removes_radiologist(tmp_path: Path) -> None:
    client = _client(tmp_path)
    owner = _hdr(client, "clinic-owner@demo.local")

    res = client.post(
        "/api/v1/clinic/staff",
        json={"display_name": "Dr. Ayşe Yılmaz", "email": "Ayse@Klinik.com", "role": "expert", "password": STRONG},
        headers=owner,
    )
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["email"] == "ayse@klinik.com"
    assert body["role"] == "expert"
    assert body["clinic_id"] == "clinic-demo-a"
    assert body["display_name"] == "Dr. Ayşe Yılmaz"

    staff = client.get("/api/v1/clinic/stats", headers=owner).json()["staff"]
    assert any(s["email"] == "ayse@klinik.com" and s["active"] for s in staff)
    assert _login(client, "ayse@klinik.com", STRONG).status_code == 200

    removed = client.delete("/api/v1/clinic/staff/ayse@klinik.com", headers=owner)
    assert removed.status_code == 200, removed.text
    assert removed.json()["active"] is False
    assert _login(client, "ayse@klinik.com", STRONG).status_code == 401

    # Re-adding the removed person brings the account back.
    again = client.post(
        "/api/v1/clinic/staff",
        json={"display_name": "Dr. Ayşe Yılmaz", "email": "ayse@klinik.com", "role": "vet", "password": STRONG},
        headers=owner,
    )
    assert again.status_code == 201, again.text
    assert again.json()["active"] is True and again.json()["role"] == "vet"


def test_owner_cannot_take_over_existing_or_other_accounts(tmp_path: Path) -> None:
    client = _client(tmp_path)
    owner = _hdr(client, "clinic-owner@demo.local")

    taken = client.post(
        "/api/v1/clinic/staff",
        json={"display_name": "Vet", "email": "vet@demo.local", "role": "vet", "password": STRONG},
        headers=owner,
    )
    assert taken.status_code == 409
    assert client.delete("/api/v1/clinic/staff/vet@demo.local", headers=owner).status_code == 409
    assert client.delete("/api/v1/clinic/staff/admin@demo.local", headers=owner).status_code == 404
    assert client.delete("/api/v1/clinic/staff/nobody@x.com", headers=owner).status_code == 404

    admin_role = client.post(
        "/api/v1/clinic/staff",
        json={"display_name": "X Y", "email": "x@y.com", "role": "admin", "password": STRONG},
        headers=owner,
    )
    assert admin_role.status_code == 422

    weak = client.post(
        "/api/v1/clinic/staff",
        json={"display_name": "X Y", "email": "x@y.com", "role": "vet", "password": "123"},
        headers=owner,
    )
    assert weak.status_code == 422


def test_vet_cannot_manage_staff(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _hdr(client, "vet@demo.local")
    res = client.post(
        "/api/v1/clinic/staff",
        json={"display_name": "X Y", "email": "x@y.com", "role": "vet", "password": STRONG},
        headers=vet,
    )
    assert res.status_code == 403


def test_added_member_must_replace_temporary_password(tmp_path: Path) -> None:
    client = _client(tmp_path)
    owner = _hdr(client, "clinic-owner@demo.local")
    added = client.post(
        "/api/v1/clinic/staff",
        json={"display_name": "Dr. Can", "email": "can@klinik.com", "role": "vet", "password": STRONG},
        headers=owner,
    )
    assert added.status_code == 201
    assert added.json()["must_change_password"] is True

    login = _login(client, "can@klinik.com", STRONG)
    assert login.status_code == 200
    assert login.json()["password_change_required"] is True
    temp = {"Authorization": f"Bearer {login.json()['access_token']}"}

    blocked = client.get("/api/v1/cases", headers=temp)
    assert blocked.status_code == 403
    assert blocked.json()["detail"]["code"] == "password_change_required"
    assert client.get("/api/v1/auth/me", headers=temp).status_code == 200

    # Refreshing does not lift the restriction.
    refreshed = client.post("/api/v1/auth/refresh", json={"refresh_token": login.json()["refresh_token"]})
    assert refreshed.status_code == 200 and refreshed.json()["password_change_required"] is True

    same = client.post(
        "/api/v1/auth/password/change",
        json={"current_password": STRONG, "new_password": STRONG},
        headers=temp,
    )
    assert same.status_code == 422

    changed = client.post(
        "/api/v1/auth/password/change",
        json={"current_password": STRONG, "new_password": "Kendi-Sifrem-99"},
        headers=temp,
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["password_change_required"] is False
    fresh = {"Authorization": f"Bearer {changed.json()['access_token']}"}
    assert client.get("/api/v1/cases", headers=fresh).status_code == 200

    staff = client.get("/api/v1/clinic/stats", headers=owner).json()["staff"]
    assert next(s for s in staff if s["email"] == "can@klinik.com")["must_change_password"] is False


def test_admin_created_user_can_get_a_temporary_password(tmp_path: Path) -> None:
    client = _client(tmp_path)
    admin = _hdr(client, "admin@demo.local")

    temp = client.post(
        "/api/v1/admin/users",
        json={"email": "temp@klinik.com", "password": STRONG, "role": "vet", "clinic_id": "clinic-demo-a", "must_change_password": True},
        headers=admin,
    )
    assert temp.status_code in (200, 201), temp.text
    assert temp.json()["must_change_password"] is True
    login = _login(client, "temp@klinik.com", STRONG)
    assert login.json()["password_change_required"] is True
    token = {"Authorization": f"Bearer {login.json()['access_token']}"}
    assert client.get("/api/v1/cases", headers=token).status_code == 403

    # Without the flag (API scripts, older clients) the password is final.
    plain = client.post(
        "/api/v1/admin/users",
        json={"email": "plain@klinik.com", "password": STRONG, "role": "vet", "clinic_id": "clinic-demo-a"},
        headers=admin,
    )
    assert plain.json()["must_change_password"] is False
    assert _login(client, "plain@klinik.com", STRONG).json()["password_change_required"] is False


def test_owner_reminds_radiologist_and_hears_about_overdue_reports(tmp_path: Path) -> None:
    from datetime import datetime, timedelta, timezone

    from app.schemas.enums import CaseLifecycleStatus

    settings = Settings(
        storage_backend="memory",
        sqlite_path=tmp_path / "unused.sqlite3",
        quarantine_root=tmp_path / "q",
        auth_enabled=True,
        auth_api_key="test-api-key",
        jwt_secret="test-secret-clinic-staff",
        tenant_isolation=True,
        async_analyze_delay_ms=0,
    )
    container = AppContainer(repo=InMemoryCaseRepository(), settings=settings)
    client = TestClient(create_app(container))
    vet = _hdr(client, "vet@demo.local")
    owner = _hdr(client, "clinic-owner@demo.local")
    expert = _hdr(client, "expert@demo.local")

    created = client.post(
        "/api/v1/cases",
        json={
            "patient_name": "Pamuk",
            "species": "feline",
            "modality": "XR",
            "anatomical_region": "THORAX",
            "assigned_reviewer_id": "expert@demo.local",
        },
        headers=vet,
    )
    assert created.status_code == 201, created.text
    cid = created.json()["case_id"]

    # Not waiting for a report yet: nothing to remind about.
    assert client.post(f"/api/v1/cases/{cid}/remind", json={}, headers=owner).status_code == 409

    case = container.repo.get_case(cid)
    case.status = CaseLifecycleStatus.AWAITING_REVIEW
    # Waiting for three days: past the 48 h standard report deadline.
    case.awaiting_review_since = datetime.now(timezone.utc) - timedelta(days=3)
    container.repo.save_case(case)

    assert client.post(f"/api/v1/cases/{cid}/remind", json={}, headers=vet).status_code == 403
    sent = client.post(f"/api/v1/cases/{cid}/remind", json={"note": "Acil bakabilir misiniz?"}, headers=owner)
    assert sent.status_code == 200, sent.text
    again = client.post(f"/api/v1/cases/{cid}/remind", json={}, headers=owner)
    assert again.status_code == 429
    assert again.json()["detail"]["code"] == "reminder_recent"

    expert_items = client.get("/api/v1/notifications", headers=expert).json()["items"]
    reminder = next(n for n in expert_items if n["kind"] == "review_reminder")
    assert "Acil bakabilir misiniz?" in reminder["body"]

    container.cases.backfill_and_emit_sla_warnings()
    owner_items = client.get("/api/v1/notifications", headers=owner).json()["items"]
    assert any(n["kind"] == "sla_overdue" and n["case_id"] == cid for n in owner_items)


def test_owner_edits_member_and_gets_reset_link(tmp_path: Path) -> None:
    client = _client(tmp_path)
    owner = _hdr(client, "clinic-owner@demo.local")
    client.post(
        "/api/v1/clinic/staff",
        json={"display_name": "Dr. Elif", "email": "elif@klinik.com", "role": "vet", "password": STRONG},
        headers=owner,
    )
    edited = client.patch(
        "/api/v1/clinic/staff/elif@klinik.com",
        json={"display_name": "Dr. Elif Kaya", "role": "expert"},
        headers=owner,
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["display_name"] == "Dr. Elif Kaya"
    assert edited.json()["role"] == "expert"

    link = client.post("/api/v1/clinic/staff/elif@klinik.com/reset-link", headers=owner)
    assert link.status_code == 200, link.text
    assert "sifre-sifirla?token=" in link.json()["link"]

    assert client.patch("/api/v1/clinic/staff/vet@demo.local", json={"role": "expert"}, headers=owner).status_code == 409
    assert client.post("/api/v1/clinic/staff/admin@demo.local/reset-link", headers=owner).status_code == 404
    vet = _hdr(client, "vet@demo.local")
    assert client.post("/api/v1/clinic/staff/elif@klinik.com/reset-link", headers=vet).status_code == 403


def test_clinic_insights_report_times() -> None:
    from datetime import datetime, timedelta, timezone

    from app.schemas.case import CaseRecord
    from app.schemas.enums import CaseLifecycleStatus
    from app.services.clinic_insights import build_clinic_insights

    now = datetime(2026, 11, 30, 12, tzinfo=timezone.utc)

    def case(cid: str, *, start_h: float, done_h: float | None, reviewer: str, status=CaseLifecycleStatus.APPROVED):
        payload = {
            "case_id": cid,
            "patient_name": "P",
            "species": "canine",
            "modality": "XR",
            "anatomical_region": "THORAX",
            "status": status,
            "clinic_id": "c1",
            "assigned_reviewer_id": reviewer,
            "created_at": now - timedelta(hours=start_h),
            "awaiting_review_since": now - timedelta(hours=start_h),
            "report_available_at": (now - timedelta(hours=done_h)) if done_h is not None else None,
        }
        return CaseRecord.model_validate(payload)

    cases = [
        case("case-a", start_h=30, done_h=20, reviewer="r1@x.com"),  # 10 h, on time
        case("case-b", start_h=100, done_h=40, reviewer="r1@x.com"),  # 60 h, late
        case("case-c", start_h=200, done_h=180, reviewer="r2@x.com"),  # last week
        case("case-d", start_h=60, done_h=None, reviewer="r2@x.com", status=CaseLifecycleStatus.AWAITING_REVIEW),
    ]
    out = build_clinic_insights(cases, clinic_id="c1", display_name=lambda s: s.upper(), radiologists=["r3@x.com"], now=now)

    assert out.weekly.this_week.reports_approved == 2
    assert out.weekly.this_week.avg_report_hours == 35.0
    assert out.weekly.this_week.on_time_rate == 0.5
    assert out.weekly.last_week.reports_approved == 1
    by = {r.subject: r for r in out.radiologists}
    assert by["r1@x.com"].approved_30d == 2 and by["r1@x.com"].on_time_rate == 0.5
    assert by["r2@x.com"].open_cases == 1
    assert by["r3@x.com"].approved_30d == 0  # staff radiologist without cases is listed
    assert sum(by["r1@x.com"].daily_approved) == 2


def test_clinic_insights_endpoint_counts_visible_cases(tmp_path: Path) -> None:
    client = _client(tmp_path)
    vet = _hdr(client, "vet@demo.local")
    owner = _hdr(client, "clinic-owner@demo.local")
    made = client.post(
        "/api/v1/cases",
        json={"patient_name": "Boncuk", "species": "canine", "modality": "XR", "anatomical_region": "THORAX"},
        headers=vet,
    )
    assert made.status_code == 201
    res = client.get("/api/v1/clinic/insights", headers=owner)
    assert res.status_code == 200, res.text
    assert res.json()["weekly"]["this_week"]["cases_created"] == 1
    assert any(r["subject"] == "expert@demo.local" for r in res.json()["radiologists"])
    assert client.get("/api/v1/clinic/insights", headers=vet).status_code == 403
