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

Two levels of trust. The patterns are wide and may misread a sentence: good enough for a warning. What
code writes into a report (#485) rests on ``certain_reading`` only: a closed set of words and sentence
forms, where one unknown word means that the finding is not used.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from app.schemas.enums import FindingStatus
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

READING_KEY = "reading:"  # prefix of a reading conflict's group_key
WIDER_SIDE = "lateral_ventricle_wider_side"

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


# --- Certain readings -------------------------------------------------------------------------------
# Nothing here is guessed from what is missing: a clause that touches the aspect has to consist of these
# words, in one of the forms below. "genişlememiştir", "olmaksızın", "kanama yoktur" are not in it.
_VENTRICLE = r"ventrikül(?:ler)?(?:in|ün|de|i|ü)?"
_PLAIN = re.compile(
    rf"lateral|yan|{_VENTRICLE}|her|iki|orta|hat|hatta|t1|t2|fla[iı]r(?:'de|'da)?|[iı]mg-\d+(?:'de|'da|'te|'ta)?"
    r"|hafif|hafifçe|minimal|belirgin|derecede|sağ|sol|sağa|sola|sağda|solda|taraf|tarafa|tarafta|soluna|sağına|göre|daha"
)
_ABNORMAL_NOUN = {
    "lateral_ventricle_symmetry": r"asimetri(?:si)?",
    "lateral_ventricle_size": r"genişleme(?:si)?|dilatasyon(?:u)?",
    "midline_shift": r"kayma(?:sı)?",
}
_ABNORMAL_WORD = {
    "lateral_ventricle_symmetry": r"asimetrik(?:tir)?|daha (?:geniş|büyük|dar|küçük)(?:tir|tür|dır)?",
    "lateral_ventricle_size": r"(?<!daha )(?:geniş(?:tir)?|genişlemiş(?:tir)?|dilate(?:dir)?)|boyut(?:u|ları) (?:hafifçe )?artmış(?:tır)?",
    "midline_shift": r"kaymış(?:tır)?",
}
_NORMAL_WORD = {
    "lateral_ventricle_symmetry": r"simetrik(?:tir)?|simetri(?:si)? korunmuş(?:tur)?",
    "lateral_ventricle_size": (
        r"(?:boyut(?:u|ları) )?normal sınırlar(?:da|dadır| içinde| içindedir)|boyut(?:u|ları) normal(?:dir)?"
        r"|normal boyut(?:ta|tadır|larda|lardadır)"
    ),
    "midline_shift": r"(?<=hat )(?:korunmuş(?:tur)?|yerinde(?:dir)?|normal(?:dir)?)",
}
_SAYS_SO = (
    r"var|vardır|mevcut|mevcuttur|izleniyor|izlenmekte|izlenmektedir|izlendi|izlenmiştir|görülüyor|görülmekte|görülmektedir"
    r"|görüldü|saptandı|saptanmıştır|görünüyor|görünür|görünmekte|görünmektedir|görünümde|görünümdedir"
    r"|görünüm (?:gösterir|var|vardır|mevcut|mevcuttur|izleniyor|izlenmektedir)"
)
_DENIES = (
    r"yok|yoktur|mevcut değil|mevcut değildir|izlenmiyor|izlenmemekte|izlenmemektedir|izlenmedi|izlenmemiştir|görülmüyor"
    r"|görülmemekte|görülmemektedir|görülmedi|görülmemiştir|saptanmadı|saptanmamıştır|saptanmamaktadır|gözlenmedi|gözlenmemiştir"
)
_END = re.compile(rf"(?:^|\s+)(?:(?P<denies>{_DENIES})|(?P<not>değil|değildir)|(?P<so>{_SAYS_SO}))$")
# Named beside the reading in one denial: "asimetri veya kitle etkisi yok".
_ALSO_DENIED = re.compile(r"\s+(?:veya|ya da)\s+(?:sulkus silinmesi|kitle etkisi|herniasyon)(?=\s)")
# Anything that may be a statement about the aspect: such a clause has to be understood.
_TOUCHES = {
    "lateral_ventricle_symmetry": re.compile(r"simetri|\bdaha\b|\bfark|\beşit"),
    "lateral_ventricle_size": re.compile(r"(?<!daha )(?:geniş|\bdar|büyü|küçü)|dilat|boyut|normal|hidrosef|megali"),
    "midline_shift": re.compile(r"\bhat|midline|kay(?:ma|mış|dı|ık)|şift"),
    WIDER_SIDE: re.compile(r"\bdaha\b|\bgöre\b|\bfark|\beşit"),
}


def _full(words: str, text: str) -> bool:
    return re.fullmatch(words, text) is not None


def _all_known(text: str) -> bool:
    """Every word is a known one, once the terms of all aspects are taken out."""
    for table in (_NORMAL_WORD, _ABNORMAL_WORD, _ABNORMAL_NOUN):
        for terms in table.values():
            text = re.sub(rf"(?<![\w-])(?:{terms})(?![\w-])", " ", text)
    return all(w == "ve" or _PLAIN.fullmatch(w) for w in text.split())


def _has(terms: str, text: str) -> bool:
    return re.search(rf"(?<![\w-])(?:{terms})(?![\w-])", text) is not None


_RELATIVE = re.compile(r"\b(?:daha|göre)\b")
# "belirgin asimetri yok" leaves a mild one open.
_DEGREES = re.compile(r"\b(?:belirgin|hafif|hafifçe|minimal|derecede)\b")
# Statements beside the reading that change nothing about it.
_ELSE = r"(?:(?:periventriküler|serebral) )?(?:kitle etkisi|kitle|ödem|kanama|herniasyon|sulkus silinmesi)"
_HARMLESS = re.compile(
    rf"{_ELSE}(?: (?:veya|ya da|ve) {_ELSE})* (?:{_DENIES})"
    rf"|(?:her iki )?lateral ventriküller (?:{_SAYS_SO})"
)


def _certain_clause(clause: str, key: str) -> str | None:
    """'normal' / 'abnormal' when the clause has one of the known forms, else None."""
    text = " ".join(clause.split())
    if (end := _END.search(text)) and end["denies"]:
        text = _ALSO_DENIED.sub("", text)
    if _RELATIVE.search(text):
        # "daha geniş" is an asymmetry only when one side is named: "her iki ventrikül daha geniş" is not.
        return "abnormal" if key == "lateral_ventricle_symmetry" and _certain_side(text) else None
    end = _END.search(text)
    body = text[: end.start()].strip() if end else text
    sided = _SIDE_TOKEN.search(body) is not None
    noun, word, normal = (_has(t[key], body) for t in (_ABNORMAL_NOUN, _ABNORMAL_WORD, _NORMAL_WORD))
    if end and end["denies"]:
        # "genişleme veya asimetri yok": nouns only. One side without it does not make both normal.
        items = re.split(r"\s+(?:veya|ya da|ve)\s+", body)
        nouns = "|".join(_ABNORMAL_NOUN.values())
        listed = all(re.search(rf"(?:^|\s)(?:{nouns})$", i) for i in items)
        rest = re.sub(rf"(?<!\w)(?:{nouns}|veya|ya da|ve)(?!\w)", " ", body)
        plain = all(_PLAIN.fullmatch(w) for w in rest.split()) and not _DEGREES.search(rest)
        return "normal" if noun and listed and plain and not sided else None
    if end and end["not"]:
        # "simetrik değil" / "asimetrik değildir": the only statement of the clause.
        opposite = {"simetrik": "abnormal", "asimetrik": "normal"}
        *before, last = body.split() or [""]
        if key != "lateral_ventricle_symmetry" or last not in opposite or sided:
            return None
        return opposite[last] if all(_PLAIN.fullmatch(w) for w in before) and not _DEGREES.search(body) else None
    if not _all_known(body):
        return None
    if normal and not (noun or word):
        return None if sided else "normal"
    return "abnormal" if (noun or word) and not normal else None


_COMPARES = re.compile(
    rf"(?:lateral ventriküllerde )?(?P<side>sağ|sol)(?:da| taraf| tarafta| (?:lateral |yan )?ventrikül)?"
    r"(?: (?:sol tarafa|sağ tarafa|sola|sağa|soluna|sağına) göre)?(?: (?:hafif|hafifçe|belirgin|minimal))?"
    rf" daha (?:(?P<wide>geniş|büyük)|dar|küçük)(?:tir|tür|dır)?(?: (?:{_SAYS_SO}))?"
)


def _certain_side(clause: str) -> str | None:
    m = _COMPARES.fullmatch(" ".join(clause.split()))
    if not m:
        return None
    other = {"sağ": "sol", "sol": "sağ"}
    return f"{m['side'] if m['wide'] else other[m['side']]} daha geniş"


# The place a finding is filed under; any other one may limit or change what the description says.
_PLACE = re.compile(
    r"(?:beyin|braın|brain)?[\s/,-]*(?:(?:sağ|sol|her iki) )?(?:(?:lateral |yan )?ventrikül(?:ler)?|orta hat(?: yapıları)?)?"
    r"(?: \((?:boyut, simetri|şift)\))?:?"
)


def _understood(part: str) -> bool:
    text = " ".join(part.split())
    return bool(
        _HARMLESS.fullmatch(text) or _certain_side(text) or any(_certain_clause(text, a.key) for a in ASPECTS)
    )


def certain_reading(finding: Finding, key: str) -> str | None:
    """The reading (``readings`` name) a finding gives beyond doubt, else None.

    The whole finding has to be understood, not only the part about the aspect: any other sentence may
    take the reading back ("Bu kesin değildir."). All parts about the aspect have to agree.
    ``uncertain`` with its note does not count against a finding: it is the default of the pipeline, and
    the sentence says how slices were read, not that a reading holds."""
    if finding.finding_status is FindingStatus.NOT_ASSESSED:
        return None
    text = _fold(f"{finding.anatomical_location} . {finding.description}")
    midline = key == "midline_shift"
    if not midline and (not _LATERAL_VENTRICLES.search(text) or _OTHER_VENTRICLES.search(text)):
        return None
    if re.search(r"\b(?:[iı]{3}|[iı]v)\b", text):
        return None
    aspect = next((a for a in ASPECTS if a.key == key), None)
    found: set[str | None] = set()
    label = _CHECKLIST_LABEL.match(_fold(finding.description))
    places = [_fold(finding.anatomical_location).strip(), label.group(0).strip() if label else ""]
    if not all(_PLACE.fullmatch(p) for p in places):
        return None
    filed_under_a_side = any(_SIDE_TOKEN.search(p) for p in places)
    one_side = False
    for clause in _clauses(finding.description):
        parts = [p.strip() for p in clause.split(",")]
        for i, part in enumerate(parts):
            if not _understood(part):
                return None
            one_side = one_side or _SIDE_TOKEN.search(part) is not None
            if not _TOUCHES[key].search(part):
                continue
            # Without a verb of its own, what follows a comma may still decide it.
            if not (i == len(parts) - 1 or _END.search(part) or re.search(r"[td][iıuü]r$", part)):
                return None
            if aspect is None:
                found.add(_certain_side(part))
            else:
                reading = _certain_clause(part, key)
                names = {"normal": aspect.normal_label, "abnormal": aspect.abnormal_label}
                found.add(names[reading] if reading else None)
    reading_name = found.pop() if len(found) == 1 else None
    # "simetrik. Sağ taraf hafif geniş." qualifies itself, and one side does not make both normal.
    if aspect is None and reading_name and _has(_NORMAL_WORD["lateral_ventricle_symmetry"], text):
        return None
    if aspect and reading_name == aspect.normal_label and (filed_under_a_side or (one_side and reading_name == "simetrik")):
        return None
    return reading_name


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
    if certain := certain_reading(finding, aspect.key):
        return "abnormal" if certain == aspect.abnormal_label else "normal"
    readings = {r for r in (_clause_reading(c, aspect) for c in _clauses(finding.description)) if r}
    return readings.pop() if len(readings) == 1 else None


def wider_side(finding: Finding) -> str | None:
    """'sağ' / 'sol': the lateral ventricle a finding calls the wider one, if it names exactly one."""
    if not _about(finding, ASPECTS[0]):
        return None
    if certain := certain_reading(finding, WIDER_SIDE):
        return certain.split()[0]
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
                key=WIDER_SIDE,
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
