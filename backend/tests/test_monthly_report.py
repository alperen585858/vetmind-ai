"""Monthly clinic quality report: one calendar month, owner only, counts without patient data."""

from datetime import datetime, timedelta, timezone
from pathlib import Path

from app.clock import clinic_time
from app.services.monthly_report import build_monthly_report, monthly_report_csv, parse_month
from tests.test_care_alerts import _approve
from tests.test_phase6_e2e_journey import _auth_client, _demo_upload_confirm_analyze, _hdr, _token


def test_parse_month() -> None:
    assert parse_month("2026-11").isoformat() == "2026-11-01"
    for bad in ("2026-13", "26-11", "2026-1"):
        try:
            parse_month(bad)
        except ValueError:
            continue
        raise AssertionError(bad)


def test_owner_downloads_this_months_report(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp, owner = (_token(c, e) for e in ("vet@demo.local", "expert@demo.local", "clinic-owner@demo.local"))
    vet_b, exp_b = _token(c, "vet-b@demo.local"), _token(c, "expert-b@demo.local")
    month = clinic_time().strftime("%Y-%m")

    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    _approve(c, cid, exp, critical_note="Pnömotoraks şüphesi", follow_up_weeks=4)
    _demo_upload_confirm_analyze(c, headers=_hdr(vet))  # still waiting for a report
    other = _demo_upload_confirm_analyze(c, headers=_hdr(vet_b))  # another clinic
    _approve(c, other, exp_b)

    # Owner only; vets hold clinic:manage but this is a management report.
    assert c.get(f"/api/v1/clinic/monthly-report?month={month}", headers=_hdr(vet)).status_code == 403
    assert c.get("/api/v1/clinic/monthly-report?month=2026-1", headers=_hdr(owner)).status_code == 422
    assert c.get("/api/v1/clinic/monthly-report?month=2999-01", headers=_hdr(owner)).status_code == 422

    rep = c.get(f"/api/v1/clinic/monthly-report?month={month}", headers=_hdr(owner)).json()
    assert rep["month"] == month and rep["clinic_id"] == "clinic-demo-a"
    assert (rep["totals"]["cases_created"], rep["totals"]["reports_approved"]) == (2, 1)
    assert (rep["critical_flagged"], rep["critical_acknowledged"], rep["follow_ups_planned"]) == (1, 0, 1)
    assert [r["subject"] for r in rep["radiologists"]] == ["expert@demo.local"]

    res = c.get(f"/api/v1/clinic/monthly-report?month={month}&format=csv", headers=_hdr(owner))
    assert res.status_code == 200 and res.headers["content-type"].startswith("text/csv")
    assert f"vetmind-kalite-{month}.csv" in res.headers["content-disposition"]
    body = res.text
    assert "Onaylanan rapor;1" in body and "Kritik bulgu;Bildirilen;1" in body
    assert "Pnömotoraks" not in body  # no clinical text in the file
    box = c.app.state.container
    assert "clinic.monthly_report_export" in {e["event_type"] for e in box.audit.list_events(limit=200)}

    # An earlier month is empty.
    prev = (clinic_time().replace(day=1) - timedelta(days=1)).strftime("%Y-%m")
    empty = c.get(f"/api/v1/clinic/monthly-report?month={prev}", headers=_hdr(owner)).json()
    assert empty["totals"]["cases_created"] == 0 and empty["radiologists"] == []


def test_month_boundaries_and_csv_shape(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    box = c.app.state.container
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    _approve(c, cid, exp)
    case = box.repo.get_case(cid)
    now = datetime.now(timezone.utc)
    rep = build_monthly_report([case], clinic_id="clinic-demo-a", month=parse_month(clinic_time(now).strftime("%Y-%m")),
                               display_name=lambda s: "Dr. Test", now=now)
    assert rep.totals.reports_approved == 1 and rep.radiologists[0].display_name == "Dr. Test"
    nxt = (clinic_time(now).replace(day=28) + timedelta(days=5)).strftime("%Y-%m")
    later = build_monthly_report([case], clinic_id="clinic-demo-a", month=parse_month(nxt),
                                 display_name=str, now=now)
    assert later.totals.cases_created == 0 and later.totals.reports_approved == 0
    text = monthly_report_csv(rep)
    assert text.startswith("﻿") and "Radyolog;Onaylanan" in text and "Dr. Test;1" in text


def test_csv_neutralises_formula_like_names(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    _approve(c, cid, exp)
    now = datetime.now(timezone.utc)
    rep = build_monthly_report(
        [c.app.state.container.repo.get_case(cid)],
        clinic_id="clinic-demo-a",
        month=parse_month(clinic_time(now).strftime("%Y-%m")),
        display_name=lambda s: '=HYPERLINK("http://evil.example","x")',
        now=now,
    )
    lines = monthly_report_csv(rep).splitlines()
    row = next(line for line in lines if "HYPERLINK" in line)
    assert row.startswith("\"'=HYPERLINK")  # quoted by csv, then the apostrophe guard
    assert not any(line.lstrip('"').startswith("=") for line in lines)


def test_a_revision_does_not_take_back_this_months_approval(tmp_path: Path) -> None:
    """#301: counting is per case at its first approval; reopening or re-approving changes nothing."""
    c = _auth_client(tmp_path)
    vet, exp, owner = (_token(c, e) for e in ("vet@demo.local", "expert@demo.local", "clinic-owner@demo.local"))
    month = clinic_time().strftime("%Y-%m")
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    _approve(c, cid, exp)

    def approved() -> int:
        rep = c.get(f"/api/v1/clinic/monthly-report?month={month}", headers=_hdr(owner)).json()
        return rep["totals"]["reports_approved"]

    assert approved() == 1
    revised = c.post(
        f"/api/v1/cases/{cid}/review",
        json={"reviewer_id": "x", "action": "request_revision", "comment": "netleştir"},
        headers=_hdr(exp),
    )
    assert revised.status_code == 200, revised.text
    assert approved() == 1
    _approve(c, cid, exp)
    assert approved() == 1
