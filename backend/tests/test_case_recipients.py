"""Notices for cases without an owner never leave the demo clinic (Beyza review follow-up)."""

from __future__ import annotations

from types import SimpleNamespace

from app.services.case_recipients import DEMO_VET, demo_vet_fallback, submitting_vet


def _case(**kw):
    return SimpleNamespace(**kw)


def test_owner_is_the_only_recipient() -> None:
    assert submitting_vet(_case(owner_subject="dr@klinik.com", clinic_id="c1")) == ["dr@klinik.com"]


def test_unscoped_or_demo_clinic_rows_fall_back_to_demo_vet() -> None:
    assert submitting_vet(_case(owner_subject=None, clinic_id=None)) == [DEMO_VET]
    assert submitting_vet(_case(owner_subject=None, clinic_id="clinic-demo-a")) == [DEMO_VET]


def test_other_clinics_never_reach_demo_vet() -> None:
    assert submitting_vet(_case(owner_subject=None, clinic_id="clinic-real")) == []
    assert demo_vet_fallback("clinic-demo-b") == []
