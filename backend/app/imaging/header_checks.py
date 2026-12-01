"""Deterministic DICOM header checks a radiologist does before reading the images.

The scanner record is typed by hand at the console, so it can disagree with the clinic's
intake form. The one that matters most is body weight: contrast dose is calculated from it,
and a large mismatch can also mean the study belongs to another patient. These notes are
not findings; they become ``Güvenlik:`` warnings and a safety line at the top of the report.
"""

from __future__ import annotations

from typing import Any, Iterable

from app.imaging.analysis_limitations import SAFETY_PREFIX

# A mismatch must be both relatively and absolutely large: scales and rounding differ a little.
WEIGHT_RATIO_LIMIT = 1.5
WEIGHT_ABS_LIMIT_KG = 2.0

_SPECIES_WORDS = {
    "CANINE": ("CANINE", "DOG", "KOPEK", "KÖPEK", "CANIS"),
    "FELINE": ("FELINE", "CAT", "KEDI", "KEDİ", "FELIS"),
}


def parse_weight_kg(raw: Any) -> float | None:
    """PatientWeight (0010,1030) is in kg; 0 or blank means 'not entered'."""
    try:
        value = float(str(raw).strip().replace(",", "."))
    except (TypeError, ValueError):
        return None
    return value if 0 < value < 1000 else None


def _fmt(kg: float) -> str:
    return f"{kg:g}"


def weight_mismatch(header_kg: float, reported_kg: float) -> bool:
    low, high = sorted((header_kg, reported_kg))
    if low <= 0:
        return False
    return high / low >= WEIGHT_RATIO_LIMIT and high - low >= WEIGHT_ABS_LIMIT_KG


def header_safety_notes(
    *,
    header_weights_kg: Iterable[float],
    reported_weight_kg: float | None,
    header_species: Iterable[str] = (),
    case_species: str | None = None,
    contrast_agents: Iterable[str] = (),
) -> list[str]:
    """Return ``Güvenlik:`` notes (Turkish, report-ready). Empty when nothing is off."""
    notes: list[str] = []
    weights = sorted({round(w, 1) for w in header_weights_kg if w and w > 0})
    agents = sorted({a.strip() for a in contrast_agents if a and a.strip()})
    contrast = f" ({', '.join(agents)})" if agents else ""

    if len(weights) > 1:
        notes.append(
            f"{SAFETY_PREFIX} DICOM serileri farklı hasta kiloları içeriyor "
            f"({', '.join(_fmt(w) for w in weights)} kg); kayıtların aynı hastaya ait olduğu doğrulanmalıdır."
        )
    if reported_weight_kg and reported_weight_kg > 0:
        off = [w for w in weights if weight_mismatch(w, reported_weight_kg)]
        if off:
            notes.append(
                f"{SAFETY_PREFIX} DICOM kaydındaki hasta kilosu ({', '.join(_fmt(w) for w in off)} kg) "
                f"klinikte bildirilen kiloyla ({_fmt(reported_weight_kg)} kg) uyuşmuyor. Kontrast madde{contrast} "
                "dozunun gerçek kiloya göre hesaplandığı ve görüntülerin bu hastaya ait olduğu doğrulanmalıdır."
            )

    if case_species:
        expected = case_species.upper()
        for raw in header_species:
            text = (raw or "").upper()
            for species, words in _SPECIES_WORDS.items():
                if species != expected and any(w in text for w in words):
                    notes.append(
                        f"{SAFETY_PREFIX} DICOM kaydındaki tür bilgisi ('{raw.strip()}') vaka türüyle "
                        f"({expected}) uyuşmuyor; hasta kimliği doğrulanmalıdır."
                    )
                    break
    return notes[:4]
