"""Correcting a case's patient details and history after it was sent (before the decision).

Pure rules, kept apart from the service so they can be tested on a bare ``CaseRecord``.
An approved version never changes: once the specialist has decided, the vet adds a clinical
note instead. Species steers the analysis, so it is fixed once an analysis has started.
"""

from __future__ import annotations

from fastapi import HTTPException, status

from app.http_errors import api_error
from app.schemas.case import CasePatientInfoUpdate, CaseRecord
from app.schemas.clinical import StructuredClinicalHistory
from app.schemas.enums import CaseLifecycleStatus

#: The clinic side of a case. The specialist reads the history; correcting it is the clinic's.
CORRECTING_ROLES = frozenset({"vet", "clinic_owner", "admin", "demo", "service"})

_DECIDED = frozenset({CaseLifecycleStatus.APPROVED, CaseLifecycleStatus.REJECTED, CaseLifecycleStatus.CANCELLED})

#: Payload fields stored on the case itself; the rest live in the structured history.
_CASE_FIELDS = ("patient_name", "species", "breed", "patient_age_years", "clinical_history")
_HISTORY_FIELDS = ("sex", "weight_kg", "neutered", "complaint", "medications")
#: Cleared with ``null`` is refused for these.
_REQUIRED = frozenset({"patient_name", "species"})


def _clean(value: object) -> object:
    # Plain text only: Species is a str-based enum and must stay an enum member on the case.
    if type(value) is str:
        stripped = value.strip()
        return stripped or None
    return value


def analysis_started(case: CaseRecord) -> bool:
    return bool(case.latest_job_id or case.structured_findings or case.draft_report or case.report_versions)


def correction_locked(case: CaseRecord) -> bool:
    """True once the specialist has decided (or the case was cancelled): the record is final."""
    draft = case.draft_report
    return case.status in _DECIDED or bool(draft is not None and draft.immutable)


def apply_patient_info(case: CaseRecord, payload: CasePatientInfoUpdate) -> list[str]:
    """Apply the fields sent; return the names of those that really changed (in payload order).

    Raises 409 ``case_locked`` after the decision and ``species_locked`` once an analysis
    started, 422 ``field_required`` when a required field is cleared.
    """
    if correction_locked(case):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=api_error("case_locked", "The specialist has decided; add a clinical note instead."),
        )
    sent = [f for f in CasePatientInfoUpdate.model_fields if f in payload.model_fields_set]
    history = case.clinical_history_structured or StructuredClinicalHistory()
    # Check every field first, then change the case: a refused request leaves it untouched.
    updates: list[tuple[str, object]] = []
    for field in sent:
        value = _clean(getattr(payload, field))
        if value is None and field in _REQUIRED:
            raise HTTPException(
                status_code=422,
                detail=api_error("field_required", f"{field} cannot be empty."),
            )
        current = getattr(case, field) if field in _CASE_FIELDS else getattr(history, field)
        if current == value:
            continue
        if field == "species" and analysis_started(case):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error("species_locked", "The analysis used this species; it can no longer change."),
            )
        updates.append((field, value))
    history_updates = {f: v for f, v in updates if f not in _CASE_FIELDS}
    for field, value in updates:
        if field in _CASE_FIELDS:
            setattr(case, field, value)
    if history_updates:
        case.clinical_history_structured = history.model_copy(update=history_updates)
    return [field for field, _ in updates]
