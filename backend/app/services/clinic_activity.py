"""Which clinics use the service, and which are falling silent: the admin's customer overview.

Counts and times only, no patient data. A clinic is compared with its own previous 30 days.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from datetime import datetime, timedelta
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict

from app.review_sla import sla_hours_for
from app.schemas.case import CaseSummary
from app.schemas.enums import CaseLifecycleStatus
from app.services.clinic_insights import _approved_at, _aware, _report_hours

PERIOD_DAYS = 30
# Below this many cases in the previous period a drop is chance, not a trend.
SLOWING_MIN_CASES = 4

ClinicState = Literal["quiet", "slowing", "not_started", "active"]
_ORDER: dict[str, int] = {"quiet": 0, "slowing": 1, "not_started": 2, "active": 3}


class ClinicActivity(BaseModel):
    model_config = ConfigDict(extra="forbid")

    clinic_id: str
    name: Optional[str] = None
    owner_name: Optional[str] = None
    state: ClinicState
    cases_30d: int = 0
    cases_prev_30d: int = 0
    last_case_at: Optional[datetime] = None
    reports_30d: int = 0
    avg_report_hours: Optional[float] = None
    on_time_rate: Optional[float] = None


def _state(now_count: int, before: int, last: datetime | None) -> ClinicState:
    if last is None:
        return "not_started"
    if now_count == 0:
        return "quiet"
    if before >= SLOWING_MIN_CASES and now_count * 2 <= before:
        return "slowing"
    return "active"


def build_clinic_activity(
    recent: Iterable[CaseSummary],
    clinics: Mapping[str, str | None],
    *,
    last_case: Mapping[str, datetime],
    now: datetime,
) -> list[ClinicActivity]:
    """``recent``: cases active in the last two periods. ``last_case``: latest case of the clinics
    that sent nothing in them. Clinics that need attention come first."""
    start, before = now - timedelta(days=PERIOD_DAYS), now - timedelta(days=2 * PERIOD_DAYS)
    by_clinic: dict[str, list[CaseSummary]] = {cid: [] for cid in clinics}
    for c in recent:
        if c.clinic_id and c.status != CaseLifecycleStatus.CANCELLED:
            by_clinic.setdefault(c.clinic_id, []).append(c)
    out: list[ClinicActivity] = []
    for cid, cases in by_clinic.items():
        sent = [at for c in cases if (at := _aware(c.created_at)) is not None]
        this = sum(start <= at <= now for at in sent)
        previous = sum(before <= at < start for at in sent)
        timed = [
            (h, h <= sla_hours_for(c.priority))
            for c in cases
            if (done := _approved_at(c)) is not None and start <= done <= now and (h := _report_hours(c)) is not None
        ]
        last = max([*sent, *([last_case[cid]] if cid in last_case else [])], default=None)
        out.append(
            ClinicActivity(
                clinic_id=cid,
                owner_name=clinics.get(cid),
                state=_state(this, previous, last),
                cases_30d=this,
                cases_prev_30d=previous,
                last_case_at=last,
                reports_30d=len(timed),
                avg_report_hours=round(sum(h for h, _ in timed) / len(timed), 1) if timed else None,
                on_time_rate=round(sum(ok for _, ok in timed) / len(timed), 3) if timed else None,
            )
        )
    return sorted(out, key=lambda a: (_ORDER[a.state], -a.cases_prev_30d, -a.cases_30d, a.clinic_id))
