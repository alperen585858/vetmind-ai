"""Opposite readings across slices (#485): the code, not the writer model, words them.

The image-reading model reads slices in groups; one group may call a structure symmetric and
another asymmetric (``app/models/reading_consistency.py`` finds this). The writer was asked to
give both readings, yet could still state one of them alone. After every draft, per conflict:

- in findings, impression and recommendations, the parts of sentences that state a reading
  (by their words) are taken out; the rest of each sentence stays with its citations, so
  other content is never lost. When the words are not recognised (other wording, English), a
  sentence about the structure that cites only one side's findings loses the parts naming
  the structure. A sentence not about the structure is never touched;
- findings get one fixed, hedged sentence with both readings and their [F#] markers; another
  finding cited only in a sentence removed whole comes back as its own plain line;
- the impression (the summary a reader looks at first) is stricter: every part that names the
  structure or one of its readings goes, whatever its wording or citation, and the fixed hedge
  always comes in; other findings cited only there come back as their own line (owner's choice,
  2026-12-24: a note on the same structure, e.g. no haemorrhage, stays in the findings).

It never says which reading is right and does not change a draft without such a conflict.
Reading a sentence's words works for Turkish only; in English only the citations show the side,
so an uncited one-sided English sentence stays (rules cannot know every wording: the grounding
check and the specialist's approval remain the last line).
"""

from __future__ import annotations

import re

from app.llm.grounding import report_sentences
from app.llm.interfaces import LLMGenerationInput, ReadingConflictRef
from app.llm.prompts import CitationAliases
from app.llm.structured_output import (
    HAS_FINDINGS_EMPTY_SECTION,
    MARKER_GROUP_RE,
    auto_findings_text,
    extract_markers,
    is_placeholder_text,
)
from app.models.reading_consistency import mentions_structure, reading_parts, split_parts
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


def _cited(sentence: str) -> set[str]:
    return {m for m in extract_markers(sentence) if m.startswith("F")}


def _capital(text: str) -> str:
    head = {"i": "İ", "ı": "I"}.get(text[:1], text[:1].upper())
    return head + text[1:]


def _one_side(sentence: str, sides: list[set[str]]) -> bool:
    cited = _cited(sentence)
    return sum(bool(cited & side) for side in sides) == 1


def _without_topic(sentence: str, key: str) -> str | None:
    """The sentence without every part that names the structure or one of its readings; None if
    no part does. The impression's rule: whatever the wording or citation, it does not speak on
    the topic of a conflict, the fixed hedge does."""
    pieces = split_parts(sentence)
    keep = [p for p in pieces if not mentions_structure(p, key)]
    if len(keep) == len(pieces):
        if not mentions_structure(sentence, key):
            return None
        keep = []  # the structure is named across parts: the whole sentence is about it
    return _rebuild(keep, sentence)


def _rebuild(keep: list[str], sentence: str) -> str:
    keep = [k.strip().rstrip(".").strip() for k in keep]
    keep = [k for k in keep if MARKER_GROUP_RE.sub("", k).strip(" .;,")]
    if not keep:
        return ""
    text = _capital(", ".join(keep))
    if not extract_markers(text) and (markers := extract_markers(sentence)):
        text = f"{text} [{', '.join(dict.fromkeys(markers))}]"  # its citations stay with it
    return f"{text}."


def _without_readings(sentence: str, key: str, sides: list[set[str]]) -> str | None:
    """The sentence without its parts that state a reading of ``key``; None if it states none.

    "Lateral ventriküller simetrik olup sağ frontalde kitle izlenmektedir [F1]." keeps
    "Sağ frontalde kitle izlenmektedir [F1]." Only what states a reading goes; the rest stays.
    When the words are not recognised (other wording, or English), a sentence about the
    structure that cites one side's findings only loses the parts naming the structure."""
    parts = reading_parts(sentence, key)
    if any(reading for _, reading in parts):
        keep = [p for p, reading in parts if not reading]
    elif mentions_structure(sentence, key) and _one_side(sentence, sides):
        pieces = split_parts(sentence)
        keep = [p for p in pieces if not mentions_structure(p, key)]
        if len(keep) == len(pieces):
            keep = []  # the structure is named across parts: the whole sentence is about it
    else:
        return None
    return _rebuild(keep, sentence)


def _remove_readings(
    text: str, key: str, sides: list[set[str]], own: tuple[str, ...], *, whole_topic: bool = False
) -> tuple[str, list[str]]:
    """``text`` without what states a reading of ``key``, and the sentences removed whole."""
    gone: list[str] = []
    for sentence in report_sentences(text):
        if any(sentence in o for o in own):
            continue  # the code's own wording from an earlier pass
        new = _without_topic(sentence, key) if whole_topic else _without_readings(sentence, key, sides)
        if new is None:
            continue
        text = text.replace(sentence, new, 1)
        if not new:
            gone.append(sentence)
    lines = [re.sub(r"[ \t]{2,}", " ", ln).rstrip() for ln in text.splitlines()]
    # A list line left with only its bullet goes too.
    return "\n".join(ln for ln in lines if ln.strip(" -•*").strip()).strip(), gone


def _bullet(text: str) -> str:
    return "- " if any(ln.lstrip().startswith(("- ", "• ")) for ln in text.splitlines()) else ""


def _recover(gone: list[str], text: str, members: set[str], report: DraftReport, gen: LLMGenerationInput,
             lang: str) -> str:
    """Other findings that only a removed sentence cited come back as their own plain line."""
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
    plans = []
    for conflict in conflicts:
        sides = [{alias_of[i] for i in ids if i in alias_of} for ids in conflict.readings.values()]
        if sum(bool(s) for s in sides) < 2:
            continue  # the draft cannot cite both readings: nothing to word
        label = _label(conflict, lang)
        sentence = _FINDINGS_TEXT[lang].format(label=label, sides=_sides(conflict, alias_of, lang))
        hedge = _IMPRESSION_TEXT[lang].format(label=label, label_lower=label[:1].lower() + label[1:])
        plans.append((conflict, sides, sentence, hedge))
    # Every conflict's fixed wording is the code's own: one conflict's pass must not cut another's
    # (two conflicts on the lateral ventricles, e.g. symmetry and size).
    own = tuple(text for _, _, sentence, hedge in plans for text in (sentence, hedge))
    for conflict, sides, sentence, hedge in plans:
        members = set().union(*sides)
        before = (report.findings.text, report.impression.text, report.recommendations.text)

        findings = report.findings
        if not is_placeholder_text(findings.text):
            text, gone = _remove_readings(findings.text, conflict.key, sides, own)
            text = _recover(gone, text, members, report, generation, lang)
            if sentence not in text:
                text = f"{text}\n{_bullet(text)}{sentence}".strip()
            findings.text = text

        impression = report.impression
        if not is_placeholder_text(impression.text):
            text, gone = _remove_readings(impression.text, conflict.key, sides, own, whole_topic=True)
            text = _recover(gone, text, members, report, generation, lang)
            if hedge not in text:
                text = f"{text}\n{_bullet(text)}{hedge}".strip()
            impression.text = text

        recommendations = report.recommendations
        if not is_placeholder_text(recommendations.text):
            text, _ = _remove_readings(recommendations.text, conflict.key, sides, own)
            if text != recommendations.text:
                recommendations.text = text or HAS_FINDINGS_EMPTY_SECTION[lang]["recommendations"]

        if (report.findings.text, report.impression.text, report.recommendations.text) != before:
            fixed.append(conflict.key)
    if fixed:
        report.generation.fixed_reading_conflicts = [
            *report.generation.fixed_reading_conflicts,
            *(k for k in fixed if k not in report.generation.fixed_reading_conflicts),
        ]
