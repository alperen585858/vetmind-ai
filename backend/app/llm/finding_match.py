"""When do two findings, written by different models, speak of the same thing?

``same_spot`` (kind, side, level) scores the regression set (#348). ``same_finding`` builds on it and
is stricter: it puts findings side by side in the Models tab. Both are about wording only: a match
never says that a finding is right.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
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
# Anything that denies or calls normal. Which part of the text it is about is not worked out, so a
# finding with such a word is never called similar to another one. A word list cannot be complete:
# the row therefore always shows both texts and never calls them the same.
_DENIES = re.compile(
    r"\b(yok\w*|değil\w*|olmaksızın|dışlan\w*|ekarte|negatif\w*|hariç|redded\w*|olasılık\s+dışı|düşük\s+olasılık\w*|gerile\w*|iyileş\w*|kaybol\w*|normal\w*|doğal|olağan\w*|korun\w*|sağlam"
    r"|no|not|non|nor|none|neither|never|cannot|without|absent|absence|lack(s|ing)?|exclud\w*|rul(ed?|ing)[\s-]+out|negative"
    r"|free\s+of|clear\s+of|devoid|fail(s|ed|ure)?\s+to|refuted|dismissed|resolv\w*|regress\w*|unlikely|unremarkable|intact|preserved)\b"
    r"|n['’]t\b"
    # Turkish negative verbs, both vowel forms: izlenmiyor, saptanmamaktadır, görülmemekle, bulunamadı,
    # saptanmamıştır, görülmez, saptanmazken, olmayıp, izlenmeyen, olmadığı
    r"|\w{2}m([ıiuü]yor|[ae](m[ae]k[tl]|m[ıi]ş|d[ıi](\b|l[ae]r|ğ)|z(\b|l[ae]r|k[ae]n)|y[ae]n|y[ıi]p|y[ıi]nc[ae]|y[ae]r[ae]k))"
)


def _fold(text: str) -> str:
    return (text or "").replace("I", "ı").replace("İ", "i").lower()


@dataclass(frozen=True)
class Reading:
    """What ``same_reading`` compares, worked out once per finding."""

    code: str
    family: str
    sides: frozenset[str]
    laterality: str
    levels: Levels
    words: frozenset[str]
    comparable: bool
    denies: bool  # some word denies or calls normal; what it is about is not worked out


def reading_of(finding: Finding) -> Reading:
    # The levels of the location; those of the description only when the location has none.
    location = SimpleNamespace(anatomical_location=finding.anatomical_location, description="")
    text = f"{finding.anatomical_location} {finding.description}"
    # English "I" folds to a Turkish "ı": look at the plain lower case too.
    denies = bool(_DENIES.search(_fold(text)) or _DENIES.search(text.lower()))
    return Reading(
        code=finding.finding_code,
        family=code_family(finding.finding_code),
        sides=frozenset(spot_of(finding).sides),
        laterality=finding.laterality,
        levels=tuple(finding_levels(location) or finding_levels(finding)),
        words=frozenset(w for w in _WORD.findall(_fold(finding.anatomical_location)) if not _NO_PLACE.fullmatch(w)),
        comparable=not (is_technique_code(finding.finding_code) or denies),
        denies=denies,
    )


def same_reading(a: Reading, b: Reading) -> bool:
    """Two findings a reader may put side by side. When in doubt: no."""
    if not (a.comparable and b.comparable) or a.family != b.family or codes_oppose(a.code, b.code):
        return False
    if a.sides and b.sides and a.sides != b.sides:
        return False
    if "UNKNOWN" not in (a.laterality, b.laterality) and a.laterality != b.laterality:
        return False
    if a.levels or b.levels:
        # Every level either of them names has to be in the other.
        return bool(a.levels and b.levels) and all(
            any(_levels_meet((x,), (y,)) for y in theirs)
            for ours, theirs in ((a.levels, b.levels), (b.levels, a.levels))
            for x in ours
        )
    return bool(a.words and b.words) and (a.words <= b.words or b.words <= a.words)


def same_finding(a: Finding, b: Finding) -> bool:
    return same_reading(reading_of(a), reading_of(b))
