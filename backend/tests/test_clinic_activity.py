"""The admin's clinic overview: who is active, who is falling silent, and who may see it."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

from app.services.clinic_activity import build_clinic_activity
from tests.test_care_alerts import _auth_client, _demo_upload_confirm_analyze, _hdr, _token

NOW = datetime(2026, 12, 16, 12, tzinfo=timezone.utc)


def _cases(clinic: str, *days_ago: float, hours: float | None = None, status: str = "approved") -> list[SimpleNamespace]:
    out = []
    for d in days_ago:
        at = NOW - timedelta(days=d)
        done = at + timedelta(hours=hours) if hours is not None else None
        out.append(
            SimpleNamespace(
                clinic_id=clinic, status=status, created_at=at, awaiting_review_since=at, first_report_since=None,
                report_available_at=done, priority="normal",
            )
        )
    return out


def test_clinics_that_need_attention_come_first() -> None:
    recent = [
        *_cases("busy", 1, 2, 3, 40, hours=10),
        *_cases("slow", 5, 31, 35, 40, 50),
        *_cases("small", 5, 31, 35),  # three to one is chance
        *_cases("quiet", 33),
    ]
    owners = dict.fromkeys(["busy", "slow", "small", "quiet", "old", "never"])
    rows = build_clinic_activity(recent, owners, last_case={"old": NOW - timedelta(days=200)}, now=NOW)  # type: ignore[arg-type]
    assert [(r.clinic_id, r.state) for r in rows] == [
        ("quiet", "quiet"), ("old", "quiet"), ("slow", "slowing"), ("never", "not_started"),
        ("small", "active"), ("busy", "active"),
    ]
    busy = rows[-1]
    assert (busy.cases_30d, busy.cases_prev_30d, busy.reports_30d, busy.avg_report_hours, busy.on_time_rate) == (3, 1, 3, 10.0, 1.0)


def test_a_cancelled_case_is_no_activity() -> None:
    rows = build_clinic_activity(_cases("a", 1, status="cancelled"), {"a": "Dr. A"}, last_case={}, now=NOW)  # type: ignore[arg-type]
    assert (rows[0].state, rows[0].cases_30d, rows[0].owner_name) == ("not_started", 0, "Dr. A")


def test_only_an_admin_sees_it_and_it_names_no_patient(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet = _token(c, "vet@demo.local")
    _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    url = "/api/v1/admin/clinics/activity"
    assert c.get(url).status_code == 401
    for other in ("vet@demo.local", "expert@demo.local", "clinic-owner@demo.local"):
        assert c.get(url, headers=_hdr(_token(c, other))).status_code == 403
    res = c.get(url, headers=_hdr(_token(c, "admin@demo.local")))
    assert res.status_code == 200, res.text
    row = next(r for r in res.json() if r["clinic_id"] == "clinic-demo-a")
    assert (row["state"], row["cases_30d"]) == ("active", 1)
    assert "patient" not in res.text

    # Nothing for half a year: found through the latest case, not shown as "never started".
    box = c.app.state.container
    for case in box.repo.list_cases():
        old = case.created_at - timedelta(days=180)
        box.repo.save_case(case.model_copy(update={"created_at": old, "awaiting_review_since": old, "review_due_at": old}))
    row = next(r for r in c.get(url, headers=_hdr(_token(c, "admin@demo.local"))).json() if r["clinic_id"] == "clinic-demo-a")
    assert (row["state"], row["cases_30d"]) == ("quiet", 0)
