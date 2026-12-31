"""Is a case inside an open AI module (app/ai_modules.py), by its form and by its files."""

from __future__ import annotations

import re

from app.ai_modules import module_for
from app.dicom.classifier import header_region
from app.schemas.case import CaseRecord

OUTSIDE_AI_MODULE = "OUTSIDE_AI_MODULE"
TAG_SPECIES_MISMATCH = "TAG_SPECIES_MISMATCH"
TAG_REGION_MISMATCH = "TAG_REGION_MISMATCH"

# Whole words only: "DOG" is also the start of the surname Doğan.
_SPECIES_WORDS = {
    "canine": re.compile(r"\b(?:canine|canis|dogs?|köpek|kopek)\b", re.I),
    "feline": re.compile(r"\b(?:feline|felis|cats?|kedi)\b", re.I),
    "human": re.compile(r"\b(?:human|homo sapiens|insan)\b", re.I),
}


def _species_conflict(case: CaseRecord) -> bool:
    study = case.dicom_study
    if study is None:
        return False
    # The species tag first; without a usable one, the descriptions. Never the patient name.
    descriptions = " ".join(
        filter(None, [study.study_description, *(s.series_description for s in study.series)])
    )
    for text in (study.patient_species or "", descriptions):
        named = {name for name, words in _SPECIES_WORDS.items() if words.search(text.replace("_", " "))}
        if named:
            return case.species.value not in named
    return False


def outside_reasons(case: CaseRecord, open_modules: frozenset[str] | None) -> tuple[str, ...]:
    """Why the AI must not read this case; empty when it may. ``None`` = no limit."""
    if open_modules is None:
        return ()
    module = module_for(species=case.species, region=case.anatomical_region, modality=case.modality)
    if module is None or module.module_id not in open_modules:
        return (OUTSIDE_AI_MODULE,)
    reasons = []
    if _species_conflict(case):
        reasons.append(TAG_SPECIES_MISMATCH)
    named_region = header_region(case.dicom_study) if case.dicom_study is not None else None
    if named_region is not None and named_region != case.anatomical_region:
        reasons.append(TAG_REGION_MISMATCH)
    return tuple(reasons)
