"""Clinic billing statement: what a clinic owes for one calendar month of reports.

One approved report is one billable item, counted in the month of its FIRST approval
(``report_available_at``): an addendum or a re-approval is never billed again. The price is a
base per modality plus a surcharge per urgency, from the admin's price list. No money moves:
this is the statement an invoice is written from (screen + CSV). Counts and amounts only, no
patient data.
"""

from __future__ import annotations

import csv
import io
from collections import Counter
from datetime import date, datetime
from typing import Iterable

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.case import CaseRecord
from app.schemas.enums import CaseLifecycleStatus, Modality
from app.security.audit_insights import csv_cell
from app.services.app_settings_store import AppSettingsStore
from app.services.clinic_insights import _approved_at
from app.services.monthly_report import _bounds

PRIORITIES = ("normal", "high", "urgent", "stat")
MODALITIES = tuple(m.value for m in Modality)
MAX_PRICE = 1_000_000.0
_KEY = "billing:price_list"


class PriceList(BaseModel):
    """Base price per modality and surcharge per urgency, in one currency. Missing = 0."""

    model_config = ConfigDict(extra="forbid")

    currency: str = Field(default="TRY", min_length=3, max_length=3)
    base: dict[str, float] = Field(default_factory=dict)
    surcharge: dict[str, float] = Field(default_factory=dict)

    @field_validator("currency")
    @classmethod
    def _currency(cls, value: str) -> str:
        if not value.isalpha():
            raise ValueError("currency must be a three-letter code, e.g. TRY or EUR")
        return value.upper()

    @field_validator("base")
    @classmethod
    def _base(cls, value: dict[str, float]) -> dict[str, float]:
        return _prices(value, MODALITIES, "modality")

    @field_validator("surcharge")
    @classmethod
    def _surcharge(cls, value: dict[str, float]) -> dict[str, float]:
        return _prices(value, PRIORITIES, "priority")

    def unit_price(self, modality: str, priority: str) -> float:
        return round(self.base.get(modality, 0.0) + self.surcharge.get(priority, 0.0), 2)


def _prices(value: dict[str, float], allowed: tuple[str, ...], what: str) -> dict[str, float]:
    out: dict[str, float] = {}
    for key, price in value.items():
        if key not in allowed:
            raise ValueError(f"unknown {what} {key!r} (use {', '.join(allowed)})")
        if not 0 <= price <= MAX_PRICE:
            raise ValueError(f"{what} {key}: price must be between 0 and {MAX_PRICE:g}")
        out[key] = round(float(price), 2)
    return out


class PriceListStore:
    def __init__(self, store: AppSettingsStore) -> None:
        self._store = store

    def get(self) -> PriceList:
        row = self._store.get(_KEY)
        return PriceList.model_validate(row) if row else PriceList()

    def set(self, prices: PriceList, *, updated_by: str | None) -> PriceList:
        self._store.set(_KEY, prices.model_dump(), updated_by=updated_by)
        return self.get()


class StatementLine(BaseModel):
    model_config = ConfigDict(extra="forbid")

    modality: str
    priority: str
    reports: int
    unit_price: float
    amount: float


class BillingStatement(BaseModel):
    model_config = ConfigDict(extra="forbid")

    month: str  # YYYY-MM
    clinic_id: str
    clinic_name: str | None = None
    currency: str
    generated_at: datetime
    lines: list[StatementLine] = Field(default_factory=list)
    reports: int = 0
    total: float = 0.0
    # Lines whose price is 0: the price list has no price for them yet.
    unpriced_reports: int = 0


def build_statement(
    cases: Iterable[CaseRecord],
    *,
    clinic_id: str,
    month: date,
    prices: PriceList,
    now: datetime,
    clinic_name: str | None = None,
) -> BillingStatement:
    start, end = _bounds(month)
    counts: Counter[tuple[str, str]] = Counter()
    for case in cases:
        if case.clinic_id != clinic_id or case.status == CaseLifecycleStatus.CANCELLED:
            continue
        approved = _approved_at(case)
        if approved is None or not (start <= approved < end):
            continue
        priority: str = case.priority if case.priority in PRIORITIES else "normal"
        counts[(case.modality.value, priority)] += 1
    lines = []
    for (modality, priority), n in sorted(
        counts.items(), key=lambda kv: (MODALITIES.index(kv[0][0]), PRIORITIES.index(kv[0][1]))
    ):
        unit = prices.unit_price(modality, priority)
        lines.append(StatementLine(modality=modality, priority=priority, reports=n, unit_price=unit, amount=round(unit * n, 2)))
    return BillingStatement(
        month=f"{month:%Y-%m}",
        clinic_id=clinic_id,
        clinic_name=clinic_name,
        currency=prices.currency,
        generated_at=now,
        lines=lines,
        reports=sum(line.reports for line in lines),
        total=round(sum(line.amount for line in lines), 2),
        unpriced_reports=sum(line.reports for line in lines if line.unit_price == 0),
    )


def statement_csv(statement: BillingStatement) -> str:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["month", "clinic_id", "clinic_name", "modality", "priority", "reports", "unit_price", "amount", "currency"])
    for line in statement.lines:
        writer.writerow(
            [
                statement.month,
                csv_cell(statement.clinic_id),
                csv_cell(statement.clinic_name or ""),
                line.modality,
                line.priority,
                line.reports,
                f"{line.unit_price:.2f}",
                f"{line.amount:.2f}",
                statement.currency,
            ]
        )
    writer.writerow([statement.month, csv_cell(statement.clinic_id), csv_cell(statement.clinic_name or ""), "TOTAL", "", statement.reports, "", f"{statement.total:.2f}", statement.currency])
    return buf.getvalue()
