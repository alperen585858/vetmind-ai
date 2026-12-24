"""#415: an approval stays with the radiologist who gave it; open work follows the assignment."""

from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from app.schemas.enums import CaseLifecycleStatus
from app.services.case_columns import summary_from_projection, summary_projection
from app.services.clinic_insights import build_clinic_insights
from app.services.monthly_report import build_monthly_report, monthly_report_csv, parse_month
from tests.test_care_alerts import _approve
from tests.test_phase6_e2e_journey import _auth_client, _demo_upload_confirm_analyze, _hdr, _token

A, B = "expert@demo.local", "second-reader@demo.local"


@pytest.fixture
def approved_by_a(tmp_path: Path):
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, A)
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    _approve(c, cid, exp)
    case = c.app.state.container.repo.get_case(cid)
    assert case.report_versions[0].reviewed_by == A
    return case


def _credit(case) -> dict[str, tuple[int, int]]:
    """{radiologist: (approvals, open cases)}: the same from the full case and from its list row."""
    # The period ends before "now"; a coarse clock (Windows) can give the approval the same instant.
    now = datetime.now(timezone.utc) + timedelta(seconds=1)
    per_source = []
    for source in (case, summary_from_projection(summary_projection(case))):
        insights = build_clinic_insights([source], clinic_id="clinic-demo-a", display_name=str, now=now)
        per_source.append({r.subject: (r.approved_30d, r.open_cases) for r in insights.radiologists})
        assert sum(sum(r.daily_approved) for r in insights.radiologists) == insights.weekly.this_week.reports_approved == 1
    assert per_source[0] == per_source[1]
    month = parse_month(now.strftime("%Y-%m"))
    monthly = build_monthly_report([case], clinic_id="clinic-demo-a", month=month, display_name=str, now=now)
    assert {r.subject: r.approved for r in monthly.radiologists} == {
        who: done for who, (done, _open) in per_source[0].items() if done
    }
    assert f"{A};1" in monthly_report_csv(monthly)
    return per_source[0]


@pytest.mark.parametrize("assigned", [A, B, None])
def test_reassigning_does_not_move_a_past_approval(approved_by_a, assigned) -> None:
    approved_by_a.assigned_reviewer_id = assigned
    assert _credit(approved_by_a) == {A: (1, 0)}


def test_open_revision_is_the_new_radiologists_work_and_counts_once(approved_by_a) -> None:
    case = approved_by_a
    case.assigned_reviewer_id = B
    case.status = CaseLifecycleStatus.AWAITING_REVIEW  # the revision waits for B
    assert _credit(case) == {A: (1, 0), B: (0, 1)}

    # B approves the revision: still one report of the case, and it was A's.
    second = case.report_versions[0].model_copy(deep=True)
    second.version, second.reviewed_by = 2, B
    second.content.version, second.content.reviewed_by = 2, B
    case.report_versions.append(second)
    case.status = CaseLifecycleStatus.APPROVED
    assert _credit(case) == {A: (1, 0)}


def test_a_rejected_draft_before_the_approval_gives_no_credit(approved_by_a) -> None:
    case = approved_by_a
    approved = case.report_versions[0]
    rejected = approved.model_copy(deep=True)
    rejected.reviewed_by, rejected.immutable = B, False
    rejected.status = "revision_requested"
    approved.version = approved.content.version = 2
    case.report_versions = [rejected, approved]
    assert _credit(case) == {A: (1, 0)}


def test_old_case_without_a_recorded_approver_uses_the_assignment(approved_by_a) -> None:
    case = approved_by_a
    case.report_versions, case.review_history = [], []
    case.draft_report = case.draft_report.model_copy(update={"reviewed_by": None})
    case.assigned_reviewer_id = A.upper()
    assert _credit(case) == {A: (1, 0)}
    case.assigned_reviewer_id = None  # nobody to name: the clinic's total keeps it
    now = datetime.now(timezone.utc)
    insights = build_clinic_insights([case], clinic_id="clinic-demo-a", display_name=str, now=now + timedelta(minutes=1))
    assert insights.radiologists == [] and insights.weekly.this_week.reports_approved == 1


def test_owner_screens_keep_the_approver_after_reassignment(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp, owner = (_token(c, e) for e in ("vet@demo.local", A, "clinic-owner@demo.local"))
    cid = _demo_upload_confirm_analyze(c, headers=_hdr(vet))
    _approve(c, cid, exp)
    repo = c.app.state.container.repo
    case = repo.get_case(cid)
    case.assigned_reviewer_id = B
    repo.save_case(case)

    month = datetime.now(timezone.utc).strftime("%Y-%m")
    url = f"/api/v1/clinic/monthly-report?month={month}"
    assert [r["subject"] for r in c.get(url, headers=_hdr(owner)).json()["radiologists"]] == [A]
    insights = c.get("/api/v1/clinic/insights", headers=_hdr(owner)).json()["radiologists"]
    assert {r["subject"]: r["approved_30d"] for r in insights if r["approved_30d"]} == {A: 1}
    # The approver is for the figures only: list rows do not gain a field.
    rows = c.get("/api/v1/cases", headers=_hdr(vet)).json()
    assert "first_approved_by" not in (rows[0] if isinstance(rows, list) else rows["items"][0])
