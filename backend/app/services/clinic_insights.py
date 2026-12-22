"""Clinic owner insights: weekly summary and radiologist performance, from real case records.

Works on the cases the owner can see (CaseSummary from the case listing, so the same
visibility rules apply) or on full CaseRecords.

Report time = awaiting_review_since (or created_at) → report_available_at (approval).
On time = report time within the SLA for the case priority (24 h urgent/STAT, else 48 h).
"""

from __future__ import annotations

import math
from collections.abc import Callable, Iterable
from datetime import datetime, timedelta, timezone
from typing import Optional

from pydantic import BaseModel, ConfigDict, Field

from app.review_sla import OPEN_REVIEW_STATUSES, is_urgent_priority, sla_hours_for
from app.schemas.case import CaseRecord, CaseSummary
from app.schemas.enums import CaseLifecycleStatus
from app.services.care_alerts import CareQuality, build_care_quality
from app.services.peer_review import PeerStats
from app.services.report_versioning import first_approver


class PeriodStats(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cases_created: int = 0
    reports_approved: int = 0
    avg_report_hours: Optional[float] = None
    on_time_rate: Optional[float] = None


class WeeklySummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    this_week: PeriodStats
    last_week: PeriodStats


class RadiologistPerformance(BaseModel):
    model_config = ConfigDict(extra="forbid")

    subject: str
    display_name: str
    approved_30d: int = 0
    avg_report_hours: Optional[float] = None
    on_time_rate: Optional[float] = None
    open_cases: int = 0
    overdue_cases: int = 0
    # Reports approved on each of the last 14 days, oldest first.
    daily_approved: list[int] = Field(default_factory=list)
    # Second reads of this radiologist's reports finished in the last 90 days.
    peer_reviewed_90d: int = 0
    peer_minor_90d: int = 0
    peer_major_90d: int = 0


class ClinicInsights(BaseModel):
    model_config = ConfigDict(extra="forbid")

    clinic_id: str
    generated_at: datetime
    weekly: WeeklySummary
    radiologists: list[RadiologistPerformance] = Field(default_factory=list)
    care: CareQuality = Field(default_factory=CareQuality)


def _aware(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _approved_at(case: CaseRecord | CaseSummary) -> datetime | None:
    """When the case's report was first approved. ``report_available_at`` is set on the first
    approval and never moves, so an approval stays in its period after a revision is opened,
    and a second approval of the same case is not counted again (one case, one report; #301)."""
    return _aware(case.report_available_at)


def _report_hours(case: CaseRecord | CaseSummary) -> float | None:
    done = _approved_at(case)
    start = _aware(case.first_report_since) or _aware(case.awaiting_review_since) or _aware(case.created_at)
    if done is None or start is None or done < start:
        return None
    return (done - start).total_seconds() / 3600


def _assignee(case: CaseRecord | CaseSummary) -> str | None:
    """Whose open work the case is now."""
    return (case.assigned_reviewer_id or "").strip().lower() or None


def _approver(case: CaseRecord | CaseSummary) -> str | None:
    """Who the approval at ``_approved_at`` is credited to: the first approver, whoever the case
    was assigned to later (#415). Only a case with no recorded approver uses its assignment."""
    who = first_approver(case) if isinstance(case, CaseRecord) else case.first_approved_by
    return who or _assignee(case)


def _period(cases: Iterable[CaseRecord | CaseSummary], start: datetime, end: datetime) -> PeriodStats:
    created = 0
    hours: list[float] = []
    on_time = 0
    for c in cases:
        made = _aware(c.created_at)
        if made is not None and start <= made < end:
            created += 1
        done = _approved_at(c)
        if done is None or not (start <= done < end):
            continue
        h = _report_hours(c)
        if h is None:
            continue
        hours.append(h)
        on_time += h <= sla_hours_for(c.priority)
    return PeriodStats(
        cases_created=created,
        reports_approved=len(hours),
        avg_report_hours=round(sum(hours) / len(hours), 1) if hours else None,
        on_time_rate=round(on_time / len(hours), 3) if hours else None,
    )


def build_clinic_insights(
    cases: Iterable[CaseRecord | CaseSummary],
    *,
    clinic_id: str,
    display_name: Callable[[str], str],
    radiologists: Iterable[str] = (),
    now: datetime | None = None,
    peer_stats: Optional[dict[str, PeerStats]] = None,
) -> ClinicInsights:
    now = now or datetime.now(timezone.utc)
    # The caller passes only the cases this owner may see.
    mine = [c for c in cases if c.status != CaseLifecycleStatus.CANCELLED]
    weekly = WeeklySummary(
        this_week=_period(mine, now - timedelta(days=7), now),
        last_week=_period(mine, now - timedelta(days=14), now - timedelta(days=7)),
    )

    rows: dict[str, dict] = {}

    def row_of(who: str) -> dict:
        return rows.setdefault(who, {"hours": [], "on_time": 0, "open": 0, "overdue": 0, "daily": [0] * 14})

    for s in radiologists:
        if s:
            row_of(s.strip().lower())
    since_30 = now - timedelta(days=30)
    day0 = (now - timedelta(days=13)).replace(hour=0, minute=0, second=0, microsecond=0)
    for c in mine:
        assignee = _assignee(c)
        if assignee and c.status in OPEN_REVIEW_STATUSES:
            work = row_of(assignee)
            work["open"] += 1
            due = _aware(c.review_due_at)
            if due is not None and due <= now:
                work["overdue"] += 1
        done, approver = _approved_at(c), _approver(c)
        if done is None or not approver:
            continue
        row = row_of(approver)
        idx = (done - day0).days
        if 0 <= idx < 14:
            row["daily"][idx] += 1
        if done < since_30:
            continue
        h = _report_hours(c)
        if h is None:
            continue
        row["hours"].append(h)
        row["on_time"] += h <= sla_hours_for(c.priority)

    peers: dict[str, PeerStats] = peer_stats or {}
    perf = [
        RadiologistPerformance(
            subject=who,
            display_name=display_name(who),
            approved_30d=len(r["hours"]),
            avg_report_hours=round(sum(r["hours"]) / len(r["hours"]), 1) if r["hours"] else None,
            on_time_rate=round(r["on_time"] / len(r["hours"]), 3) if r["hours"] else None,
            open_cases=r["open"],
            overdue_cases=r["overdue"],
            daily_approved=r["daily"],
            peer_reviewed_90d=peers.get(who, PeerStats()).reviewed_90d,
            peer_minor_90d=peers.get(who, PeerStats()).minor_90d,
            peer_major_90d=peers.get(who, PeerStats()).major_90d,
        )
        for who, r in rows.items()
    ]
    perf.sort(key=lambda p: (-p.approved_30d, p.display_name.lower()))
    return ClinicInsights(
        clinic_id=clinic_id,
        generated_at=now,
        weekly=weekly,
        radiologists=perf,
        care=build_care_quality(mine, now=now),
    )


class UsualReportTime(BaseModel):
    """How long reports took lately, for cases of one kind of priority."""

    model_config = ConfigDict(extra="forbid")

    reports: int
    # Half of the reports were ready within ``usual_hours``, four of five within ``most_hours``.
    usual_hours: int
    most_hours: int


USUAL_WINDOW_DAYS = 90
USUAL_MIN_REPORTS = 5  # fewer say nothing about the next one


def usual_report_time(
    cases: Iterable[CaseRecord | CaseSummary], *, urgent: bool, now: datetime | None = None
) -> UsualReportTime | None:
    """From the approved cases given (the caller's own view); None when there are too few."""
    since = (now or datetime.now(timezone.utc)) - timedelta(days=USUAL_WINDOW_DAYS)
    hours = sorted(
        h
        for c in cases
        if is_urgent_priority(c.priority) == urgent
        and (done := _approved_at(c)) is not None
        and done >= since
        and (h := _report_hours(c)) is not None
    )
    if len(hours) < USUAL_MIN_REPORTS:
        return None

    def within(share: float) -> int:
        """Whole hours, rounded up: never promise less than it took."""
        return max(1, math.ceil(hours[math.ceil(share * len(hours)) - 1]))

    return UsualReportTime(reports=len(hours), usual_hours=within(0.5), most_hours=within(0.8))
