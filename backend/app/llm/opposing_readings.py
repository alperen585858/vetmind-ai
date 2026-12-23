"""Opposite readings across slices (#485): the code, not the writer model, words them.

The image-reading model reads slices in groups; one group may call a structure symmetric and
another asymmetric (``app/models/reading_consistency.py`` finds this). The writer was asked to
give both readings, yet could still state one of them alone. After every draft this module:

- in the findings, replaces the model's sentences that cite nothing but a conflict's findings
  with one fixed, hedged sentence giving both readings and their [F#] markers;
- in the impression, takes out sentences that state one reading alone and adds a fixed hedge.
Sentences that also cite other findings stay (their other content must not be lost); the
grounding check still warns about them.

It never says which reading is right and does not change a draft without such a conflict.
"""

from __future__ import annotations

import re

from app.llm.grounding import cited_claims
from app.llm.interfaces import LLMGenerationInput, ReadingConflictRef
from app.llm.structured_output import is_placeholder_text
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


def _about_conflict(text: str, sides: list[set[str]], *, one_sided_only: bool) -> list[str]:
    """Sentences citing nothing but this conflict's findings (all of them, or one reading only)."""
    members = set().union(*sides)
    out = []
    for sentence, markers in cited_claims(text):
        cited = {m for m in markers if m.startswith("F")}
        if not cited or not cited <= members:
            continue
        if not one_sided_only or sum(bool(cited & side) for side in sides) == 1:
            out.append(sentence)
    return out


def enforce_reading_conflicts(report: DraftReport, generation: LLMGenerationInput) -> None:
    """Word each opposite-reading conflict with the fixed hedged sentence (see module doc)."""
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
        label = _label(conflict, lang)
        sentence = _FINDINGS_TEXT[lang].format(label=label, sides=_sides(conflict, alias_of, lang))
        changed = False
        findings = report.findings
        if not is_placeholder_text(findings.text):
            # The code is the only author on this topic in the findings: the model's own sentences
            # about it (one-sided or not) give way to the fixed one.
            # Its own sentence (from an earlier pass) is not the model's and stays.
            own = [x for x in _about_conflict(findings.text, sides, one_sided_only=False) if x not in sentence]
            text = _drop(findings.text, own)
            if sentence not in text:
                # Same shape as the rest: a list item when the findings are a list.
                bullet = "- " if any(ln.lstrip().startswith(("- ", "• ")) for ln in text.splitlines()) else ""
                text = f"{text}\n{bullet}{sentence}".strip()
            changed = text != findings.text
            findings.text = text
        impression = report.impression
        if not is_placeholder_text(impression.text):
            gone = _about_conflict(impression.text, sides, one_sided_only=True)
            if gone:
                hedge = _IMPRESSION_TEXT[lang].format(label=label, label_lower=label[:1].lower() + label[1:])
                text = _drop(impression.text, gone)
                impression.text = f"{text}\n{hedge}".strip() if hedge not in text else text
                changed = True
        if changed:
            fixed.append(conflict.key)
    if fixed:
        report.generation.fixed_reading_conflicts = [
            *report.generation.fixed_reading_conflicts,
            *(k for k in fixed if k not in report.generation.fixed_reading_conflicts),
        ]
