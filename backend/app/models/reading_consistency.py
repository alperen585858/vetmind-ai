"""Study-wide reading consistency: the same structure read two opposite ways (#183).

The VLM reads a study in batches of a few slices. One batch may write "lateral ventricles are
symmetric", another "the right lateral ventricle is wider". Each finding sits on its own
series / SOP, so ``detect_potential_conflicts`` (grouped by SOP → series → location) never puts
them side by side, and both carry the same code (``VENTRICLE-SYMMETRY``), so code opposition
cannot tell them apart either. The draft then lists both readings as separate facts.

This module reads the finding descriptions (Turkish, as the VLM writes them) for a few aspects
of one structure, sorts each finding into one reading per aspect, and flags an aspect that has
two opposite readings anywhere in the study. Findings are never dropped or resolved: the
conflict names which findings say what, and the draft must report the disagreement.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from app.schemas.findings import ConflictReasonCode, Finding, PotentialConflict

# "izlenmiyor / izlenmemektedir / izlenmedi / görülmüyor …" but not "izlenmektedir".
_NEGATION = re.compile(
    r"\b(yok(?:tur)?|değil(?:dir)?)\b|(izlen|görül|saptan|gözlen|rastlan|bulun)(m[iıuü][yr]|m[ea][dmz])"
)
# A clause that cannot be read says nothing either way.
_UNREADABLE = re.compile(r"değerlendiril[ea]m|mümkün değil|görünmüyor|seçilemiyor|izlenemiyor")
_CLAUSE_SPLIT = re.compile(r"[.;]\s*|\s+(?:ancak|fakat|ama)\s+")


def _fold(text: str) -> str:
    return (text or "").replace("I", "ı").replace("İ", "i").lower()


@dataclass(frozen=True)
class _Aspect:
    key: str
    label: str
    structure: re.Pattern[str]
    normal_label: str
    abnormal_label: str
    normal: re.Pattern[str]
    abnormal: re.Pattern[str]


_LATERAL_VENTRICLES = re.compile(r"lateral\s+ventrik|yan\s+ventrik")
_OTHER_VENTRICLES = re.compile(r"\b(3|4|üçüncü|dördüncü)\.?\s*(ve\s+(3|4)\.?\s*)?ventrik")

ASPECTS: tuple[_Aspect, ...] = (
    _Aspect(
        key="lateral_ventricle_symmetry",
        label="lateral ventrikül simetrisi",
        structure=_LATERAL_VENTRICLES,
        normal_label="simetrik",
        abnormal_label="asimetrik",
        normal=re.compile(r"\bsimetri(?:k(?:tir)?|si)?\b(?!\s*(değil|boz|kayb))"),
        abnormal=re.compile(
            r"asimetri|simetri(si)?\s+(?:bozu|kayb)|simetrik\s+değil|daha\s+(geniş|büyük|dar|küçük)"
        ),
    ),
    _Aspect(
        key="lateral_ventricle_size",
        label="lateral ventrikül boyutu",
        structure=_LATERAL_VENTRICLES,
        normal_label="normal boyutta",
        abnormal_label="genişlemiş",
        normal=re.compile(r"normal\s+(boyut|sınır|varyant)(?!\w*\s+(?:üzerinde|dışında|üst|aş))|boyut\w*\s+(\w+\s+){0,2}normal(?!\w*\s+sınır\w*\s+(?:üzerinde|dışında|üst|aş))"),
        abnormal=re.compile(
            r"(?<!daha\s)geniş(?!\s*değil)\w*|boyut\w*\s+(\w+\s+)?art|dilat|ventrikülomegali|hidrosefal"
        ),
    ),
    _Aspect(
        key="midline_shift",
        label="orta hat kayması",
        structure=re.compile(r"orta\s*hat"),
        normal_label="kayma yok",
        abnormal_label="kayma var",
        normal=re.compile(r"orta\s*hat\w*\s+(korun|normal|yerinde)"),
        abnormal=re.compile(r"orta\s*hat\w*\s+(\w+\s+)?kay(ma|mış)"),
    ),
)

READING_KEY = "reading:"  # prefix of a reading conflict's group_key

_SIDE_TOKEN = re.compile(r"\b(sağ|sol)\w*")
_REFERENCE_SIDE = re.compile(r"\s*(\w+\s+)?göre\b")  # "sol tarafa göre", "soluna göre"
_SIDE_CUE = re.compile(r"geniş|asimetri|\bdar\b|daral|büyük|küçük")
# A finding has to compare: "genişlemiş" on one side does not say that it is the wider one.
_WIDER_CUE = re.compile(r"(?:daha|göre)\s+(?:\w+\s+){0,2}(?:geniş|büyük|dar\b|küçük)")
_NARROW_CUE = re.compile(r"\bdar\b|daral|küçük")


# Checklist findings start with the item's label: "Lateral ventriküller (boyut, simetri): …".
_CHECKLIST_LABEL = re.compile(r"^[^:]{0,80}\([^)]*\):\s*")


def _clauses(text: str) -> list[str]:
    body = _CHECKLIST_LABEL.sub("", _fold(text), count=1)
    body = re.sub(r"\b([34])\.\s*(?=ve\b|ventrik)", r"\1 ", body)  # "3. ventrikül" is no sentence end
    return [c for c in _CLAUSE_SPLIT.split(body) if c and c.strip()]


# What stands between a word and a later negation decides whether the negation is about that word.
_AFFIRMED = re.compile(
    r"\b(?:var|vardır|mevcut\w*|olup|izlen(?:iyor|mekte\w*|di|miş\w*|en)|görül(?:üyor|mekte\w*|dü|müş\w*|en)"
    r"|saptan(?:ıyor|makta\w*|dı|mış\w*|an)|gözlen(?:iyor|mekte\w*|di|miş\w*|en)|görün(?:üyor|mekte\w*)"
    r"|göster(?:iyor|mekte\w*)|dikkat|dışında|haricinde|rağmen|eşlik)\b"
)
_OR = re.compile(r"\b(?:veya|ya\s+da)\b")
_AND = re.compile(r"\bve\b")
_DEGREE = re.compile(r"\b(?:hafif\w*|minimal|orta\s+derece\w*|ılımlı|sınırda|şüpheli)\W+(?:\w+\W+)?$")
_NOUN = re.compile(r"genişleme(?!kte)|dilatasyon|asimetri(?!k)|hidrosefali|ventrikülomegali|kayma|bozuklu|kayb|kaybı|artış")
_OTHER_STRUCTURE = re.compile(
    r"sulkus|sulcus|girus|serebell|beyin\s+sapı|\blob|korteks|kortikal|subaraknoid|sistern|hipokamp|hipofiz|bulbus|kanal"
    r"|kitle|lezyon|sinyal|kemik|sinüs"
)
_SEGMENT = re.compile(r",|\bolup\b")


def _denied(clause: str, start: int, end: int) -> bool | None:
    """Whether the word at ``start:end`` is denied later in the clause; None when that is not certain.

    The reading goes into the report text, so a doubtful one must count for neither side."""
    while end < len(clause) and clause[end].isalpha():
        end += 1
    negation = _NEGATION.search(clause, end)
    if not negation:
        return False
    gap = clause[end : negation.start()]
    if _AFFIRMED.search(gap):  # "asimetri izleniyor, kitle etkisi yoktur"
        return False
    noun = bool(_NOUN.search(clause[start:end]))
    if "," in gap:
        if not noun:  # "genişlemiş, orta hatta kayma yoktur"
            return None if _OR.search(gap) else False
        # "genişleme, asimetri veya kayma yok" is a list; "hafif asimetri, kitle etkisi yok" is not.
        return True if _OR.search(gap) and not _DEGREE.search(clause[:start]) else None
    if _OR.search(gap):
        return True
    if _AND.search(gap):
        return True if noun else None
    if re.search(r"\bbelirgin\s*$", gap) or len(gap.split()) > 4:
        return None
    return True


def _elsewhere(clause: str, start: int, aspect: _Aspect) -> bool:
    """The word stands in a part of the clause that names another structure, not the ventricles."""
    if aspect.structure is not _LATERAL_VENTRICLES:
        return False
    begin = max((m.end() for m in _SEGMENT.finditer(clause, 0, start)), default=0)
    after = _SEGMENT.search(clause, start)
    segment = clause[begin : after.start() if after else len(clause)]
    if _LATERAL_VENTRICLES.search(segment):
        return bool(_OTHER_VENTRICLES.search(segment))
    return bool(_OTHER_VENTRICLES.search(segment) or (_OTHER_STRUCTURE.search(segment) and "ventrik" not in segment))


def _clause_readings(clause: str, aspect: _Aspect) -> set[str | None]:
    """What one clause says: 'normal', 'abnormal', both, None for a doubtful word; empty for nothing."""
    if _UNREADABLE.search(clause):
        return set()
    found: set[str | None] = set()
    for m in aspect.abnormal.finditer(clause):
        if not _elsewhere(clause, m.start(), aspect):
            found.add({True: "normal", False: "abnormal", None: None}[_denied(clause, m.start(), m.end())])
    for m in aspect.normal.finditer(clause):
        if _elsewhere(clause, m.start(), aspect):
            continue
        # "simetrik izlenmemektedir": not normal, and not certainly the opposite.
        negation = _NEGATION.search(clause, m.end())
        gap = clause[m.end() : negation.start()] if negation else ""
        close = negation is not None and "," not in gap and len(gap.split()) <= 1 and not _AFFIRMED.search(gap)
        found.add(None if close else "normal")
    return found


def _about(finding: Finding, aspect: _Aspect) -> bool:
    text = _fold(f"{finding.anatomical_location} {finding.description}")
    if aspect.structure.search(text):
        return True
    # "Beyin" location + VENTRICLE-* code: the lateral ventricles unless 3rd / 4th are named.
    return (
        aspect.structure is _LATERAL_VENTRICLES
        and finding.finding_code.upper().startswith("VENTRIC")
        and "ventrik" in text
        and not _OTHER_VENTRICLES.search(text)
    )


def finding_reading(finding: Finding, aspect: _Aspect) -> str | None:
    """One reading per finding; one that says both ways, neither, or something doubtful gives none."""
    if not _about(finding, aspect):
        return None
    readings = {r for c in _clauses(finding.description) for r in _clause_readings(c, aspect)}
    return readings.pop() if len(readings) == 1 else None


def wider_side(finding: Finding) -> str | None:
    """'sağ' / 'sol': the lateral ventricle a finding calls the wider one, if it names exactly one."""
    if not _about(finding, ASPECTS[0]):
        return None
    sides: set[str] = set()
    for clause in _clauses(finding.description):
        cue = _WIDER_CUE.search(clause)
        if not cue or _UNREADABLE.search(clause) or _elsewhere(clause, cue.start(), ASPECTS[0]):
            continue
        if _denied(clause, cue.start(), cue.end()) is not False:
            continue
        named = {
            m.group(1)
            for m in _SIDE_TOKEN.finditer(clause)
            if not _REFERENCE_SIDE.match(clause, m.end())
        }
        if len(named) != 1:
            continue
        side = named.pop()
        if _NARROW_CUE.search(clause):  # "sol taraf daha dar" → the right one is wider
            side = "sol" if side == "sağ" else "sağ"
        sides.add(side)
    return sides.pop() if len(sides) == 1 else None


def _in_text(text: str, aspect: _Aspect) -> bool:
    folded = _fold(text)
    if aspect.structure.search(folded):
        return True
    # A draft also writes "asimetrik ventrikülomegali" or "hidrosefali" without naming the ventricles.
    return (
        aspect.structure is _LATERAL_VENTRICLES
        and bool(re.search(r"ventrik|hidrosefal", folded))
        and not _OTHER_VENTRICLES.search(folded)
    )


# A draft writes "simetriktir" and "orta hat yapıları korunmuştur"; the patterns know the bare forms.
_COPULA = re.compile(r"\b(a?simetrik|normal)(?:t[iı]r|d[iı]r)\b")
_MIDLINE_PARTS = re.compile(r"orta\s*hat\w*\s+yapı\w*")


def text_speaks_of(text: str, key: str) -> bool:
    """A draft sentence that gives any reading of an aspect, whichever it is."""
    aspect = next(a for a in ASPECTS if a.key == key)
    return _in_text(text, aspect) and any(
        not _UNREADABLE.search(c) and (aspect.abnormal.search(c) or aspect.normal.search(c))
        for c in (_MIDLINE_PARTS.sub("orta hat", _COPULA.sub(r"\1", c)) for c in _clauses(text))
    )


def says_wider_side(text: str) -> bool:
    """A draft sentence that calls one lateral ventricle the wider or narrower one."""
    return _in_text(text, ASPECTS[0]) and any(
        _SIDE_CUE.search(c) and _SIDE_TOKEN.search(c) and not _UNREADABLE.search(c) for c in _clauses(text)
    )


def _conflict(
    n: int,
    *,
    key: str,
    label: str,
    readings: dict[str, list[Finding]],
    location: str,
) -> PotentialConflict:
    members = [f for group in readings.values() for f in group]
    models = {f.source_model for f in members}
    counts = " / ".join(f"{name} ({len(group)} bulgu)" for name, group in readings.items())
    return PotentialConflict(
        conflict_id=f"reading-{n}",
        finding_ids=[f.finding_id for f in members],
        anatomical_location_key=location,
        reason=f"OLASI ÇELİŞKİ KORUNDU: kesitler arasında zıt okuma — {label}: {counts}",
        reason_codes=[
            (ConflictReasonCode.MULTI_MODEL if len(models) > 1 else ConflictReasonCode.SINGLE_MODEL).value,
            ConflictReasonCode.OPPOSING_READINGS.value,
        ],
        group_key=f"{READING_KEY}{key}",
        readings={name: [f.finding_id for f in group] for name, group in readings.items()},
    )


def detect_reading_conflicts(findings: list[Finding]) -> list[PotentialConflict]:
    """Aspects read two opposite ways across the study. Marks the findings' conflict group."""
    conflicts: list[PotentialConflict] = []
    for aspect in ASPECTS:
        normal: list[Finding] = []
        abnormal: list[Finding] = []
        for f in findings:
            reading = finding_reading(f, aspect)
            if reading == "normal":
                normal.append(f)
            elif reading == "abnormal":
                abnormal.append(f)
        if normal and abnormal:
            conflicts.append(
                _conflict(
                    len(conflicts) + 1,
                    key=aspect.key,
                    label=aspect.label,
                    readings={aspect.abnormal_label: abnormal, aspect.normal_label: normal},
                    location=aspect.label.rsplit(" ", 1)[0],
                )
            )
    by_side: dict[str, list[Finding]] = {}
    for f in findings:
        side = wider_side(f)
        if side:
            by_side.setdefault(side, []).append(f)
    if len(by_side) == 2:
        conflicts.append(
            _conflict(
                len(conflicts) + 1,
                key="lateral_ventricle_wider_side",
                label="hangi lateral ventrikül daha geniş",
                readings={"sağ daha geniş": by_side["sağ"], "sol daha geniş": by_side["sol"]},
                location="lateral ventrikül",
            )
        )
    for conflict in conflicts:
        ids = set(conflict.finding_ids)
        for f in findings:
            if f.finding_id in ids:
                f.conflict_group_id = conflict.conflict_id
    return conflicts
