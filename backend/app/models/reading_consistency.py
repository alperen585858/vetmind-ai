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
    r"\b(yok|değil)\b|(izlen|görül|saptan|gözlen|rastlan|bulun)(m[iıuü][yr]|m[ea][dmz])"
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
        normal=re.compile(r"\bsimetri(k|si)?\b(?!\s*(değil|bozuk))"),
        abnormal=re.compile(
            r"asimetri|simetri(si)?\s+bozu|simetrik\s+değil|daha\s+(geniş|büyük|dar|küçük)"
        ),
    ),
    _Aspect(
        key="lateral_ventricle_size",
        label="lateral ventrikül boyutu",
        structure=_LATERAL_VENTRICLES,
        normal_label="normal boyutta",
        abnormal_label="genişlemiş",
        normal=re.compile(r"normal\s+(boyut|sınır|varyant)|boyut\w*\s+(\w+\s+){0,2}normal"),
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

# Fixed words for what a replaced draft sentence also said about an aspect nobody disputes (#485).
REST = {
    ("lateral_ventricle_symmetry", "normal"): "Lateral ventriküller simetrik okunmuştur",
    ("lateral_ventricle_symmetry", "abnormal"): "Lateral ventriküller asimetrik okunmuştur",
    ("lateral_ventricle_size", "normal"): "Lateral ventriküller normal boyutta okunmuştur",
    ("lateral_ventricle_size", "abnormal"): "Lateral ventriküller genişlemiş okunmuştur",
    ("midline_shift", "normal"): "Orta hatta kayma okunmamıştır",
    ("midline_shift", "abnormal"): "Orta hatta kayma okunmuştur",
}
# The same for a sentence that was hedged; only what is abnormal needs it.
REST_HEDGED = {
    ("lateral_ventricle_symmetry", "abnormal"): "Lateral ventriküllerde asimetri olasıdır",
    ("lateral_ventricle_size", "abnormal"): "Lateral ventriküllerde genişleme olasıdır",
    ("midline_shift", "abnormal"): "Orta hat kayması olasıdır",
}

READING_KEY = "reading:"  # prefix of a reading conflict's group_key

_SIDE_TOKEN = re.compile(r"\b(sağ|sol)\w*")
_REFERENCE_SIDE = re.compile(r"\s*(\w+\s+)?göre\b")  # "sol tarafa göre", "soluna göre"
_SIDE_CUE = re.compile(r"geniş|asimetri|\bdar\b|daral|büyük|küçük")
_NARROW_CUE = re.compile(r"\bdar\b|daral|küçük")


# Checklist findings start with the item's label: "Lateral ventriküller (boyut, simetri): …".
_CHECKLIST_LABEL = re.compile(r"^[^:]{0,80}\([^)]*\):\s*")


def _clauses(text: str) -> list[str]:
    body = _CHECKLIST_LABEL.sub("", _fold(text), count=1)
    return [c for c in _CLAUSE_SPLIT.split(body) if c and c.strip()]


def _clause_reading(clause: str, aspect: _Aspect) -> str | None:
    """'normal', 'abnormal' or None for one clause."""
    if _UNREADABLE.search(clause):
        return None
    abnormal = aspect.abnormal.search(clause)
    if abnormal:
        # "genişleme veya asimetri yok": the abnormal word is denied later in the clause.
        if _NEGATION.search(clause, abnormal.end()):
            return "normal"
        return "abnormal"
    if aspect.normal.search(clause):
        return "normal"
    return None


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
    """One reading per finding; a finding that says both ways (or neither) gives none."""
    if not _about(finding, aspect):
        return None
    readings = {r for r in (_clause_reading(c, aspect) for c in _clauses(finding.description)) if r}
    return readings.pop() if len(readings) == 1 else None


def wider_side(finding: Finding) -> str | None:
    """'sağ' / 'sol': the lateral ventricle a finding calls the wider one, if it names exactly one."""
    if not _about(finding, ASPECTS[0]):
        return None
    sides: set[str] = set()
    for clause in _clauses(finding.description):
        if not _SIDE_CUE.search(clause) or _UNREADABLE.search(clause):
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


def text_reading(text: str, key: str) -> str | None:
    """The reading a draft sentence gives of an aspect: 'normal', 'abnormal', or None for neither."""
    aspect = next(a for a in ASPECTS if a.key == key)
    if not _in_text(text, aspect):
        return None
    clauses = (_MIDLINE_PARTS.sub("orta hat", _COPULA.sub(r"\1", c)) for c in _clauses(text))
    return next((r for c in clauses if (r := _clause_reading(c, aspect))), None)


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
