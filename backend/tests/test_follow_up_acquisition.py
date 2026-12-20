"""Eligibility boundaries for a follow-up's candidate imaging study."""

from datetime import datetime, timedelta, timezone

import pytest

from app.schemas.case import CaseRecord, FollowUpPlan
from app.schemas.dicom import DicomStudyMeta
from app.schemas.enums import AnatomicalRegion, CaseLifecycleStatus, Modality, Species
from app.services.care_alerts import follow_up_done_by, later_study_index

SET_AT = datetime(2026, 3, 1, 12, tzinfo=timezone.utc)


def study(case_id: str, *, created_at: datetime, acquisition_day: str | None, region=AnatomicalRegion.BRAIN,
          status=CaseLifecycleStatus.AWAITING_REVIEW, patient_id: str = "patient-1") -> CaseRecord:
    return CaseRecord(
        case_id=case_id,
        patient_name="Synthetic",
        patient_id=patient_id,
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=region,
        status=status,
        created_at=created_at,
        dicom_study=DicomStudyMeta(study_instance_uid=f"1.2.{case_id}", study_date=acquisition_day),
    )


def plan() -> CaseRecord:
    original = study("1", created_at=SET_AT - timedelta(days=7), acquisition_day="20260222",
                     status=CaseLifecycleStatus.APPROVED)
    original.follow_up = FollowUpPlan(set_at=SET_AT, due_date=SET_AT.date() + timedelta(weeks=4),
                                     weeks=4, set_by="expert@example.invalid")
    return original


@pytest.mark.parametrize(("acquisition", "eligible"), [
    ("20260228", False),
    ("20260301", True),
    ("20260302", True),
    ("20260230", True),  # invalid DA: the existing upload-time rule is retained
    (None, True),
])
def test_acquisition_day_eligibility(acquisition: str | None, eligible: bool) -> None:
    candidate = study("2", created_at=SET_AT + timedelta(hours=2), acquisition_day=acquisition)
    assert follow_up_done_by(plan(), later_study_index([candidate])) == ("2" if eligible else None)


@pytest.mark.parametrize("overrides", [
    {"created_at": SET_AT},
    {"created_at": SET_AT - timedelta(seconds=1)},
    {"region": AnatomicalRegion.THORAX},
    {"status": CaseLifecycleStatus.CREATED},
    {"status": CaseLifecycleStatus.CANCELLED},
    {"patient_id": "another-patient"},
])
def test_valid_new_acquisition_does_not_override_other_eligibility_rules(overrides: dict) -> None:
    fields = {"created_at": SET_AT + timedelta(hours=2), "acquisition_day": "20260302"}
    candidate = study("2", **(fields | overrides))
    assert follow_up_done_by(plan(), later_study_index([candidate])) is None


def test_historic_candidate_is_skipped_when_a_valid_control_study_also_exists() -> None:
    historic = study("2", created_at=SET_AT + timedelta(hours=1), acquisition_day="20260228")
    control = study("3", created_at=SET_AT + timedelta(hours=2), acquisition_day="20260301")
    assert follow_up_done_by(plan(), later_study_index([historic, control])) == "3"
