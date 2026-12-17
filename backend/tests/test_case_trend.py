"""#368: the dashboards' 7-day case chart is counted on the server, in the viewer's calendar."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from app.schemas.enums import CaseLifecycleStatus
from tests.conftest import make_payload

NOW = datetime(2026, 12, 17, 12, 0, tzinfo=timezone.utc)  # 15:00 for a viewer at UTC+3


def _seed(container, monkeypatch) -> None:
    monkeypatch.setattr("app.services.case_listing.utcnow", lambda: NOW)
    base = container.cases.create_case(make_payload())
    rows = [
        # The template itself, moved far outside the window.
        (base.case_id, datetime(2025, 1, 1, tzinfo=timezone.utc), CaseLifecycleStatus.APPROVED),
        # 2026-12-17 00:30 local (21:30 UTC the day before): today for the viewer, yesterday in UTC.
        ("case-t1", datetime(2026, 12, 16, 21, 30, tzinfo=timezone.utc), CaseLifecycleStatus.AWAITING_REVIEW),
        ("case-t2", NOW - timedelta(hours=1), CaseLifecycleStatus.APPROVED),
        ("case-t3", NOW - timedelta(days=1), CaseLifecycleStatus.REVISION_REQUESTED),
        ("case-t4", NOW - timedelta(days=1), CaseLifecycleStatus.ANALYZING),
        # 2026-12-10 23:30 local: the day before the 7-day window opens (2026-12-11 local).
        ("case-old", datetime(2026, 12, 10, 20, 30, tzinfo=timezone.utc), CaseLifecycleStatus.APPROVED),
    ]
    for case_id, created, status in rows:
        case = base.model_copy(deep=True)
        if case_id != base.case_id:
            case._row_version = None
        case.case_id = case_id
        case.created_at = created
        case.updated_at = created
        case.status = status
        container.repo.save_case(case)


def test_days_follow_the_viewers_calendar(container, monkeypatch) -> None:
    _seed(container, monkeypatch)
    trend = container.cases.case_trend(principal=None, days=7, utc_offset_minutes=180)
    assert [d["day"] for d in trend] == [f"2026-12-{d:02d}" for d in range(11, 18)]
    by_day = {d["day"]: d for d in trend}
    assert (by_day["2026-12-17"]["created"], by_day["2026-12-17"]["approved"], by_day["2026-12-17"]["in_review"]) == (
        2,
        1,
        1,
    )
    assert (by_day["2026-12-16"]["created"], by_day["2026-12-16"]["approved"], by_day["2026-12-16"]["in_review"]) == (
        2,
        0,
        1,
    )
    assert sum(d["created"] for d in trend if d["day"] < "2026-12-16") == 0


def test_utc_viewer_sees_the_midnight_case_one_day_earlier(container, monkeypatch) -> None:
    _seed(container, monkeypatch)
    by_day = {d["day"]: d for d in container.cases.case_trend(principal=None, days=7, utc_offset_minutes=0)}
    assert by_day["2026-12-16"]["in_review"] == 2  # case-t1 (21:30 UTC) and case-t3
    assert by_day["2026-12-17"]["created"] == 1  # case-t2 only


def test_trend_endpoint_shape(client) -> None:
    res = client.get("/api/v1/cases/trend", params={"days": 3, "utc_offset_minutes": 180})
    assert res.status_code == 200, res.text
    body = res.json()
    assert len(body) == 3
    assert set(body[0]) == {"day", "created", "approved", "in_review"}
    assert client.get("/api/v1/cases/trend", params={"days": 0}).status_code == 422
