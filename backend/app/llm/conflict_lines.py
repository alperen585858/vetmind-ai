"""Slices that were read two opposite ways are reported by code, not by the writer model (#485).

``app/models/reading_consistency.py`` finds the disagreement; a writer model still tends to state one
side as a fact. Here the draft gets one fixed sentence per disagreement: both readings, the findings
behind each, and that a specialist has to look. It does not say which reading is right.

A sentence of the model is replaced only when it is about nothing but the disputed reading. One that
also says something else stays, with the fixed sentence in the same section, and grounding still
flags it. What was replaced is kept in ``GenerationMetadata.replaced_readings`` and shown to the
radiologist. Only fresh AI text goes through here, never a radiologist's edit.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from app.llm.safety_lines import split_sentences
from app.llm.structured_output import MARKER_GROUP_RE, extract_markers, is_placeholder_text
from app.models.reading_consistency import ASPECTS, READING_KEY, REST, REST_HEDGED, says_wider_side, text_reading
from app.schemas.findings import PotentialConflict, StructuredFindings
from app.schemas.report import DraftReport, ReplacedReading

_SECTIONS = ("findings", "impression", "recommendations")
_WIDER_SIDE = "lateral_ventricle_wider_side"

_TOPIC = {
    "lateral_ventricle_symmetry": ("Lateral ventrikül simetrisi", "Symmetry of the lateral ventricles"),
    "lateral_ventricle_size": ("Lateral ventrikül boyutu", "Size of the lateral ventricles"),
    "midline_shift": ("Orta hat kayması", "Midline shift"),
    _WIDER_SIDE: ("Hangi lateral ventrikülün daha geniş olduğu", "Which lateral ventricle is wider"),
}
_READING_EN = {
    "asimetrik": "asymmetric", "simetrik": "symmetric", "genişlemiş": "enlarged", "normal boyutta": "normal in size",
    "kayma var": "shifted", "kayma yok": "not shifted",
    "sağ daha geniş": "right wider", "sol daha geniş": "left wider",
}
# Every word of a sentence that is about nothing but these readings. Any other word (another
# structure, a measurement, a cause) means the sentence says more, and it stays.
_DEGREE = r"hafif\w*|minimal|belirgin\w*|orta derece\w*"
_HEDGE = r"olabilir|olası\w*|şüphe\w*|uyumlu\w*|muhtemel\w*|düşündür\w*"
_ONLY_THIS_RE = re.compile(
    r"(?:lateral|yan|ventrik[üu]l\w*|ventrikülomegali\w*|hidrosefali\w*|orta|hat\w*|yapı\w*|a?simetri\w*|bozuk\w*"
    r"|geniş\w*|dilat\w*|dar|daral\w*|büyük\w*|küçük\w*|boyut\w*|normal\w*|sınır\w*|kay(?:ma|mış)\w*|sağ\w*|sol\w*"
    r"|taraf\w*|göre|daha|fark\w*|korun\w*|yerinde\w*|görün(?:üm|mekte|üyor)\w*|izlen\w*|görül\w*|saptan\w*|gözlen\w*"
    r"|mevcut\w*|var|vardır|yok|yoktur|değil\w*|olarak|olup|ile|ve|veya|her|iki|bazı|diğer\w*|kesit\w*|arasında"
    r"|içinde\w*|bulgu\w*|derece\w*|" + _DEGREE + "|" + _HEDGE + r")"
)
_DEGREE_RE = re.compile(rf"\b(?:{_DEGREE})\b")
_HEDGE_RE = re.compile(rf"\b(?:{_HEDGE})\b")
# The model says itself that the slices disagree, as its prompt asks.
_ADMITS_RE = re.compile(r"kesitler arasında|çeliş|tutarsız|(?:bazı|diğer) kesit|across slices|some slices|inconsisten|conflict", re.I)
_ADMITTING_WORD_RE = re.compile(
    r"farklı\w*|tutarsız\w*|çeliş\w*|değerlendirilmi\w*|bildiril\w*|okun\w*|ise|oldu\w*|olabilece\w*|izlenebilece\w*|durum\w*"
    r"|beyin|mr|inceleme\w*|uzman\w*|radyolog\w*|kontrol\w*|öneril\w*|gerek\w*|değerlendirme\w*"
)
_WORD_RE = re.compile(r"[^\W_]+")
_BULLET_RE = re.compile(r"^\s*(?:[-•*]\s+|\d{1,2}[.)]\s+)?")


@dataclass(frozen=True)
class _Dispute:
    key: str
    sides: tuple[tuple[str, frozenset[str]], ...]  # reading -> the draft's [F#] aliases

    @property
    def aliases(self) -> frozenset[str]:
        return frozenset().union(*(a for _, a in self.sides))

    def sentence(self, language: str) -> str:
        def cited(aliases: frozenset[str]) -> str:
            return f"[{', '.join(sorted(aliases, key=lambda a: int(a[1:])))}]"

        tr, en = _TOPIC[self.key]
        if language == "en":
            sides = ", ".join(f"{_READING_EN[name]} on some slices {cited(a)}" for name, a in self.sides)
            return f"{en} was read inconsistently across slices: {sides}; assessment by a specialist is required."
        sides = ", ".join(f"bazı kesitlerde {name} {cited(a)}" for name, a in self.sides)
        return f"{tr} kesitler arasında tutarsız okunmuştur: {sides}; uzman radyolog değerlendirmesi gerekir."

    def stated_in(self, text: str) -> bool:
        if self.key == _WIDER_SIDE:
            return says_wider_side(text)
        return text_reading(text, self.key) is not None

    def one_side_cited(self, markers: set[str]) -> bool:
        return sum(bool(markers & a) for _, a in self.sides) == 1


def _dispute(conflict: PotentialConflict, alias_of: dict[str, str]) -> _Dispute | None:
    key = (conflict.group_key or "").removeprefix(READING_KEY)
    if key not in _TOPIC or not conflict.readings:
        return None
    sides = tuple(
        (name, frozenset(alias_of[i] for i in ids if i in alias_of)) for name, ids in conflict.readings.items()
    )
    return _Dispute(key, sides) if len(sides) == 2 and all(a for _, a in sides) else None


def _disputes(report: DraftReport, conflicts: list[PotentialConflict]) -> list[_Dispute]:
    alias_of = {fid: alias for alias, fid in report.citation_map.items() if alias.startswith("F")}
    return [d for c in conflicts if (d := _dispute(c, alias_of))]


def _bare(text: str) -> str:
    return MARKER_GROUP_RE.sub(" ", text).replace("I", "ı").replace("İ", "i").lower()


def _rest(part: str, markers: list[str], disputes: list[_Dispute]) -> list[str] | None:
    """None: ``part`` says more than the disputed readings and must stay. Otherwise what it also said
    about undisputed aspects, in fixed words."""
    said = [d for d in disputes if d.stated_in(part)]
    found = {m for m in markers if m.startswith("F")}
    if not said or not found <= frozenset().union(*(d.aliases for d in disputes)):
        return None
    bare = _bare(part)
    admits = bool(_ADMITS_RE.search(bare))
    if not all(
        _ONLY_THIS_RE.fullmatch(w) or (admits and _ADMITTING_WORD_RE.fullmatch(w)) for w in _WORD_RE.findall(bare)
    ):
        return None
    keys = {d.key for d in disputes}
    if says_wider_side(part) and _WIDER_SIDE not in keys and "lateral_ventricle_symmetry" not in keys:
        return None
    others = [
        (a.key, r) for a in ASPECTS
        if a.key not in keys and (r := text_reading(part, a.key))
        # "sağ daha geniş" is the disputed side itself, not a second statement about symmetry.
        and not (a.key == "lateral_ventricle_symmetry" and _WIDER_SIDE in keys and "simetri" not in bare)
    ]
    words = REST_HEDGED if _HEDGE_RE.search(bare) else REST
    if others and (_DEGREE_RE.search(bare) or any(o not in words for o in others)):
        return None  # fixed words would lose what the sentence says about it
    cite = f" [{', '.join(markers)}]" if markers else ""
    return [f"{words[o]}{cite}." for o in others]


def _without_disputed(sentence: str, disputes: list[_Dispute]) -> tuple[str, bool]:
    """The sentence without its parts about a disputed reading, and whether anything was taken out."""
    all_markers = extract_markers(sentence)
    disputed = frozenset().union(*(d.aliases for d in disputes))
    # A part without a marker of its own shares those at the end of the sentence.
    shared = [m for m in all_markers if m in disputed]
    parts = [p for p in sentence.split(";") if p.strip()]
    kept: list[str] = []
    rests: list[str] = []
    for part in parts:
        rest = _rest(part, extract_markers(part) or shared, disputes)
        if rest is None:
            kept.append(part.strip())
        else:
            rests += rest
    if len(kept) == len(parts):
        return sentence, False
    # "…; uzman kontrolü önerilir": the fixed sentence says this too.
    kept = [k for k in kept if not all(_ADMITTING_WORD_RE.fullmatch(w) for w in _WORD_RE.findall(_bare(k)))]
    if kept:
        text = "; ".join(kept).rstrip(" .")
        if all_markers and not MARKER_GROUP_RE.search(text):
            text += f" [{', '.join(all_markers)}]"
        first = {"i": "İ", "ı": "I"}.get(text[0], text[0].upper())
        rests.insert(0, f"{first}{text[1:]}.")
    return " ".join(rests), True


def _rewrite(
    text: str, disputes: list[_Dispute], language: str, *, always: bool
) -> tuple[str, list[str]]:
    fixed = {d.key: d.sentence(language) for d in disputes}
    wanted = [d.key for d in disputes] if always else []
    replaced: list[str] = []
    lines: list[str] = []
    place: int | None = None
    for line in text.split("\n"):
        bulleted = _BULLET_RE.match(line)
        lead = bulleted.group(0) if bulleted else ""
        out: list[str] = []
        touched = False
        for sentence in split_sentences(line[len(lead):]):
            if sentence.strip() in fixed.values():
                touched = True
                wanted += [k for k, s in fixed.items() if s == sentence.strip()]
                continue
            markers = set(extract_markers(sentence))
            about = [
                d for d in disputes if d.stated_in(sentence) or (language == "en" and d.one_side_cited(markers))
            ]
            admits = bool(_ADMITS_RE.search(sentence))
            if not admits:
                wanted += [d.key for d in about]
            rest, taken = (
                _without_disputed(sentence, disputes) if language == "tr" and (always or not admits) else (sentence, False)
            )
            if rest:
                out.append(rest)
            if taken:
                touched = True
                if not admits:
                    replaced.append(sentence.strip())
        if touched and place is None:
            place = len(lines)
        if out or not touched:
            lines.append(f"{lead}{' '.join(out)}" if touched else line)
    new = [fixed[k] for k in fixed if k in wanted]
    if not new:
        return text, []
    bullet = "- " if re.search(r"^\s*[-•*]\s", text, re.M) else ""
    at = len(lines) if place is None else place
    return "\n".join([*lines[:at], *(f"{bullet}{s}" for s in new), *lines[at:]]).strip("\n"), replaced


def write_conflicts(report: DraftReport, conflicts: list[PotentialConflict], language: str) -> None:
    """Put the fixed sentence for each disagreement in ``report``: always in the findings, and in any
    other section that states one side of it."""
    disputes = _disputes(report, conflicts)
    if not disputes:
        return
    for name in _SECTIONS:
        section = getattr(report, name)
        if name != "findings" and is_placeholder_text(section.text):
            continue
        text, replaced = _rewrite(section.text, disputes, language, always=name == "findings")
        if text == section.text:
            continue
        section.text = text
        section.cited_finding_ids = [
            report.citation_map[a] for a in extract_markers(text) if a.startswith("F") and a in report.citation_map
        ]
        report.generation.replaced_readings += [ReplacedReading(section=name, text=t) for t in replaced]
    if report.generation.replaced_readings:
        # A passage only a replaced sentence cited is no longer used.
        cited = {
            report.citation_map.get(a)
            for t in [report.technique.text, *(getattr(report, n).text for n in _SECTIONS),
                      *(f"[{c}]" for d in report.differentials for c in d.citations)]
            for a in extract_markers(t)
        }
        report.used_passage_ids = [i for i in report.used_passage_ids if i in cited]


def reading_conflicts(findings: StructuredFindings) -> list[PotentialConflict]:
    return [c for c in findings.potential_conflicts or [] if c.readings]


def still_open(
    conflicts: list[PotentialConflict], previous: DraftReport, expert_note: str, language: str
) -> list[PotentialConflict]:
    """In a revision the radiologist asks for: only conflicts they left as code wrote them. One they
    reworded, removed or speak about in their note is theirs to word."""
    note = expert_note.replace("I", "ı").replace("İ", "i").lower()
    if re.search(r"ventrik|ventric|simetri|symmetr|orta\s*hat|midline|çeliş|tutarsız|conflict|inconsisten", note):
        return []
    alias_of = {fid: alias for alias, fid in previous.citation_map.items() if alias.startswith("F")}
    return [
        c for c in conflicts
        if (d := _dispute(c, alias_of)) and d.sentence(language) in previous.findings.text
    ]
