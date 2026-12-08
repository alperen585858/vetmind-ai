"""Create patient records for cases that predate them (issue #108).

Cases are grouped by clinic + name + species (accent/case-insensitive). A group becomes one
patient only when it is unambiguous: if the same name and species in a clinic come with
different breeds or different owners (contact e-mail, else name), it may be two animals, so the
group is reported and left alone. Cases without breed or owner do not count as a conflict. Nothing is
merged into an *existing* patient record either; those links stay a vet's decision (a group
whose name and species already have a patient record in that clinic is reported and skipped).
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field

from app.schemas.case import CaseRecord
from app.schemas.patient import PatientRecord
from app.services.patient_service import fold

_ALL = object()


@dataclass
class BackfillReport:
    created: int = 0
    linked_cases: int = 0
    # (clinic_id, patient name, species, breeds seen, distinct owners seen) for groups left alone.
    ambiguous: list[tuple[str | None, str, str, list[str], int]] = field(default_factory=list)
    # (clinic_id, patient name, species, case count): a patient record with this name exists.
    existing: list[tuple[str | None, str, str, int]] = field(default_factory=list)
    # (clinic_id, patient name, species, case count) of the records created (or to be created).
    planned: list[tuple[str | None, str, str, int]] = field(default_factory=list)


def _group_key(case: CaseRecord) -> tuple[str | None, str, str]:
    species = case.species.value if hasattr(case.species, "value") else str(case.species)
    return (case.clinic_id, fold(case.patient_name), species)


def _owner_key(case: CaseRecord) -> str:
    """Who the animal belongs to, as far as the case says: e-mail first, else name ('' = unknown)."""
    return fold(case.owner_contact_email) or fold(case.owner_contact_name)


def _species(value) -> str:
    return value.value if hasattr(value, "value") else str(value)


def backfill_patients(cases_repo, patient_store, *, dry_run: bool = False, clinic_id=_ALL) -> BackfillReport:
    """``clinic_id`` limits the run to one clinic (default: every clinic)."""
    report = BackfillReport()
    groups: dict[tuple[str | None, str, str], list[CaseRecord]] = defaultdict(list)
    for case in cases_repo.list_cases():
        if case.patient_id or not fold(case.patient_name):
            continue
        if clinic_id is not _ALL and case.clinic_id != clinic_id:
            continue
        groups[_group_key(case)].append(case)
    on_file = {
        (p.clinic_id, fold(p.name), _species(p.species)) for p in patient_store.list() if p.merged_into is None
    }

    for key, cases in sorted(groups.items(), key=lambda kv: str(kv[0])):
        clinic, _name, species = key
        breeds = sorted({fold(c.breed) for c in cases if fold(c.breed)})
        owners = {_owner_key(c) for c in cases} - {""}
        if len(breeds) > 1 or len(owners) > 1:
            report.ambiguous.append((clinic, cases[0].patient_name, species, breeds, len(owners)))
            continue
        if key in on_file:
            report.existing.append((clinic, cases[0].patient_name, species, len(cases)))
            continue
        first = min(cases, key=lambda c: c.created_at)
        dicom_ids = list(
            dict.fromkeys(
                c.dicom_study.patient_id_synthetic.strip()
                for c in cases
                if c.dicom_study and c.dicom_study.patient_id_synthetic and c.dicom_study.patient_id_synthetic.strip()
            )
        )[-20:]
        patient = PatientRecord(
            clinic_id=clinic,
            owner_subject=first.owner_subject,
            name=" ".join(first.patient_name.split())[:120],
            species=first.species,
            breed=next((c.breed for c in cases if c.breed), None),
            dicom_patient_ids=dicom_ids,
            created_at=first.created_at,
        )
        report.created += 1
        report.linked_cases += len(cases)
        report.planned.append((clinic, patient.name, species, len(cases)))
        if dry_run:
            continue
        patient_store.save(patient)
        for case in cases:
            cases_repo.save_case(case.model_copy(update={"patient_id": patient.patient_id}))
    return report
