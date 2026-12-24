"""Slices that were read two opposite ways are reported by code, not by the writer model (#485).

``app/models/reading_consistency.py`` finds the disagreement; a writer model still tends to state one
side as a fact. Here the draft gets one fixed sentence per disagreement: both readings, the findings
behind each, and that a specialist has to look. It does not say which reading is right.

The sentence is only ever added, at the end of a section. No word of the model is removed, moved or
changed: every attempt to replace its one-sided sentence lost something it said or left the next
sentence pointing at the wrong structure. Grounding flags the one-sided sentence as before. Only fresh
AI text goes through here, never a radiologist's edit.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from app.llm.grounding import INCONSISTENT_EN, INCONSISTENT_TR
from app.llm.structured_output import extract_markers, is_placeholder_text
from app.models.reading_consistency import READING_KEY, WIDER_SIDE, certain_reading
from app.schemas.findings import PotentialConflict, StructuredFindings
from app.schemas.report import DraftReport

_SECTIONS = ("findings", "impression", "recommendations")

_TOPIC = {
    "lateral_ventricle_symmetry": ("Lateral ventrikül simetrisi", "Symmetry of the lateral ventricles"),
    "lateral_ventricle_size": ("Lateral ventrikül boyutu", "Size of the lateral ventricles"),
    "midline_shift": ("Orta hat kayması", "Midline shift"),
    WIDER_SIDE: ("Hangi lateral ventrikülün daha geniş olduğu", "Which lateral ventricle is wider"),
}
_READING_EN = {
    "asimetrik": "asymmetric", "simetrik": "symmetric", "genişlemiş": "enlarged", "normal boyutta": "normal in size",
    "kayma var": "shifted", "kayma yok": "not shifted",
    "sağ daha geniş": "right wider", "sol daha geniş": "left wider",
}
# A section speaks about the matter when it cites one of these findings or holds one of these stems. On
# purpose wide: wording that no pattern knows still gets both readings beside it.
_VENTRICLE_STEM = re.compile(r"ventri|hidrosef|hydroceph|simetri|symmet|geniş|dilat|enlarg", re.I)
_STEM = {"midline_shift": re.compile(r"orta\s*(?:hat|çizgi)|midline|\bşift|\bkay(?:ma|mış|dı)|shift|deviasyon|deviye|sapma", re.I)}




def _written(key: str) -> re.Pattern[str]:
    """The fixed sentence of one matter in either language, whatever findings it cites."""
    tr, en = _TOPIC[key]
    side_tr = rf"bazı kesitlerde (?:{'|'.join(_READING_EN)}) \[[^\]]*\]"
    side_en = rf"(?:{'|'.join(_READING_EN.values())}) on some slices \[[^\]]*\]"
    return re.compile(
        rf"{tr} {INCONSISTENT_TR} {side_tr}, {side_tr}; uzman radyolog değerlendirmesi gerekir\."
        rf"|{en} {INCONSISTENT_EN} {side_en}, {side_en}; assessment by a specialist is required\."
    )


_WRITTEN = {key: _written(key) for key in _TOPIC}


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
            return f"{en} {INCONSISTENT_EN} {sides}; assessment by a specialist is required."
        sides = ", ".join(f"bazı kesitlerde {name} {cited(a)}" for name, a in self.sides)
        return f"{tr} {INCONSISTENT_TR} {sides}; uzman radyolog değerlendirmesi gerekir."

    def spoken_of_in(self, text: str) -> bool:
        return bool(self.aliases & set(extract_markers(text)) or _STEM.get(self.key, _VENTRICLE_STEM).search(text))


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


def _missing(report: DraftReport, disputes: list[_Dispute], language: str, name: str) -> list[str]:
    """The fixed sentences a section still needs."""
    text = getattr(report, name).text
    if name != "findings" and is_placeholder_text(text):
        return []
    # Without the fixed sentences: one of them may cite a finding of another dispute, and the answer has
    # to be the same when code reads its own draft again (``still_open``).
    own_words = text
    for d in disputes:
        own_words = _WRITTEN[d.key].sub("", own_words)
    return [
        d.sentence(language)
        for d in disputes
        # An impression is where a one-sided conclusion does harm, so it does not depend on recognising one.
        if not _WRITTEN[d.key].search(text) and (name != "recommendations" or d.spoken_of_in(own_words))
    ]


def _store(report: DraftReport, name: str, text: str) -> None:
    section = getattr(report, name)
    section.text = text.strip("\n")
    section.cited_finding_ids = [
        report.citation_map[a]
        for a in extract_markers(section.text)
        if a.startswith("F") and a in report.citation_map
    ]


def renew_copies(report: DraftReport, conflicts: list[PotentialConflict], language: str) -> None:
    """Fixed sentences the writer copied from the previous draft of a revision.

    A finding the radiologist ruled out is gone and the rest are renumbered, so a copy would cite the
    wrong findings: it gets today's findings, or goes when the matter is settled."""
    today = {d.key: d.sentence(language) for d in _disputes(report, conflicts)}
    for name in _SECTIONS:
        before = text = getattr(report, name).text
        for key, written in _WRITTEN.items():
            if key in today:
                text = written.sub(today[key], text)
            else:
                text = re.sub(rf"^[ \t]*(?:[-•*][ \t]+)?(?:{written.pattern})[ \t]*(?:\n|\Z)", "", text, flags=re.M)
                text = re.sub(rf"(?:{written.pattern})[ \t]*", "", text)
        if text != before:
            _store(report, name, text)


def write_conflicts(report: DraftReport, conflicts: list[PotentialConflict], language: str) -> None:
    """Add the fixed sentence for each disagreement: always to the findings and the impression, and to
    recommendations that speak about it."""
    disputes = _disputes(report, conflicts)
    for name in _SECTIONS:
        section = getattr(report, name)
        bullet = "- " if re.search(r"^\s*[-•*]\s", section.text, re.M) else ""
        added = [f"{bullet}{x}" for x in _missing(report, disputes, language, name)]
        if added:
            _store(report, name, "\n".join([section.text, *added]))


def reading_conflicts(findings: StructuredFindings) -> list[PotentialConflict]:
    """The disagreements code may write down: each side with the findings that give it beyond doubt.

    One that rests on a doubtful finding only keeps the warnings it always had."""
    by_id = {f.finding_id: f for f in findings.findings}
    certain = []
    for c in findings.potential_conflicts or []:
        key = (c.group_key or "").removeprefix(READING_KEY)
        if not c.readings or key not in _TOPIC:
            continue
        readings = {
            name: [i for i in ids if i in by_id and certain_reading(by_id[i], key) == name]
            for name, ids in c.readings.items()
        }
        if all(readings.values()):
            certain.append(c.model_copy(update={"readings": readings}))
    return certain


# Any word that can be about one of these readings, or about readings at all ("F2 doğru", "kayma yok").
# Stems, wide on purpose: a note taken for one leaves the wording to the radiologist, with the warnings.
_NOTE_RE = re.compile(
    r"\bf\d+\b|ventri|hidrosef|hydroceph|simetri|symmet|geniş|dilat|\bdar|boyut|normal|sınır|\bhat|çizgi|kay(?:ma|mış|dı)|\bşift"
    r"|korun|yerinde|bozuk|bozul|\bsağ|\bsol|taraf|\bfark|eşit|çeliş|tutarsız|uyumsuz|uyuşmaz|yer değiştir|\baynı|olağan|kısm|kısım|bölüm|artefakt|deviasyon|deviye|sapma|itil|\boku(?:ma|n)|kesit|\bilk\b|ikinci|esas|doğru|yanlış|cümle|ifade|büyü|küçü"
    r"|midline|shift|enlarg|\bwid|narrow|\bsize|\bleft|\bright|\bside|slice|reading|conflict|inconsisten"
)


def still_open(
    conflicts: list[PotentialConflict], previous: DraftReport, expert_note: str, language: str
) -> list[PotentialConflict]:
    """In a revision the radiologist asks for: the conflicts, if they left the draft as code wrote it and
    do not speak about the matter in their note; otherwise none, the wording is theirs.

    Every AI draft went through ``write_conflicts``, which changes nothing the second time. If a fixed
    sentence would have to be added to the previous draft, somebody took it out or wrote about the matter
    in a section that has none."""
    note = expert_note.replace("I", "ı").replace("İ", "i").lower()
    if _NOTE_RE.search(note):
        return []
    disputes = _disputes(previous, conflicts)
    return [] if any(_missing(previous, disputes, language, name) for name in _SECTIONS) else conflicts
