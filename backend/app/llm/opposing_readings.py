"""Opposite readings across slices (#485): the code, not the writer model, words them.

The image-reading model reads slices in groups; one group may call a structure symmetric and
another asymmetric (``app/models/reading_consistency.py`` finds this). The writer was asked to
give both readings, yet could still state one of them alone. After every draft, per conflict:

- findings: sentences stating one reading (by their words, or by citing one side's findings
  only) and sentences citing nothing but the conflict's findings give way to one fixed, hedged
  sentence with both readings and their [F#] markers. A finding that only a removed sentence
  cited comes back as its own plain line, so nothing is lost;
- impression: the same sentences go and a fixed hedge is always added;
- recommendations: sentences stating one reading go.

It never says which reading is right and does not change a draft without such a conflict.
Reading a sentence's words works for Turkish only; English drafts are checked by markers.
"""

from __future__ import annotations

import re

from app.llm.grounding import report_sentences
from app.llm.interfaces import LLMGenerationInput, ReadingConflictRef
from app.llm.prompts import CitationAliases
from app.llm.structured_output import (
    HAS_FINDINGS_EMPTY_SECTION,
    auto_findings_text,
    extract_markers,
    is_placeholder_text,
)
from app.models.reading_consistency import sentence_readings
from app.schemas.report import DraftReport

# English names for the aspects of reading_consistency (Turkish is the source wording).
_EN_LABEL = {
    "lateral_ventricle_symmetry": "Lateral ventricle symmetry",
    "lateral_ventricle_size": "Lateral ventricle size",
    "midline_shift": "Midline shift",
    "lateral_ventricle_wider_side": "Which lateral ventricle is wider",
}
_EN_READING = {
    "asimetrik": "asymmetric",
    "simetrik": "symmetric",
    "genişlemiş": "enlarged",
    "normal boyutta": "normal size",
    "kayma var": "shifted",
    "kayma yok": "not shifted",
    "sağ daha geniş": "right wider",
    "sol daha geniş": "left wider",
}
_FINDINGS_TEXT = {
    "tr": "{label} kesitler arasında farklı okunmuştur: {sides}. Hangi okumanın doğru olduğu "
    "görüntülerin uzman tarafından incelenmesiyle belirlenmelidir.",
    "en": "{label} was read differently across slices: {sides}. Which reading is correct must be "
    "determined by a specialist reviewing the images.",
}
_IMPRESSION_TEXT = {
    "tr": "{label} için kesitler arasında tutarsız okuma vardır; bu konuda kesin bir yargı verilmemiştir.",
    "en": "Readings of {label_lower} are inconsistent across slices; no firm conclusion is given on it.",
}
_MAX_MARKERS = 6  # per reading in the fixed sentence


def _label(conflict: ReadingConflictRef, lang: str) -> str:
    if lang == "en":
        return _EN_LABEL.get(conflict.key, conflict.label)
    return conflict.label[:1].upper() + conflict.label[1:]


def _sides(conflict: ReadingConflictRef, alias_of: dict[str, str], lang: str) -> str:
    parts = []
    for name, ids in conflict.readings.items():
        aliases = [alias_of[i] for i in ids if i in alias_of][:_MAX_MARKERS]
        shown = _EN_READING.get(name, name) if lang == "en" else name
        parts.append(f"{shown} [{', '.join(aliases)}]" if aliases else shown)
    return " / ".join(parts)


def _drop(text: str, sentences: list[str]) -> str:
    for s in sentences:
        text = text.replace(s, "", 1)
    lines = [re.sub(r"[ \t]{2,}", " ", ln).rstrip() for ln in text.splitlines()]
    # A list line left with only its bullet goes too.
    return "\n".join(ln for ln in lines if ln.strip(" -•*").strip()).strip()


def _cited(sentence: str) -> set[str]:
    return {m for m in extract_markers(sentence) if m.startswith("F")}


def _one_sided(sentence: str, conflict: ReadingConflictRef, sides: list[set[str]]) -> bool:
    """States one reading of the conflict: by its words (Turkish), or else by its markers."""
    said = sentence_readings(sentence, conflict.key)
    if said:
        return len(said) == 1
    cited = _cited(sentence)
    return sum(bool(cited & side) for side in sides) == 1


def _to_remove(
    text: str, conflict: ReadingConflictRef, sides: list[set[str]], own: tuple[str, ...], *, conflict_only: bool
) -> list[str]:
    """Sentences stating one reading; with ``conflict_only`` also those citing nothing but its findings."""
    members = set().union(*sides)
    out = []
    for sentence in report_sentences(text):
        if any(sentence in o for o in own):
            continue  # the code's own wording from an earlier pass
        cited = _cited(sentence)
        if _one_sided(sentence, conflict, sides) or (conflict_only and cited and cited <= members):
            out.append(sentence)
    return out


def _bullet(text: str) -> str:
    return "- " if any(ln.lstrip().startswith(("- ", "• ")) for ln in text.splitlines()) else ""


def _recover(gone: list[str], text: str, members: set[str], report: DraftReport, gen: LLMGenerationInput,
             lang: str) -> str:
    """Findings that only a removed sentence cited come back as their own plain line."""
    still = set(extract_markers(text))
    lost = sorted({a for s in gone for a in _cited(s)} - members - still, key=lambda a: int(a[1:]))
    known = {f.finding_id for f in gen.findings}
    lost = [a for a in lost if report.citation_map.get(a) in known]
    if not lost:
        return text
    lines = auto_findings_text(gen, CitationAliases(findings={a: report.citation_map[a] for a in lost}), lang)
    return "\n".join([text, *lines.splitlines()[1:]]).strip()


def enforce_reading_conflicts(report: DraftReport, generation: LLMGenerationInput) -> None:
    """Word each opposite-reading conflict with the fixed hedged sentences (see module doc)."""
    conflicts = [c for c in generation.reading_conflicts if len(c.readings) >= 2]
    if not conflicts:
        return
    lang = "en" if generation.language == "en" else "tr"
    alias_of = {fid: alias for alias, fid in report.citation_map.items()}
    fixed: list[str] = []
    for conflict in conflicts:
        sides = [{alias_of[i] for i in ids if i in alias_of} for ids in conflict.readings.values()]
        if sum(bool(s) for s in sides) < 2:
            continue  # the draft cannot cite both readings: nothing to word
        members = set().union(*sides)
        label = _label(conflict, lang)
        sentence = _FINDINGS_TEXT[lang].format(label=label, sides=_sides(conflict, alias_of, lang))
        hedge = _IMPRESSION_TEXT[lang].format(label=label, label_lower=label[:1].lower() + label[1:])
        own = (sentence, hedge)
        before = (report.findings.text, report.impression.text, report.recommendations.text)

        findings = report.findings
        if not is_placeholder_text(findings.text):
            # The code is the only author on this topic in the findings.
            gone = _to_remove(findings.text, conflict, sides, own, conflict_only=True)
            text = _recover(gone, _drop(findings.text, gone), members, report, generation, lang)
            if sentence not in text:
                text = f"{text}\n{_bullet(text)}{sentence}".strip()
            findings.text = text

        impression = report.impression
        if not is_placeholder_text(impression.text):
            gone = _to_remove(impression.text, conflict, sides, own, conflict_only=True)
            text = _drop(impression.text, gone)
            if hedge not in text:
                text = f"{text}\n{_bullet(text)}{hedge}".strip()
            impression.text = text

        recommendations = report.recommendations
        if not is_placeholder_text(recommendations.text):
            gone = _to_remove(recommendations.text, conflict, sides, own, conflict_only=False)
            if gone:
                text = _drop(recommendations.text, gone)
                recommendations.text = text or HAS_FINDINGS_EMPTY_SECTION[lang]["recommendations"]

        if (report.findings.text, report.impression.text, report.recommendations.text) != before:
            fixed.append(conflict.key)
    if fixed:
        report.generation.fixed_reading_conflicts = [
            *report.generation.fixed_reading_conflicts,
            *(k for k in fixed if k not in report.generation.fixed_reading_conflicts),
        ]
