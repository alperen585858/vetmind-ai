"""Lateral ventricle and midline readings the vision model answers as fields of a finding.

Free text had to be read with language rules, and the English ones could not be made safe (#546).
A field is read as it is: no language, no wording. The model's answer is checked against a short
list of words per field; anything else counts as not answered.
"""

from __future__ import annotations

import re
from typing import Any, Literal, TypedDict, cast

from app.schemas.findings import Finding, MidlineShift, VentricleSize, VentricleSymmetry, WiderVentricle

FIELDS: tuple[str, ...] = ("ventricle_symmetry", "ventricle_size", "wider_ventricle", "midline_shift")

# Aspect keys of the cross-slice check (reading_consistency.ASPECTS) → the field that answers them.
ASPECT_FIELD: dict[str, str] = {
    "lateral_ventricle_symmetry": "ventricle_symmetry",
    "lateral_ventricle_size": "ventricle_size",
    "midline_shift": "midline_shift",
}

UNCLEAR = "UNCLEAR"

# Words a model may use for each answer, folded (lower case, Turkish letters as ASCII, "_" between
# words). English and Turkish, since the model writes in the report language.
_ANSWERS: dict[str, dict[str, str]] = {
    "ventricle_symmetry": {
        "symmetric": "SYMMETRIC",
        "symmetrical": "SYMMETRIC",
        "simetrik": "SYMMETRIC",
        "asymmetric": "ASYMMETRIC",
        "asymmetrical": "ASYMMETRIC",
        "asimetrik": "ASYMMETRIC",
    },
    "ventricle_size": {
        "normal": "NORMAL",
        "enlarged": "ENLARGED",
        "dilated": "ENLARGED",
        "genislemis": "ENLARGED",
    },
    "wider_ventricle": {
        "right": "RIGHT",
        "sag": "RIGHT",
        "left": "LEFT",
        "sol": "LEFT",
        "none": "NONE",
        "neither": "NONE",
        "equal": "NONE",
        "yok": "NONE",
        "esit": "NONE",
    },
    "midline_shift": {
        "absent": "ABSENT",
        "none": "ABSENT",
        "no": "ABSENT",
        "yok": "ABSENT",
        "present": "PRESENT",
        "yes": "PRESENT",
        "var": "PRESENT",
        "shifted": "PRESENT",
    },
}
_UNCLEAR_WORDS = {"unclear", "uncertain", "unknown", "not_assessable", "indeterminate", "belirsiz", "degerlendirilemedi"}

_ASCII = str.maketrans({"ç": "c", "ğ": "g", "ı": "i", "ö": "o", "ş": "s", "ü": "u", "\u0307": ""})
_SEPARATORS = re.compile(r"[\s\-_]+")


def _fold(value: str) -> str:
    return _SEPARATORS.sub("_", value.strip().lower().translate(_ASCII)).strip("_")


def normalize_field(field: str, value: Any) -> str | None:
    """The allowed answer for ``field``, or None when the model gave none we can trust."""
    if not isinstance(value, str) or not value.strip():
        return None
    word = _fold(value)
    allowed = _ANSWERS[field]
    if word.upper() in allowed.values() or word.upper() == UNCLEAR:
        return word.upper()
    if word in _UNCLEAR_WORDS:
        return UNCLEAR
    return allowed.get(word)


class ReadingFields(TypedDict):
    ventricle_symmetry: VentricleSymmetry | None
    ventricle_size: VentricleSize | None
    wider_ventricle: WiderVentricle | None
    midline_shift: MidlineShift | None


def reading_fields(item: dict[str, Any]) -> ReadingFields:
    """The four fields of one finding as the model returned it, each checked."""
    return cast(ReadingFields, {field: normalize_field(field, item.get(field)) for field in FIELDS})


_READING = {
    "SYMMETRIC": "normal",
    "ASYMMETRIC": "abnormal",
    "NORMAL": "normal",
    "ENLARGED": "abnormal",
    "ABSENT": "normal",
    "PRESENT": "abnormal",
}


def field_reading(finding: Finding, aspect_key: str) -> Literal["normal", "abnormal"] | None:
    """"normal" / "abnormal" from the finding's field for an aspect; None when not answered."""
    field = ASPECT_FIELD.get(aspect_key)
    if field is None:
        return None
    value = getattr(finding, field) or (symmetry_of(finding) if field == "ventricle_symmetry" else None)
    reading = _READING.get(value) if value else None
    if field == "ventricle_symmetry" and _self_contradicting(finding):
        return None
    return reading  # type: ignore[return-value]


def symmetry_of(finding: Finding) -> str | None:
    """The symmetry a finding answered, or the one its wider side says: one side wider is
    asymmetric, neither is symmetric (as the text rules read "sağ daha geniş")."""
    if finding.ventricle_symmetry:
        return finding.ventricle_symmetry
    return {"RIGHT": "ASYMMETRIC", "LEFT": "ASYMMETRIC", "NONE": "SYMMETRIC"}.get(finding.wider_ventricle or "")


def _self_contradicting(finding: Finding) -> bool:
    """Symmetric with one side wider, or asymmetric with neither side wider."""
    symmetry, wider = finding.ventricle_symmetry, finding.wider_ventricle
    return (symmetry == "SYMMETRIC" and wider in {"RIGHT", "LEFT"}) or (symmetry == "ASYMMETRIC" and wider == "NONE")


def field_side(finding: Finding) -> Literal["sağ", "sol"] | None:
    """The wider lateral ventricle from the field, in the check's words; None when not named."""
    side = {"RIGHT": "sağ", "LEFT": "sol"}.get(finding.wider_ventricle or "")
    if side and finding.ventricle_symmetry == "SYMMETRIC":
        return None
    return side  # type: ignore[return-value]


def _definite(value: str | None) -> bool:
    return value is not None and value != UNCLEAR


def merged_fields(a: Finding, b: Finding) -> ReadingFields:
    """Fields of two answers that do not disagree: the definite answer, else UNCLEAR, else None."""
    out: dict[str, str | None] = {}
    for field in FIELDS:
        values = [getattr(a, field), getattr(b, field)]
        out[field] = next((v for v in values if _definite(v)), UNCLEAR if UNCLEAR in values else None)
    return cast(ReadingFields, out)
