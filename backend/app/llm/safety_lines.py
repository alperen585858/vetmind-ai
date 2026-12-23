"""Safety alerts the writer model made up are taken out of its draft (#484).

Code raises safety alerts from the DICOM header (``app/imaging/header_checks.py``) and knows when it
raised none. A "Güvenlik uyarısı: …" line in such a draft is therefore the model's own and is removed.
What was removed is kept word for word in ``GenerationMetadata.removed_safety_lines``, and grounding
tells the radiologist. Only fresh AI text goes through here, never a radiologist's edit.
"""

from __future__ import annotations

import re

from app.llm.grounding import SAFETY_LABEL_RE, SECTIONS, needs_no_citation
from app.llm.interfaces import LLMGenerationInput
from app.llm.prompts import build_aliases
from app.llm.structured_output import (
    HAS_FINDINGS_EMPTY_SECTION,
    MARKER_GROUP_RE,
    NO_FINDINGS_TEXT,
    auto_findings_text,
    is_placeholder_text,
)
from app.schemas.report import DraftReport, RemovedSafetyLine

_SENTENCE_RE = re.compile(r"(?<=[.!?])\s+(?![a-zçğıöşü])")
_HEADING_RE = re.compile(r"^[^:]{2,60}:\s*$|^[^a-zçğıöşü:]{2,60}:")
_RECORD_CHECK_RE = re.compile(r"\bDICOM\b", re.I)
_ASKED_FOR_RE = re.compile(r"güvenlik|safety", re.I)
# Only a plain request right next to the words ("Güvenlik uyarısını kaldır."), never "kaldırma" or a verb of
# another clause: in doubt the alert stays, and it is still flagged.
_ASKED_AWAY_RE = re.compile(
    r"güvenlik uyarı(?:sını|larını|sı satırını)\s+(?:taslaktan\s+|rapordan\s+)?"
    r"(?:(?:kaldır|çıkart)(?:ın|ınız|ır mısın(?:ız)?)?|çıkar(?:ın|ınız|ır mısın(?:ız)?)?|sil(?:in|iniz|er misin(?:iz)?)?)\s*(?:[.,;!?\n]|$)"
    r"|(?:^|[.;!?\n]\s*)(?:please\s+)?(?:remove|delete|drop)\s+(?:the\s+)?safety (?:alert|line|warning)s?\b",
    re.I,
)


def _is_reading(sentence: str) -> bool:
    """Cited, or a pertinent negative: about the images, so it stays whatever label it stands behind."""
    if MARKER_GROUP_RE.search(sentence):
        return True
    return needs_no_citation(sentence) and not _RECORD_CHECK_RE.search(sentence)


def split_sentences(body: str) -> list[str]:
    """Sentences, each with the citation the model put after its full stop ("… geniştir. [F1]")."""
    out: list[str] = []
    for s in _SENTENCE_RE.split(body) if body else []:
        if out and not MARKER_GROUP_RE.sub("", s).strip(" .;,"):
            out[-1] = f"{out[-1]} {s}"
        else:
            out.append(s)
    return out


def strip_safety_lines(text: str) -> tuple[str, list[str]]:
    """``text`` without its safety-alert lines, and the removed wording."""
    if not SAFETY_LABEL_RE.search(text):
        return text, []
    kept: list[str] = []
    removed: list[str] = []
    under_heading = False
    for line in text.split("\n"):
        label = SAFETY_LABEL_RE.match(line)
        if label is None:
            bare = line.strip()
            if under_heading and bare and not _is_reading(bare) and not _HEADING_RE.match(bare):
                removed.append(bare.lstrip("-•* "))
                continue
            if under_heading and not bare and not any(k.strip() for k in kept):
                under_heading = False
                continue  # no blank first line where the alert stood
            under_heading = False
            kept.append(line)
            continue
        body = line[label.end():].strip(" *")
        under_heading = not body
        sentences = split_sentences(body)
        stays = [s for s in sentences if _is_reading(s)]
        gone = " ".join(s for s in sentences if s not in stays)
        if gone:
            removed.append(gone)
        if stays:
            kept.append(" ".join(stays))
    return "\n".join(kept).strip("\n"), removed or [text[m.start():m.end()].strip() for m in SAFETY_LABEL_RE.finditer(text)]


def remove_invented_safety(report: DraftReport, generation: LLMGenerationInput) -> None:
    """Take made-up alerts out of ``report``. Does nothing when a check raised one, or when it is unknown."""
    if report.generation.safety_alerts != []:
        return
    lang = generation.language
    for name in SECTIONS:
        section = getattr(report, name)
        if is_placeholder_text(section.text):
            continue
        text, removed = strip_safety_lines(section.text)
        if not removed:
            continue
        if not text.strip():
            if name != "findings":
                text = HAS_FINDINGS_EMPTY_SECTION[lang][name]
            elif generation.findings:
                text = auto_findings_text(generation, build_aliases(generation), lang)
            else:
                text = NO_FINDINGS_TEXT[lang].format(status=generation.execution_status.value)
        section.text = text
        report.generation.removed_safety_lines += [RemovedSafetyLine(section=name, text=r) for r in removed]


def has_alert(report: DraftReport) -> bool:
    return any(SAFETY_LABEL_RE.search(getattr(report, name).text) for name in SECTIONS)


def radiologist_wants_alert(previous: DraftReport, expert_note: str) -> bool:
    """In a revision the radiologist asks for: their note names an alert, or their edit added one, or an
    earlier revision kept theirs. Not when the note asks to take the alert out."""
    if _ASKED_AWAY_RE.search(expert_note):
        return False
    if _ASKED_FOR_RE.search(expert_note):
        return True
    if previous.generation.radiologist_alert and has_alert(previous):
        return True
    return any(
        SAFETY_LABEL_RE.search(getattr(previous, name).text)
        and not SAFETY_LABEL_RE.search(previous.ai_sections.get(name, ""))
        for name in SECTIONS
    )
