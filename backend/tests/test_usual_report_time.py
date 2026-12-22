"""How long reports usually take: said only when past reports carry it, and only from one's own cases."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

from app.services.clinic_insights import usual_report_time
from tests.test_care_alerts import _approve, _auth_client, _demo_upload_confirm_analyze, _hdr, _token

NOW = datetime(2026, 12, 16, 12, tzinfo=timezone.utc)


def _case(hours: float, *, priority: str = "normal", days_ago: float = 1) -> SimpleNamespace:
    done = NOW - timedelta(days=days_ago)
    sent = done - timedelta(hours=hours)
    return SimpleNamespace(priority=priority, report_available_at=done, awaiting_review_since=sent, first_report_since=None,
                           created_at=sent)


def test_half_and_most_of_the_reports_rounded_up() -> None:
    cases = [_case(h) for h in (1.2, 2, 3.1, 8, 40)]
    t = usual_report_time(cases, urgent=False, now=NOW)
    assert t is not None
    assert (t.reports, t.usual_hours, t.most_hours) == (5, 4, 8)


def test_too_few_old_or_other_priority_cases_say_nothing() -> None:
    four = [_case(2)] * 4
    assert usual_report_time(four, urgent=False, now=NOW) is None
    assert usual_report_time([*four, _case(2, days_ago=91)], urgent=False, now=NOW) is None
    assert usual_report_time([*four, _case(2, priority="stat")], urgent=False, now=NOW) is None
    assert usual_report_time([*four, _case(2, priority="high")], urgent=False, now=NOW) is not None
    assert usual_report_time([_case(-3)] * 9, urgent=False, now=NOW) is None


def test_the_figure_comes_from_the_callers_own_cases(tmp_path: Path) -> None:
    c = _auth_client(tmp_path)
    vet, exp = _token(c, "vet@demo.local"), _token(c, "expert@demo.local")
    url = "/api/v1/cases/usual-report-time"
    assert c.get(url).status_code == 401
    ids = [_demo_upload_confirm_analyze(c, headers=_hdr(vet)) for _ in range(5)]
    for cid in ids[:4]:
        _approve(c, cid, exp)
    assert c.get(url, headers=_hdr(vet)).json() is None
    _approve(c, ids[4], exp)
    assert c.get(url, headers=_hdr(vet)).json() == {"reports": 5, "usual_hours": 1, "most_hours": 1}
    assert c.get(url, params={"priority": "stat"}, headers=_hdr(vet)).json() is None

    # The same cases moved to another clinic are no part of this vet's figure.
    box = c.app.state.container
    for cid in ids:
        case = box.repo.get_case(cid)
        case.clinic_id, case.owner_subject = "clinic-other", "someone@other.local"
        box.repo.save_case(case)
    assert c.get(url, headers=_hdr(vet)).json() is None
