"""Is a case inside an open AI module (app/ai_modules.py), by its form and by its files.

The words below belong to the one module there is, the cat's head. When in doubt the AI
stops and the specialist reads the case; a second module needs its own words."""

from __future__ import annotations

import re

from app.ai_modules import module_for
from app.dicom.classifier import _normalize
from app.schemas.case import CaseRecord
from app.schemas.dicom import DicomStudyMeta

OUTSIDE_AI_MODULE = "OUTSIDE_AI_MODULE"
TAG_SPECIES_MISMATCH = "TAG_SPECIES_MISMATCH"
TAG_REGION_MISMATCH = "TAG_REGION_MISMATCH"

# Texts are upper-cased, Turkish letters folded and signs turned into spaces before matching.
# Whole words only: "DOG" is also the start of the surname Doğan.
#
# The species tag must be a cat's: another animal, listed here or not, stops the AI. Some systems
# write the breed there, and some a filler.
_CAT_TAG = re.compile(
    r"\b(?:FELINE|FELIS|FELID|CATS?|KEDI|D[SML]H|DOMESTIC|TEKIR|SARMAN|SIAMESE|SIYAM|PERSIAN|IRAN|BRITISH|SCOTTISH"
    r"|MAINE COON|BENGAL|SPHYNX|RAGDOLL|ANGORA|ANKARA|VAN|ABYSSINIAN|BIRMAN|BURMESE|RUSSIAN BLUE|EXOTIC SHORTHAIR)\b"
)
_NO_SPECIES = re.compile(r"(?:UNKNOWN|UNSPECIFIED|NOT SPECIFIED|OTHER|NONE|N A|NA|BILINMIYOR|BELIRTILMEDI|DIGER)?")
# RAT and MOUSE are left out here: in a description they are often the small coil's name.
_OTHER_ANIMAL = re.compile(
    r"\b(?:CANINE|CANIS|DOGS?|KOPEK|PUPPY|HUMAN|HOMO SAPIENS|INSAN|EQUINE|HORSE|BOVINE|COW|OVINE|SHEEP|CAPRINE|GOAT"
    r"|PORCINE|PIG|RABBIT|TAVSAN|LAPIN|FERRET|GELINCIK|HAMSTER|AVIAN|PARROT|REPTILE|TURTLE|KAPLUMBAGA)\b"
)

# "Cranial" is also a direction: "CRANIAL ABDOMEN" is not a head.
_DIRECTION = re.compile(
    r"\b(?:CRANIAL|KRANIAL) (?=THORA|TORAK|ABDOM|MEDIAST|CERVI|SERVI|LUMB|SPIN)|\b(?:FEMORAL|HUMERAL) HEAD\b"
)
_HEAD = re.compile(r"\b(?:(?:NEURO|INTRA)?[CK]RAN|HEAD|BRAIN|[CS]EREBR|[CS]EREBEL|SKULL|BEYIN|KAFA|ENCEPHAL|ENSEFAL)")
# KNEE and WRIST are left out on purpose: a cat's head is often scanned with those coils and protocols.
_ELSEWHERE = re.compile(
    r"\b(?:[CTL]{0,2}S?SPINE|SPINAL|OMURGA|CERVICAL|SERVIKAL|NECK|BOYUN|THORA|TORAK|CHEST|GOGUS|LUNG|AKCIGER"
    r"|HEART|KALP|LUMB|LOMB|SACR|SAKR|ABDOM|BATIN|KARIN|LIVER|KARACIGER|KIDNEY|BOBREK|PELVI|STIFLE|SHOULDER|OMUZ"
    r"|ELBOW|DIRSEK|CARPUS|TARSUS|HOCK|FEMUR|FEMORAL|TIBIA|HUMER)"
    r"|\b(?:BEL|SIRT|HIPS?|KALCA)\b"
    # Vertebral levels. Never T1 or T2 (sequence names), and a neck level only as a range.
    r"|\b(?:T1[0-3]|L[1-7])\b|\bC[1-7] C?[1-7]\b"
)


def _plain(text: str | None) -> str:
    return re.sub(r"[^A-Z0-9]+", " ", _normalize(text)).strip()


def _species_conflict(study: DicomStudyMeta, descriptions: list[str]) -> bool:
    """Do the files name an animal that is not a cat, even beside a cat? Never the patient name."""
    for value in re.split(r"[,;/\\]", study.patient_species or ""):
        tag = _plain(value)
        if _OTHER_ANIMAL.search(tag) or not (_CAT_TAG.search(tag) or _NO_SPECIES.fullmatch(tag)):
            return True
    return any(_OTHER_ANIMAL.search(text) for text in descriptions)


def _region_conflict(study: DicomStudyMeta, descriptions: list[str]) -> bool:
    """Does the study or one of its series name a part of the body, and not the head?

    The body part tag is often the coil's or the protocol's, so it counts only when no
    description names the head."""

    def head(text: str) -> bool:
        return bool(_HEAD.search(_DIRECTION.sub(" ", text)))

    texts = list(descriptions)
    if not any(head(text) for text in texts):
        texts += [_plain(s.body_part_examined) for s in study.series]
    return any(_ELSEWHERE.search(text) and not head(text) for text in texts)


def outside_reasons(case: CaseRecord, open_modules: frozenset[str] | None) -> tuple[str, ...]:
    """Why the AI must not read this case; empty when it may. ``None`` = no limit."""
    if open_modules is None:
        return ()
    module = module_for(species=case.species, region=case.anatomical_region, modality=case.modality)
    if module is None or module.module_id not in open_modules:
        return (OUTSIDE_AI_MODULE,)
    study = case.dicom_study
    if study is None:
        return ()
    descriptions = [_plain(t) for t in (study.study_description, *(s.series_description for s in study.series))]
    reasons = []
    if _species_conflict(study, descriptions):
        reasons.append(TAG_SPECIES_MISMATCH)
    if _region_conflict(study, descriptions):
        reasons.append(TAG_REGION_MISMATCH)
    return tuple(reasons)
