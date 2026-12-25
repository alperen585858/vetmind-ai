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
    """"normal" / "abnormal" from the finding's field for an aspect; None when not answered or,
    for the symmetry, when the fields contradict each other."""
    field = ASPECT_FIELD.get(aspect_key)
    if field is None:
        return None
    if field == "ventricle_symmetry":
        if self_contradicting(finding):
            return None
        value = symmetry_of(finding)
    else:
        value = getattr(finding, field)
    return _READING.get(value) if value else None  # type: ignore[return-value]


_IMPLIED_SYMMETRY = {"RIGHT": "ASYMMETRIC", "LEFT": "ASYMMETRIC", "NONE": "SYMMETRIC"}


def symmetry_of(finding: Finding) -> str | None:
    """The symmetry a finding answered, else the one its wider side says: one side wider is
    asymmetric, neither is symmetric (as the text rules read "sağ daha geniş"). UNCLEAR symmetry
    does not hide what the wider side says."""
    symmetry = finding.ventricle_symmetry
    if symmetry in ("SYMMETRIC", "ASYMMETRIC"):
        return symmetry
    return _IMPLIED_SYMMETRY.get(finding.wider_ventricle or "") or symmetry


def self_contradicting(finding: Finding) -> bool:
    """Symmetric with one side wider, or asymmetric with neither side wider."""
    implied = _IMPLIED_SYMMETRY.get(finding.wider_ventricle or "")
    return finding.ventricle_symmetry in ("SYMMETRIC", "ASYMMETRIC") and implied is not None and (
        implied != finding.ventricle_symmetry
    )


def field_side(finding: Finding) -> Literal["sağ", "sol"] | None:
    """The wider lateral ventricle from the field, in the check's words; None when not named or
    when the fields contradict each other."""
    if self_contradicting(finding):
        return None
    return {"RIGHT": "sağ", "LEFT": "sol"}.get(finding.wider_ventricle or "")  # type: ignore[return-value]


def field_values(finding: Finding) -> tuple[str | None, ...]:
    """The four fields as one value: two answers merge only when this is the same, so a merge
    never changes what either answer read."""
    return tuple(_definite_or_none(getattr(finding, field)) for field in FIELDS)


def _definite_or_none(value: str | None) -> str | None:
    """UNCLEAR reads exactly as an empty field everywhere, so it does not keep answers apart."""
    return None if value == UNCLEAR else value
