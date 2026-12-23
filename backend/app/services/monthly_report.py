"""Monthly clinic quality report: one calendar month of reporting speed, urgent-result
handling, follow-ups and second reads, for the clinic owner (screen + CSV download).

Counts and times only: no patient names or clinical text, so the file can be shared with
practice management without exposing health data.
"""

from __future__ import annotations

import csv
import io
from collections import Counter
from datetime import date, datetime, timezone
from typing import Callable, Iterable, Optional

from pydantic import BaseModel, ConfigDict, Field

from app.clock import CLINIC_TZ, clinic_time
from app.review_sla import sla_hours_for
from app.schemas.case import CaseRecord
from app.schemas.enums import CaseLifecycleStatus
from app.security.audit_insights import csv_cell
from app.services.care_alerts import follow_up_done_by, later_study_index
from app.services.clinic_insights import PeriodStats, _approved_at, _approver, _aware, _period, _report_hours


class RadiologistMonth(BaseModel):
    model_config = ConfigDict(extra="forbid")

    subject: str
    display_name: str
    approved: int = 0
    avg_report_hours: Optional[float] = None
    on_time_rate: Optional[float] = None
    peer_reviewed: int = 0
    peer_minor: int = 0
    peer_major: int = 0


class MonthlyReport(BaseModel):
    """One month of the clinic's own cases (cancelled cases left out)."""

    model_config = ConfigDict(extra="forbid")

    month: str  # YYYY-MM
    clinic_id: str
    generated_at: datetime
    totals: PeriodStats
    urgent_cases: int = 0
    by_modality: dict[str, int] = Field(default_factory=dict)
    critical_flagged: int = 0
    critical_acknowledged: int = 0
    critical_ack_median_minutes: Optional[float] = None
    follow_ups_planned: int = 0
    follow_ups_due: int = 0
    follow_ups_done: int = 0
    follow_ups_dismissed: int = 0
    peer_reviewed: int = 0
    peer_agree: int = 0
    peer_minor: int = 0
    peer_major: int = 0
    radiologists: list[RadiologistMonth] = Field(default_factory=list)


def parse_month(value: str) -> date:
    """``YYYY-MM`` → first day of that month (ValueError on anything else)."""
    year, month = value.split("-")
    if len(year) != 4 or len(month) != 2:
        raise ValueError(value)
    return date(int(year), int(month), 1)


def _bounds(first: date) -> tuple[datetime, datetime]:
    """The month as the clinic's calendar has it, not as UTC has it."""
    nxt = date(first.year + (first.month == 12), first.month % 12 + 1, 1)
    start = datetime(first.year, first.month, 1, tzinfo=CLINIC_TZ)
    return start, datetime(nxt.year, nxt.month, 1, tzinfo=CLINIC_TZ)


def _median(values: list[float]) -> Optional[float]:
    if not values:
        return None
    values = sorted(values)
    mid = len(values) // 2
    return round(values[mid] if len(values) % 2 else (values[mid - 1] + values[mid]) / 2, 1)


def build_monthly_report(
    cases: Iterable[CaseRecord],
    *,
    clinic_id: str,
    month: date,
    display_name: Callable[[str], str],
    now: datetime | None = None,
) -> MonthlyReport:
    now = now or datetime.now(timezone.utc)
    start, end = _bounds(month)
    mine = [c for c in cases if c.clinic_id == clinic_id and c.status != CaseLifecycleStatus.CANCELLED]
    index = later_study_index(mine)
    report = MonthlyReport(
        month=f"{month.year:04d}-{month.month:02d}",
        clinic_id=clinic_id,
        generated_at=now,
        totals=_period(mine, start, end),
    )

    modalities: Counter[str] = Counter()
    ack_minutes: list[float] = []
    rows: dict[str, dict] = {}

    def row(who: str) -> dict:
        return rows.setdefault(who, {"hours": [], "on_time": 0, "peer": 0, "minor": 0, "major": 0})

    for c in mine:
        made = _aware(c.created_at)
        if made is not None and start <= made < end:
            modalities[str(getattr(c.modality, "value", c.modality) or "unknown").upper()] += 1
            report.urgent_cases += c.priority in ("urgent", "stat")

        done = _approved_at(c)
        who = _approver(c)
        if done is not None and start <= done < end and who:
            h = _report_hours(c)
            if h is not None:
                r = row(who)
                r["hours"].append(h)
                r["on_time"] += h <= sla_hours_for(c.priority)

        cf = c.critical_finding
        if cf is not None and start <= _aware(cf.flagged_at) < end:  # type: ignore[operator]
            report.critical_flagged += 1
            if cf.acknowledged_at is not None:
                report.critical_acknowledged += 1
                ack_minutes.append(max(0.0, (cf.acknowledged_at - cf.flagged_at).total_seconds() / 60))

        plan = c.follow_up
        if plan is not None:
            if start <= _aware(plan.set_at) < end:  # type: ignore[operator]
                report.follow_ups_planned += 1
            if start.date() <= plan.due_date < end.date():
                report.follow_ups_due += 1
                if follow_up_done_by(c, index) is not None:
                    report.follow_ups_done += 1
                elif plan.dismissed_at is not None:
                    report.follow_ups_dismissed += 1

        pr = c.peer_review
        if pr is not None and pr.completed_at is not None and start <= _aware(pr.completed_at) < end:  # type: ignore[operator]
            report.peer_reviewed += 1
            report.peer_agree += pr.score == "agree"
            report.peer_minor += pr.score == "minor"
            report.peer_major += pr.score == "major"
            if pr.original_reviewer_id:
                r = row(pr.original_reviewer_id.lower())
                r["peer"] += 1
                r["minor"] += pr.score == "minor"
                r["major"] += pr.score == "major"

    report.by_modality = dict(sorted(modalities.items()))
    report.critical_ack_median_minutes = _median(ack_minutes)
    report.radiologists = sorted(
        (
            RadiologistMonth(
                subject=who,
                display_name=display_name(who),
                approved=len(r["hours"]),
                avg_report_hours=round(sum(r["hours"]) / len(r["hours"]), 1) if r["hours"] else None,
                on_time_rate=round(r["on_time"] / len(r["hours"]), 3) if r["hours"] else None,
                peer_reviewed=r["peer"],
                peer_minor=r["minor"],
                peer_major=r["major"],
            )
            for who, r in rows.items()
        ),
        key=lambda x: (-x.approved, x.display_name.lower()),
    )
    return report


def _pct(rate: Optional[float]) -> str:
    return "" if rate is None else f"{round(rate * 100)}%"


def _num(value: Optional[float]) -> str:
    return "" if value is None else f"{value:g}"


def monthly_report_csv(report: MonthlyReport) -> str:
    """Excel-friendly CSV (UTF-8 BOM, semicolons) in Turkish, like the case list export."""
    out = io.StringIO()
    w = csv.writer(out, delimiter=";")
    t = report.totals
    w.writerow(["VetMind AI aylık kalite raporu", report.month])
    w.writerow(["Oluşturulma", clinic_time(report.generated_at).strftime("%Y-%m-%d %H:%M")])
    w.writerow([])
    w.writerow(["Bölüm", "Ölçüt", "Değer"])
    rows: list[tuple[str, str, str]] = [
        ("Vakalar", "Gönderilen vaka", str(t.cases_created)),
        ("Vakalar", "Acil vaka", str(report.urgent_cases)),
        *[("Vakalar", f"Modalite: {m}", str(n)) for m, n in report.by_modality.items()],
        ("Raporlama", "Onaylanan rapor", str(t.reports_approved)),
        ("Raporlama", "Ortalama rapor süresi (saat)", _num(t.avg_report_hours)),
        ("Raporlama", "Süresinde onaylanan", _pct(t.on_time_rate)),
        ("Kritik bulgu", "Bildirilen", str(report.critical_flagged)),
        ("Kritik bulgu", "Klinikçe okunan", str(report.critical_acknowledged)),
        ("Kritik bulgu", "Okunma süresi medyanı (dk)", _num(report.critical_ack_median_minutes)),
        ("Kontrol çekimi", "Önerilen", str(report.follow_ups_planned)),
        ("Kontrol çekimi", "Bu ay vadesi gelen", str(report.follow_ups_due)),
        ("Kontrol çekimi", "Yapılan", str(report.follow_ups_done)),
        ("Kontrol çekimi", "Gerek görülmeyen", str(report.follow_ups_dismissed)),
        ("İkinci okuma", "Tamamlanan", str(report.peer_reviewed)),
        ("İkinci okuma", "Katılıyorum", str(report.peer_agree)),
        ("İkinci okuma", "Küçük fark", str(report.peer_minor)),
        ("İkinci okuma", "Önemli fark", str(report.peer_major)),
    ]
    w.writerows(rows)
    w.writerow([])
    w.writerow(
        ["Radyolog", "Onaylanan", "Ort. süre (saat)", "Süresinde", "İkinci okuma", "Küçük fark", "Önemli fark"]
    )
    for r in report.radiologists:
        w.writerow(
            [
                csv_cell(r.display_name),  # names are typed by people: no live formulas
                r.approved,
                _num(r.avg_report_hours),
                _pct(r.on_time_rate),
                r.peer_reviewed,
                r.peer_minor,
                r.peer_major,
            ]
        )
    return "﻿" + out.getvalue()
