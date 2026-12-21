"""A last look at the text a specialist is about to approve.

``app.llm.consistency`` compares an AI draft with the AI's findings. Once a person has rewritten the
report, the classic slips are between the report's own parts and the patient record: the conclusion
puts the lesion on the other side, names a level or a size the findings do not have, or calls the
cat a dog. Only wording is compared; nothing here reads images or calls a model. Notes, never
errors: the specialist decides, but approval needs each note on the approved text acknowledged
(``unacknowledged``).
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Iterable, Literal

from pydantic import BaseModel

from app.llm.consistency import (
    _NOT_A_SIZE_RE,
    _levels,
    _positive_clauses,
    _sides,
    _size_known,
    _sizes_mm,
    patient_mismatches,
)
from app.llm.grounding import _sentences
from app.llm.structured_output import MARKER_GROUP_RE
from app.rag.negation import drop_negated

FinalLookKind = Literal["species", "sex", "side", "level", "size"]
MAX_NOTES = 6


class FinalLookNote(BaseModel):
    kind: FinalLookKind
    section: Literal["technique", "findings", "impression"]
    sentence: str
    # What the sentence says, and what the findings or the patient record say. Sides, species and
    # sexes are codes ("left", "dog", "female"); levels and sizes are as written.
    said: str | None = None
    expected: str


def _clean(sentence: str) -> str:
    return " ".join(MARKER_GROUP_RE.sub("", sentence).split())


def _conclusion_notes(findings: str, impression: str) -> list[FinalLookNote]:
    """What the conclusion states that the findings contradict or never mention.

    Each comparison needs something to compare with: findings without a side, level or size
    say nothing about the conclusion's."""
    stated = drop_negated(findings)
    sides, levels = _sides(stated), _levels(stated)
    sizes = [size for s in _sentences(findings) if not _NOT_A_SIZE_RE.search(s) for size in _sizes_mm(s)]
    notes: list[FinalLookNote] = []

    def note(kind: FinalLookKind, sentence: str, said: str, expected: str) -> None:
        notes.append(
            FinalLookNote(kind=kind, section="impression", sentence=_clean(sentence), said=said, expected=expected)
        )

    for sentence in _sentences(impression):
        clauses = _positive_clauses(sentence)
        said = set().union(*(_sides(c) for c in clauses)) if clauses else set()
        if len(said) == 1 and len(sides) == 1 and said != sides:
            note("side", sentence, next(iter(said)), next(iter(sides)))
        if levels:
            bad = next(
                (w for c in clauses for w, a, b in _levels(c) if not any(a <= hi and lo <= b for _, lo, hi in levels)),
                None,
            )
            if bad:
                note("level", sentence, bad, ", ".join(dict.fromkeys(w for w, _, _ in levels)))
        if sizes:
            unknown = next(
                (
                    w
                    for c in clauses
                    if not _NOT_A_SIZE_RE.search(c)
                    for w, mm in _sizes_mm(c)
                    if not _size_known(mm, [k for _, k in sizes])
                ),
                None,
            )
            if unknown:
                note("size", sentence, unknown, ", ".join(dict.fromkeys(w for w, _ in sizes)))
    return notes


def final_look(*, technique: str, findings: str, impression: str, case: object) -> list[FinalLookNote]:
    """Points worth a second look, the patient's identity first."""
    report = SimpleNamespace(
        technique=SimpleNamespace(text=technique),
        findings=SimpleNamespace(text=findings),
        impression=SimpleNamespace(text=impression),
    )
    notes = [
        FinalLookNote(kind="species" if kind == "species" else "sex", section=section, sentence=_clean(s), expected=record)  # type: ignore[arg-type]
        for section, s, kind, record in patient_mismatches(report, case)  # type: ignore[arg-type]
    ]
    return [*notes, *_conclusion_notes(findings, impression)][:MAX_NOTES]


def _key(kind: str, section: str, sentence: str) -> tuple[str, str, str]:
    return kind, section, " ".join(sentence.split())


def unacknowledged(notes: list[FinalLookNote], acknowledged: Iterable[object]) -> list[FinalLookNote]:
    """Notes on the text being approved that the specialist has not acknowledged.

    A note is the same note when kind, section and sentence match (whitespace aside), so an
    acknowledgement made on other text does not carry over."""
    seen = {_key(a.kind, a.section, a.sentence) for a in acknowledged}  # type: ignore[attr-defined]
    return [n for n in notes if _key(n.kind, n.section, n.sentence) not in seen]
