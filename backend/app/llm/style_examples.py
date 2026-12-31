"""Expert report style examples: approved reports the radiologist marked for training.

They show the model how an expert writes (structure, level of detail, phrasing) for the same
region and modality. They come from OTHER patients, so they are never evidence: the prompt says
so, they are not citable, and the same patient / study is always excluded. They come from the
SAME clinic only: a clinic's reports never go into another clinic's prompt (which may be sent to
an outside model).
"""

from __future__ import annotations

from typing import Iterable

from app.ai_modules import module_for
from app.llm.privacy import case_known_values, redact_personal_data
from app.schemas.case import CaseRecord
from app.schemas.enums import CaseLifecycleStatus
from app.schemas.report import ReportStatus
from app.services.case_columns import CaseQuery

MAX_EXAMPLES = 1
MAX_EXAMPLE_CHARS = 3500


def _value(raw: object) -> str:
    return str(getattr(raw, "value", raw) or "")


def _study_uid(case: CaseRecord) -> str:
    return case.dicom_study.study_instance_uid if case.dicom_study is not None else ""


def _same_patient(a: CaseRecord, b: CaseRecord) -> bool:
    if a.patient_id and a.patient_id == b.patient_id:
        return True
    if _study_uid(a) and _study_uid(a) == _study_uid(b):
        return True
    name = (a.patient_name or "").strip().lower()
    return bool(name) and name == (b.patient_name or "").strip().lower() and (a.breed or "") == (b.breed or "")


def _in_module(case: CaseRecord) -> bool:
    """A case of an AI module learns from its own species only (app/ai_modules.py)."""
    return module_for(species=case.species, region=case.anatomical_region, modality=case.modality) is not None


def _eligible(candidate: CaseRecord, case: CaseRecord) -> bool:
    draft = candidate.draft_report
    return (
        candidate.case_id != case.case_id
        and (candidate.clinic_id or None) == (case.clinic_id or None)
        and candidate.training_opt_in
        and not candidate.demo_seed
        and draft is not None
        and draft.status == ReportStatus.APPROVED
        and _value(candidate.anatomical_region) == _value(case.anatomical_region)
        and _value(candidate.modality) == _value(case.modality)
        and (not _in_module(case) or _value(candidate.species) == _value(case.species))
        and not _same_patient(candidate, case)
    )


def example_text(case: CaseRecord) -> str:
    """Findings + impression of an approved report, with names redacted, capped in length."""
    draft = case.draft_report
    assert draft is not None
    known = case_known_values(case)
    parts = []
    for label, section in (("findings", draft.findings), ("impression", draft.impression)):
        text = (section.text or "").strip()
        if text:
            parts.append(f"{label}:\n{redact_personal_data(text, known=known).text}")
    text = "\n\n".join(parts)
    return text if len(text) <= MAX_EXAMPLE_CHARS else text[:MAX_EXAMPLE_CHARS].rsplit("\n", 1)[0] + "\n…"


def select_style_examples(
    cases: Iterable[CaseRecord], case: CaseRecord, *, limit: int = MAX_EXAMPLES,
) -> list[tuple[str, str]]:
    """``[(case_id, text)]`` — same region and modality, same species first, newest first."""
    pool = [c for c in cases if _eligible(c, case)]
    pool.sort(
        key=lambda c: (
            _value(c.species) == _value(case.species),
            c.training_marked_at or c.updated_at,
        ),
        reverse=True,
    )
    return [(c.case_id, example_text(c)) for c in pool[:limit]]


def style_example_candidates(repo, case: CaseRecord) -> list[CaseRecord]:  # noqa: ANN001 — CaseRepository
    """Approved cases of the same modality, read with an indexed query instead of every case.

    ``select_style_examples`` still applies the full rule (clinic, region, training opt-in,
    patient); a case without a clinic is matched there against cases without one.
    """
    modality = _value(case.modality)
    return repo.query_cases(
        CaseQuery(
            statuses=frozenset({CaseLifecycleStatus.APPROVED.value}),
            modalities=frozenset({modality}) if modality else None,
            clinic_ids=frozenset({case.clinic_id}) if case.clinic_id else None,
        )
    )
