"""Slices that were read two opposite ways are reported by code, not by the writer model (#485).

``app/models/reading_consistency.py`` finds the disagreement; a writer model still tends to state one
side as a fact. Here the draft gets one fixed sentence per disagreement: both readings, the findings
behind each, and that a specialist has to look. It does not say which reading is right.

A sentence of the model is replaced only when every word of it is about the disputed reading. Any other
sentence stays word for word, with the fixed sentence in the same section, and grounding still flags
it: code never rewords what the model said. A replaced sentence that gave one side is kept in
``GenerationMetadata.replaced_readings`` and shown to the radiologist. Only fresh AI text goes through
here, never a radiologist's edit.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from app.llm.safety_lines import split_sentences
from app.llm.structured_output import MARKER_GROUP_RE, extract_markers, is_placeholder_text
from app.models.reading_consistency import READING_KEY, says_wider_side, text_reading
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
# Words a sentence may hold and still be about nothing but the disputed reading: these, and those of the
# aspects in dispute. Any other word (another structure or aspect, a side, a measurement, a cause, an
# advice) means the sentence says more, and it stays.
_COMMON = (
    r"lateral|yan|ventrik[üu]l(?!omegali)\w*|izlen\w*|görül\w*|görün(?:üm|mekte|üyor)\w*|saptan\w*|gözlen\w*|mevcut\w*"
    r"|var|vardır|yok|yoktur|değil\w*|olarak|olup|ile|ve|veya|her|iki|bulgu\w*|hafif\w*|minimal|belirgin\w*"
    r"|olabilir|olası\w*|şüphe\w*|uyumlu\w*|muhtemel\w*"
)
_OF_ASPECT = {
    "lateral_ventricle_symmetry": r"a?simetri\w*|bozuk\w*|korun\w*",
    "lateral_ventricle_size": r"geniş\w*|dilat\w*|ventrikülomegali\w*|boyut\w*|normal\w*|sınır\w*|içinde\w*|art(?:mış|ış)\w*",
    "midline_shift": r"orta|hat\w*|yapı\w*|kay(?:ma|mış)\w*|korun\w*|yerinde\w*|normal\w*",
    _WIDER_SIDE: r"sağ\w*|sol\w*|taraf\w*|göre|daha|geniş(?:tir)?|dar(?:dır)?|büyük(?:tür)?|küçük(?:tür)?",
}
# The model says itself that the slices disagree, as its prompt asks.
_DISAGREE_RE = re.compile(r"çeliş|tutarsız|farklı değerlendiril|inconsisten|conflict", re.I)
_SOME_SLICES_RE = re.compile(r"kesitler arasında|(?:bazı|diğer) kesit|across slices|some slices", re.I)
_DISAGREEING = (
    r"bazı|diğer\w*|kesit\w*|arasında|farklı|tutarsız\w*|çelişki\w*|değerlendirilmi\w*|bildirilmi\w*|okunmu\w*|ise"
    r"|oldu\w*|olabilece\w*|izlenebilece\w*"
)
# The fixed sentence asks for this too.
_ASKS_SPECIALIST_RE = re.compile(
    r"[;,]\s*uzman(?: radyolog)? (?:kontrolü|değerlendirmesi) (?:önerilir|gerekir|gereklidir)", re.I
)
_WORD_RE = re.compile(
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


def _admits(sentence: str, about: list[_Dispute]) -> bool:
    """The sentence reports the disagreement itself. Naming "some slices" is not enough: it has to cite
    both readings; and one that cites a single reading never does."""
    markers = set(extract_markers(sentence))
    if any(d.one_side_cited(markers) for d in about):
        return False
    if _DISAGREE_RE.search(sentence):
        return True
    return bool(_SOME_SLICES_RE.search(sentence)) and all(markers & a for d in about for _, a in d.sides)


def _says_only_this(sentence: str, about: list[_Dispute], disputes: list[_Dispute], admits: bool) -> bool:
    cited = {m for m in extract_markers(sentence) if m.startswith("F")}
    if not about or not cited <= frozenset().union(*(d.aliases for d in about)):
        return False
    bare = MARKER_GROUP_RE.sub(" ", _ASKS_SPECIALIST_RE.sub(" ", sentence) if admits else sentence)
    words = "|".join([_COMMON, *(_OF_ASPECT[d.key] for d in disputes), *([_DISAGREEING] if admits else [])])
    return all(re.fullmatch(words, w) for w in _WORD_RE.findall(bare.replace("I", "ı").replace("İ", "i").lower()))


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
            admits = bool(about) and _admits(sentence, about)
            if not admits:
                wanted += [d.key for d in about]
            # The model's own report of the disagreement gives way only in the findings.
            if language == "tr" and (always or not admits) and _says_only_this(sentence, about, disputes, admits):
                touched = True
                if not admits:
                    replaced.append(sentence.strip())
            else:
                out.append(sentence)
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


def _reworded(previous: DraftReport, dispute: _Dispute) -> bool:
    """The radiologist wrote about this reading themselves, in any section of the draft they had."""
    for name in _SECTIONS:
        by_ai = previous.ai_sections.get(name)
        text = getattr(previous, name).text
        if by_ai is None or text == by_ai:
            continue
        for line in text.split("\n"):
            for sentence in split_sentences(line):
                if sentence.strip() not in by_ai and dispute.stated_in(sentence):
                    return True
    return False


def still_open(
    conflicts: list[PotentialConflict], previous: DraftReport, expert_note: str, language: str
) -> list[PotentialConflict]:
    """In a revision the radiologist asks for: only conflicts they left as code wrote them. One they
    removed, wrote about in any section or speak about in their note is theirs to word."""
    note = expert_note.replace("I", "ı").replace("İ", "i").lower()
    if re.search(r"ventrik|ventric|simetri|symmetr|orta\s*hat|midline|çeliş|tutarsız|conflict|inconsisten", note):
        return []
    alias_of = {fid: alias for alias, fid in previous.citation_map.items() if alias.startswith("F")}
    return [
        c for c in conflicts
        if (d := _dispute(c, alias_of))
        and d.sentence(language) in previous.findings.text
        and not _reworded(previous, d)
    ]
