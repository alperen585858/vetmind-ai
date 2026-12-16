"""Case list as CSV for the clinic's own records (#343), built on the server.

Same columns as the list screen's former browser export: Excel-friendly (UTF-8 BOM, ``;``
separator, CRLF). A cell a spreadsheet would run as a formula (``= + - @``, tab, CR) gets a
leading ``'`` so an imported patient or owner name cannot execute.

Labels are kept here in Turkish and English, in step with ``src/i18n`` (cases.csv.*,
status.*, species.*, regionName.*, priority.*).
"""

from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from typing import Iterable, Iterator, Literal, Optional

from app.schemas.case import CaseSummary

Lang = Literal["tr", "en"]

_FORMULA_START = re.compile(r"^[=+\-@\t\r]")
_QUOTE = re.compile(r'[";\n\r]')

_HEADERS: dict[str, tuple[str, ...]] = {
    "tr": (
        "Vaka no",
        "Hasta",
        "Tür",
        "Irk",
        "Hayvan sahibi",
        "Modalite",
        "Bölge",
        "Durum",
        "Öncelik",
        "Gönderim",
        "Gönderen",
        "Uzman",
        "Onay tarihi",
    ),
    "en": (
        "Case no",
        "Patient",
        "Species",
        "Breed",
        "Owner",
        "Modality",
        "Region",
        "Status",
        "Priority",
        "Submitted",
        "Submitted by",
        "Specialist",
        "Approved",
    ),
}

_STATUS: dict[str, dict[str, str]] = {
    "tr": {
        "created": "Taslak",
        "awaiting_classification_confirmation": "Taslak",
        "analyzing": "AI Analizi",
        "awaiting_review": "Uzman İncelemesinde",
        "manual_review": "Manuel İnceleme",
        "approved": "Onaylandı",
        "rejected": "Reddedildi",
        "revision_requested": "Revizyon İstendi",
        "failed": "Analiz Başarısız",
        "cancelled": "İptal edildi",
    },
    "en": {
        "created": "Draft",
        "awaiting_classification_confirmation": "Draft",
        "analyzing": "AI Analysis",
        "awaiting_review": "Under Specialist Review",
        "manual_review": "Manual Review",
        "approved": "Approved",
        "rejected": "Rejected",
        "revision_requested": "Revision Requested",
        "failed": "Analysis Failed",
        "cancelled": "Cancelled",
    },
}

_SPECIES = {
    "tr": {"canine": "Köpek", "feline": "Kedi", "other": "Diğer"},
    "en": {"canine": "Dog", "feline": "Cat", "other": "Other"},
}

_REGION = {
    "tr": {
        "BRAIN": "Beyin",
        "CERVICAL": "Servikal",
        "THORAX": "Toraks",
        "THORACOLUMBAR": "Torakolomber",
        "OTHER": "Diğer bölge",
        "UNKNOWN": "Bölge belirsiz",
    },
    "en": {
        "BRAIN": "Brain",
        "CERVICAL": "Cervical",
        "THORAX": "Thorax",
        "THORACOLUMBAR": "Thoracolumbar",
        "OTHER": "Other region",
        "UNKNOWN": "Region unclear",
    },
}

_PRIORITY = {
    "tr": {"stat": "STAT", "urgent": "Acil", "high": "Yüksek", "normal": "Normal"},
    "en": {"stat": "STAT", "urgent": "Urgent", "high": "High", "normal": "Normal"},
}


def csv_cell(value: object) -> str:
    text = "" if value is None else str(value)
    if _FORMULA_START.match(text):
        text = "'" + text
    if _QUOTE.search(text):
        text = '"' + text.replace('"', '""') + '"'
    return text


def _value(raw: object) -> str:
    return str(getattr(raw, "value", raw) or "")


def _when(value: Optional[datetime], offset: timedelta) -> str:
    if value is None:
        return ""
    at = value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)
    return (at + offset).strftime("%Y-%m-%d %H:%M")


def _plain(text: Optional[str]) -> str:
    """Placeholder dashes the forms store for "unknown" are left empty."""
    value = (text or "").strip()
    return "" if value in {"—", "-"} else value


def case_number(case_id: str) -> str:
    """Same display number as the case list (``case-abc`` → ``VM-ABC``)."""
    return re.sub(r"^case-", "VM-", case_id).upper()


def csv_row(row: CaseSummary, lang: Lang, offset: timedelta) -> list[str]:
    status = _value(row.status)
    approved = row.report_available_at if status == "approved" else None
    return [
        case_number(row.case_id),
        row.patient_name,
        _SPECIES[lang].get(_value(row.species), _value(row.species)),
        _plain(row.breed),
        _plain(row.owner_contact_name),
        _value(row.modality),
        _REGION[lang].get(_value(row.anatomical_region), _value(row.anatomical_region)),
        _STATUS[lang].get(status, status),
        _PRIORITY[lang].get(row.priority or "normal", row.priority or ""),
        _when(row.created_at, offset),
        row.submitted_by_name or row.owner_subject or "",
        (row.assigned_reviewer_name or row.assigned_reviewer_id or "") if row.assigned_reviewer_id else "",
        _when(approved, offset),
    ]


def iter_csv(rows: Iterable[CaseSummary], *, lang: Lang = "tr", utc_offset_minutes: int = 0) -> Iterator[str]:
    """CSV text in chunks: the header first, then one line per case."""
    offset = timedelta(minutes=utc_offset_minutes)
    yield "﻿" + ";".join(csv_cell(h) for h in _HEADERS[lang]) + "\r\n"
    for row in rows:
        yield ";".join(csv_cell(v) for v in csv_row(row, lang, offset)) + "\r\n"
