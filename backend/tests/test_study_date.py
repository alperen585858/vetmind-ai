"""Regression coverage for strict DICOM calendar semantics and patient birth dates."""

from datetime import date, timedelta

import pytest
from pydantic import ValidationError

from app.clock import utcnow
from app.dicom.study_date import parse_study_date
from app.schemas.patient import PatientCreate, PatientUpdate


@pytest.mark.parametrize("raw", [None, "", "20260230", "20261301", "20260001", "20260100", "20250229",
                                 "00000101", "2026011", "２０２６０１０１", "2026-01-01"])
def test_invalid_dates_are_not_normalized(raw: str | None) -> None:
    assert parse_study_date(raw) is None


def test_valid_calendar_dates() -> None:
    assert parse_study_date("20240229") == date(2024, 2, 29)
    assert parse_study_date("00990101") == date(99, 1, 1)


def test_birth_date_optional_but_not_future() -> None:
    today = utcnow().date()
    tomorrow = today + timedelta(days=1)
    assert PatientCreate(name="Pamuk", species="feline", birth_date=today).birth_date == today
    assert PatientUpdate(birth_date=None).birth_date is None
    with pytest.raises(ValidationError):
        PatientCreate(name="Pamuk", species="feline", birth_date=tomorrow)
    with pytest.raises(ValidationError):
        PatientUpdate(birth_date=tomorrow)
    with pytest.raises(ValidationError):
        PatientUpdate.model_validate({"birth_date": "2026-02-30"})
