"""Clinic billing statement: approved reports of a month × the admin price list."""

from __future__ import annotations

from datetime import date, datetime, timezone
from pathlib import Path

import pytest
from fastapi import HTTPException

from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, CaseLifecycleStatus, Modality, Species
from app.services.billing import PriceList, build_statement, statement_csv
from tests.test_phase6_e2e_journey import _auth_client, _hdr, _token

NOW = datetime(2026, 12, 19, tzinfo=timezone.utc)
PRICES = PriceList(currency="try", base={"MR": 1500, "CT": 1200, "XR": 400}, surcharge={"stat": 500, "urgent": 250})


def _case(cid: str, *, clinic="clinic-a", modality=Modality.MR, priority="normal", approved=(2026, 11, 10), status=CaseLifecycleStatus.APPROVED):
    return CaseRecord(
        case_id=cid, patient_name="P", species=Species.CANINE, modality=modality, anatomical_region=AnatomicalRegion.BRAIN,
        clinic_id=clinic, priority=priority, status=status,
        report_available_at=datetime(*approved, tzinfo=timezone.utc) if approved else None,
    )


def test_statement_prices_each_first_approval_of_the_month_once() -> None:
    cases = [
        _case("a"), _case("b", priority="stat"), _case("c", modality=Modality.XR),
        _case("d", approved=(2026, 10, 31)),          # approved the month before
        _case("e", approved=None, status=CaseLifecycleStatus.AWAITING_REVIEW),  # not approved yet
        _case("f", clinic="clinic-b"),                 # another clinic
        _case("g", status=CaseLifecycleStatus.REVISION_REQUESTED),  # first approved in Nov, revised later: still once
        _case("h", modality=Modality.CT, priority="urgent"),
    ]
    st = build_statement(cases, clinic_id="clinic-a", month=date(2026, 11, 1), prices=PRICES, now=NOW, clinic_name="A")
    got = {(line.modality, line.priority): (line.reports, line.unit_price, line.amount) for line in st.lines}
    assert got == {
        ("MR", "normal"): (2, 1500.0, 3000.0),
        ("MR", "stat"): (1, 2000.0, 2000.0),
        ("CT", "urgent"): (1, 1450.0, 1450.0),
        ("XR", "normal"): (1, 400.0, 400.0),
    }
    assert st.reports == 5 and st.total == 6850.0 and st.currency == "TRY" and st.unpriced_reports == 0


def test_a_report_approved_after_midnight_belongs_to_the_new_month() -> None:
    # 1 November 00:30 in Turkey is still 31 October in UTC.
    night = [_case("n", approved=(2026, 10, 31, 21, 30)), _case("eve", approved=(2026, 10, 31, 20, 30))]
    counts = {m: build_statement(night, clinic_id="clinic-a", month=date(2026, m, 1), prices=PRICES, now=NOW).reports for m in (10, 11)}
    assert counts == {10: 1, 11: 1}


def test_the_new_month_opens_at_midnight_of_the_clinic(monkeypatch: pytest.MonkeyPatch) -> None:
    from app import clock
    from app.api.workflow import _billing_month

    monkeypatch.setattr(clock, "_wall", lambda: datetime(2026, 12, 31, 21, 30, tzinfo=timezone.utc))
    assert _billing_month("2027-01") == date(2027, 1, 1)
    monkeypatch.setattr(clock, "_wall", lambda: datetime(2026, 12, 31, 20, 30, tzinfo=timezone.utc))
    with pytest.raises(HTTPException):
        _billing_month("2027-01")


def test_lines_without_a_price_are_counted_as_unpriced() -> None:
    st = build_statement([_case("a")], clinic_id="clinic-a", month=date(2026, 11, 1), prices=PriceList(), now=NOW)
    assert st.total == 0 and st.unpriced_reports == 1


def test_csv_has_a_line_per_group_and_a_total() -> None:
    st = build_statement([_case("a"), _case("b")], clinic_id="clinic-a", month=date(2026, 11, 1), prices=PRICES, now=NOW,
                         clinic_name="=cmd")
    rows = statement_csv(st).strip().splitlines()
    assert rows[0].startswith("month,clinic_id") and rows[-1].endswith("3000.00,TRY") and len(rows) == 3
    assert "'=cmd" in rows[1]  # spreadsheet formulas are defused


@pytest.mark.parametrize("bad", [{"currency": "TL1"}, {"base": {"US": 10}}, {"surcharge": {"stat": -1}}, {"base": {"MR": 1e9}}])
def test_a_bad_price_list_is_refused(bad) -> None:
    with pytest.raises(ValueError):
        PriceList.model_validate(bad)


def test_api_owner_sees_only_their_clinic_and_admin_sets_prices(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    admin, owner, vet = _token(c, "admin@demo.local"), _token(c, "clinic-owner@demo.local"), _token(c, "vet@demo.local")
    put = c.put("/api/v1/admin/billing/prices", headers=_hdr(admin), json={"currency": "EUR", "base": {"MR": 90}})
    assert put.status_code == 200 and put.json()["currency"] == "EUR"
    assert c.put("/api/v1/admin/billing/prices", headers=_hdr(owner), json={"base": {"MR": 1}}).status_code == 403
    own = c.get("/api/v1/clinic/billing/statement", params={"month": "2026-11"}, headers=_hdr(owner))
    assert own.status_code == 200 and own.json()["clinic_id"] == "clinic-demo-a" and own.json()["currency"] == "EUR"
    assert c.get("/api/v1/clinic/billing/statement", params={"month": "2026-11"}, headers=_hdr(vet)).status_code == 403
    other = c.get("/api/v1/admin/billing/statement", params={"month": "2026-11", "clinic_id": "clinic-demo-b"},
                  headers=_hdr(owner))
    assert other.status_code == 403  # an owner cannot read another clinic through the admin route
    csv = c.get("/api/v1/admin/billing/statement", params={"month": "2026-11", "clinic_id": "clinic-demo-a", "format": "csv"},
                headers=_hdr(admin))
    assert csv.status_code == 200 and csv.headers["content-type"].startswith("text/csv")
    future = c.get("/api/v1/clinic/billing/statement", params={"month": "2099-01"}, headers=_hdr(owner))
    assert future.status_code == 422
