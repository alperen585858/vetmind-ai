"""The vet's notification switches are honoured: no report-ready email or in-app notice when they
are off. Critical-finding emails always go (patient safety)."""

from __future__ import annotations

from pathlib import Path

from tests.test_b2b_transition import RecordingMailer, _analyzed_case, _approve, _client, _container, _hdr, _token


def _setup(tmp_path: Path):
    container = _container(tmp_path, smtp_host="smtp.example.com")
    mailer = RecordingMailer()
    container.cases._mailer = mailer  # noqa: SLF001
    client = _client(container)
    return container, client, mailer, _token(client, "vet@demo.local"), _token(client, "expert@demo.local")


def _kinds(container, subject: str) -> list[str]:
    return [n.kind for n in container.notification_store.list_for(subject)]


def test_email_switch_off_sends_no_report_email(tmp_path: Path) -> None:
    container, client, mailer, vet, expert = _setup(tmp_path)
    assert client.put("/api/v1/settings/me", json={"email_notifications": False}, headers=_hdr(vet)).status_code == 200
    case_id = _analyzed_case(client, vet)
    res = _approve(client, case_id, expert)
    assert res.status_code == 200, res.text
    assert not mailer.outbox
    assert res.json()["vet_email_delivery_status"] == "skipped_user_opt_out"
    assert "report_approved" in _kinds(container, "vet@demo.local")  # in-app notice still comes


def test_report_alerts_off_sends_neither_email_nor_in_app_notice(tmp_path: Path) -> None:
    container, client, mailer, vet, expert = _setup(tmp_path)
    client.put("/api/v1/settings/me", json={"report_ready_alerts": False}, headers=_hdr(vet))
    case_id = _analyzed_case(client, vet)
    assert _approve(client, case_id, expert).status_code == 200
    assert not mailer.outbox
    assert "report_approved" not in _kinds(container, "vet@demo.local")


def test_defaults_still_send(tmp_path: Path) -> None:
    container, client, mailer, vet, expert = _setup(tmp_path)
    case_id = _analyzed_case(client, vet)
    assert _approve(client, case_id, expert).status_code == 200
    assert len(mailer.outbox) == 1 and "report_approved" in _kinds(container, "vet@demo.local")


def test_critical_finding_email_ignores_the_switches(tmp_path: Path) -> None:
    container, client, mailer, vet, expert = _setup(tmp_path)
    client.put("/api/v1/settings/me", json={"email_notifications": False, "report_ready_alerts": False},
               headers=_hdr(vet))
    case_id = _analyzed_case(client, vet)
    res = client.post(f"/api/v1/cases/{case_id}/review", headers=_hdr(expert), json={
        "reviewer_id": "expert@demo.local", "action": "approve", "critical_note": "Acil: beyin herniasyonu şüphesi"})
    assert res.status_code == 200, res.text
    assert any("Acil" in m.subject or "kritik" in m.subject.lower() for m in mailer.outbox)
