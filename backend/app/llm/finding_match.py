"""When do two findings, written by different models, speak of the same thing?

Used by the Models tab (rows of the comparison) and by the regression set (#348). The rules are
about wording only: a match never says that a finding is right.
"""

from __future__ import annotations

import re
from types import SimpleNamespace
from typing import Optional

from pydantic import BaseModel, ConfigDict

from app.llm.consistency import finding_levels, finding_sides
from app.models.ontology import canonicalize_finding_code, code_family, codes_oppose, is_technique_code
from app.schemas.findings import Finding

Levels = tuple[tuple[int, int], ...]


class Spot(BaseModel):
    """What and where, in a form two models can be compared on."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    finding_code: Optional[str] = None
    sides: tuple[str, ...] = ()  # left / right; empty = not stated
    levels: Levels = ()  # vertebral spans as ordinals; empty = not stated


def spot_of(finding: Finding) -> Spot:
    sides = finding_sides(finding)
    if not sides and finding.laterality in {"LEFT", "RIGHT"}:
        sides = {finding.laterality.lower()}
    return Spot(
        finding_code=canonicalize_finding_code(finding.finding_code),
        sides=tuple(sorted(sides)),
        levels=tuple(finding_levels(finding)),
    )


def _levels_meet(a: Levels, b: Levels) -> bool:
    """One span holds the other: C5 and C5-C6 do, the neighbouring discs C5-C6 and C6-C7 do not."""
    return any((x[0] <= y[0] and y[1] <= x[1]) or (y[0] <= x[0] and x[1] <= y[1]) for x in a for y in b)


def same_spot(a: Spot, b: Spot) -> bool:
    """Same kind of finding, and no stated side or vertebral level that rules it out."""
    if not a.finding_code or not b.finding_code or code_family(a.finding_code) != code_family(b.finding_code):
        return False
    if a.sides and b.sides and not set(a.sides) & set(b.sides):
        return False
    return not (a.levels and b.levels) or _levels_meet(a.levels, b.levels)


_WORD = re.compile(r"\w+")
# Words that name no place of their own; the side is compared apart.
_NO_PLACE = re.compile(
    r"(sol|sağ)(da|daki|a|dan)?|left|right|bilateral|taraf\w*|side|bölge\w*|region|düzey\w*|seviye\w*|level|the|of|ve|and"
)
_ABSENT = re.compile(
    r"\b(yok|değil|no|not|without|absent)\b|(izlen|görül|saptan|gözlen|rastlan|bulun)(m[iıuü][yr]|m[ea][dmz])"
)


def _fold(text: str) -> str:
    return (text or "").replace("I", "ı").replace("İ", "i").lower()


def _place(finding: Finding) -> tuple[Levels, frozenset[str]]:
    """(vertebral spans, other place words) of the location; the description only when it has no span."""
    location = SimpleNamespace(anatomical_location=finding.anatomical_location, description="")
    levels = tuple(finding_levels(location) or finding_levels(finding))
    words = frozenset(w for w in _WORD.findall(_fold(finding.anatomical_location)) if not _NO_PLACE.fullmatch(w))
    return levels, words


def same_finding(a: Finding, b: Finding) -> bool:
    """Two findings a reader may put side by side. Stricter than ``same_spot``: the place has to
    agree in words or levels, and neither may deny what the other says. When in doubt: no."""
    if is_technique_code(a.finding_code) or is_technique_code(b.finding_code):
        return False
    if not same_spot(spot_of(a), spot_of(b)) or codes_oppose(a.finding_code, b.finding_code):
        return False
    if "UNKNOWN" not in (a.laterality, b.laterality) and a.laterality != b.laterality:
        return False
    if bool(_ABSENT.search(_fold(a.description))) != bool(_ABSENT.search(_fold(b.description))):
        return False
    (levels_a, words_a), (levels_b, words_b) = _place(a), _place(b)
    if levels_a or levels_b:
        return bool(levels_a and levels_b) and _levels_meet(levels_a, levels_b)
    return bool(words_a and words_b) and (words_a <= words_b or words_b <= words_a)
