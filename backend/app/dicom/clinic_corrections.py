"""Learn from a clinic's own classification corrections (ISS-CLS-03).

When a veterinarian overrides the suggested modality / region on confirm, a
``ClassificationCorrectionEvent`` is stored. This module reads those events back: if the
same clinic has corrected studies with the *same DICOM header text* to the same answer
at least ``MIN_AGREEING`` times, the next such study is suggested that way.

Rules that keep this safe:
- Only the clinic's own corrections count (clinics name their protocols differently).
- The header key is a hash of the descriptive tags (study / series description, body
  part, modality). Patient name is never part of it and the hash stores no PHI. A study
  with no descriptive text gets no key: "MR" alone would match every MR study.
- The learned answer must hold a clear majority of that key's corrections; when experts
  disagree, nothing is learned.
- The suggestion always still needs confirmation; this never auto-confirms a case.
"""

from __future__ import annotations

import hashlib
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass

from app.dicom.classifier import MODALITY_TR, REGION_TR, _normalize
from app.schemas.dicom import ClassificationSignal, ClassificationSuggestion, DicomStudyMeta
from app.schemas.enums import AnatomicalRegion, ClassificationConfidence, Modality

MIN_AGREEING = 2


def header_key(study: DicomStudyMeta | None) -> str | None:
    """Stable, PHI-free key for "studies whose headers read the same"."""
    if study is None:
        return None
    descriptive: set[str] = set()
    if study.study_description:
        descriptive.add(f"STUDY:{_normalize(study.study_description)}")
    modalities: set[str] = set()
    for series in study.series:
        if series.modality is not None:
            modalities.add(series.modality.value)
        if series.body_part_examined:
            descriptive.add(f"BODY:{_normalize(series.body_part_examined)}")
        if series.series_description:
            descriptive.add(f"SERIES:{_normalize(series.series_description)}")
    descriptive = {d for d in descriptive if d.split(":", 1)[1].strip()}
    if not descriptive:
        return None
    text = "|".join(sorted(descriptive | {f"MOD:{m}" for m in modalities}))
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:24]


@dataclass(frozen=True)
class LearnedClassification:
    modality: Modality
    region: AnatomicalRegion
    agreeing: int
    total: int


def learn_from_corrections(events: Iterable[object], *, key: str | None) -> LearnedClassification | None:
    """The clinic's agreed answer for this header key, or None."""
    if not key:
        return None
    answers: Counter[tuple[str, str]] = Counter()
    for event in events:
        if getattr(event, "event_kind", "") != "classification_correction":
            continue
        if getattr(event, "header_key", None) != key:
            continue
        answers[(event.confirmed_modality, event.confirmed_anatomical_region)] += 1  # type: ignore[attr-defined]
    if not answers:
        return None
    (modality, region), agreeing = answers.most_common(1)[0]
    total = sum(answers.values())
    if agreeing < MIN_AGREEING or agreeing * 2 <= total:
        return None
    try:
        return LearnedClassification(Modality(modality), AnatomicalRegion(region), agreeing, total)
    except ValueError:  # an enum value that no longer exists
        return None


def apply_learned(
    suggestion: ClassificationSuggestion, learned: LearnedClassification | None
) -> ClassificationSuggestion:
    """Suggest the clinic's agreed answer; still needs the veterinarian's confirmation."""
    if learned is None:
        return suggestion
    if (
        learned.modality == suggestion.suggested_modality
        and learned.region == suggestion.suggested_anatomical_region
    ):
        return suggestion
    label = f"{MODALITY_TR.get(learned.modality, learned.modality.value)} / {REGION_TR.get(learned.region, learned.region.value)}"
    before = (
        f"{MODALITY_TR.get(suggestion.suggested_modality, suggestion.suggested_modality.value)} / "
        f"{REGION_TR.get(suggestion.suggested_anatomical_region, suggestion.suggested_anatomical_region.value)}"
    )
    note = (
        f"Bu klinikte aynı başlıklı çalışmalar daha önce {learned.agreeing} kez {label} olarak düzeltildi; "
        f"öneri buna göre güncellendi (kuralların önerisi {before} idi). Lütfen kontrol edip onaylayın."
    )
    signal = ClassificationSignal(
        name="clinic_corrections",
        modality=learned.modality,
        anatomical_region=learned.region,
        confidence=ClassificationConfidence.MEDIUM,
        note=f"Kliniğin önceki düzeltmeleri ({learned.agreeing}/{learned.total} aynı yönde).",
        source_kind="clinic_feedback",
    )
    return suggestion.model_copy(
        update={
            "suggested_modality": learned.modality,
            "suggested_anatomical_region": learned.region,
            "confidence": ClassificationConfidence.MEDIUM,
            "needs_confirmation": True,
            "rationale": [*suggestion.rationale, note],
            "signals": [*suggestion.signals, signal],
        }
    )
