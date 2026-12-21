"""Correcting the modality or region of a sent imaging case before a specialist starts on it.

The region and modality choose the AI model, so a wrong choice gives a draft from the wrong
model. Until a specialist has saved or started the draft, the clinic may correct them; the
AI findings and draft made for the old choice are cleared, so they can never reach the
specialist or survive a failed new run, and a new analysis follows. Pure rules, tested on a
bare ``CaseRecord``; the service saves and starts the analysis.
"""

from __future__ import annotations

from fastapi import HTTPException, status

from app.http_errors import api_error
from app.schemas.case import CaseRecord, ImagingClassificationCorrection
from app.schemas.enums import CaseLifecycleStatus
from app.services.imaging_routing import assert_routable
from app.services.review_start import review_started

#: Sent and waiting (or the analysis failed): the only states the clinic may correct.
CORRECTABLE_STATUSES = frozenset(
    {CaseLifecycleStatus.AWAITING_REVIEW, CaseLifecycleStatus.MANUAL_REVIEW, CaseLifecycleStatus.FAILED}
)


def is_imaging_case(case: CaseRecord) -> bool:
    return bool(
        case.dicom_ingest_id
        or case.dicom_study
        or case.study.dicom_available
        or any(a.kind == "dicom" for a in case.attachment_refs)
    )


def classification_correctable(case: CaseRecord) -> bool:
    """Sent imaging case that no specialist has started and nothing approved belongs to."""
    draft = case.draft_report
    return (
        is_imaging_case(case)
        and case.status in CORRECTABLE_STATUSES
        and not review_started(case)
        and not (draft is not None and draft.immutable)
        and not any(v.immutable for v in (case.report_versions or []))
    )


def apply_classification_correction(case: CaseRecord, payload: ImagingClassificationCorrection) -> str:
    """Change modality/region and clear the old AI result; return "OLD → NEW" for the history.

    Raises 409 ``analysis_in_progress`` while an analysis runs, ``classification_locked``
    once a specialist started or the case is decided, ``no_change`` for the same values,
    and the routing codes of ``assert_routable`` for a pair the pipeline cannot analyse.
    """
    if case.status == CaseLifecycleStatus.ANALYZING:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=api_error("analysis_in_progress", "Wait for the running analysis to finish."),
        )
    if not classification_correctable(case):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=api_error(
                "classification_locked",
                "Only a sent imaging case no specialist has started can be corrected.",
            ),
        )
    if payload.modality == case.modality and payload.anatomical_region == case.anatomical_region:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=api_error("no_change", "Modality and region are already these."),
        )
    assert_routable(payload.modality, payload.anatomical_region)
    before = f"{case.modality.value}/{case.anatomical_region.value}"
    case.modality = payload.modality
    case.anatomical_region = payload.anatomical_region
    case.classification_source = "veterinarian"
    # The old result was made by the model of the old choice: it must not reach the specialist,
    # and a failed new run would otherwise bring the old draft back (analysis_application).
    case.structured_findings = None
    case.draft_report = None
    case.model_conflicts = None
    # Off the specialist's list until the new analysis gives a draft. The new analysis is
    # queued right after; if that cannot start, the vet sees a failed analysis and retries.
    case.status = CaseLifecycleStatus.FAILED
    return f"{before} → {case.modality.value}/{case.anatomical_region.value}"
