"""A rewrite reads the previous draft with today's [F#]/[S#] numbers (app/llm/previous_citations.py)."""

from __future__ import annotations

import pytest

from app.llm.gateway import LLMGateway
from app.llm.interfaces import RevisionContext
from app.llm.previous_citations import renumber_citations
from app.models.mock_vision import MockBrainMriModel
from app.schemas.rag import RagPassage
from app.schemas.report import DraftReport
from tests.test_llm_grounding import _report
from tests.test_llm_self_check import ALIASES, CASE, CONTRADICTING, FINDINGS, FIXED, ScriptedProvider

BASE = MockBrainMriModel().analyze(CASE).findings[0]
FOUR = FINDINGS.model_copy(
    update={"findings": [BASE.model_copy(update={"finding_id": f"find-{n}"}) for n in "abcd"], "potential_conflicts": []}
)
# The radiologist ruled out the second finding: "find-c" was F3 and is F2 now, "find-d" F4 and F3.
DECIDED = FOUR.model_copy(update={"findings": [f for f in FOUR.findings if f.finding_id != "find-b"]})
OLD_MAP = {"F1": "find-a", "F2": "find-b", "F3": "find-c", "F4": "find-d", "S1": "kb-old", "S2": "kb-both"}


class Passages:
    """Fresh retrieval: "kb-both" was S2 and is S1 now, "kb-old" is not found again."""

    def retrieve(self, query: str, *, top_k: int = 4, filters: object = None) -> list[RagPassage]:
        return [
            RagPassage(source_id=i, title="t", section="s", passage="metin", score=0.5) for i in ("kb-both", "kb-new")
        ]


def _sent(previous: DraftReport, note: str = "Değerlendirmeyi kısalt.", *, rag: Passages | None = None) -> RevisionContext:
    provider = ScriptedProvider(FIXED)
    LLMGateway(provider, rag=rag, auto_revise=False).revise_draft(CASE, DECIDED, previous, note)
    revision = provider.requests[0].revision
    assert revision is not None
    return revision


def test_markers_follow_their_finding_when_a_decision_removes_one() -> None:
    previous = _report(
        "- A izlendi [F1].\n- B izlendi [F2].\n- C izlendi [F3].\n- D izlendi [F4].",
        "C ve D birlikte [F3, F4]. A ve B birlikte [F1, F2].",
        citation_map=OLD_MAP,
    )
    sections = _sent(previous).previous_sections
    assert sections["findings"] == "- A izlendi [F1].\n- B izlendi.\n- C izlendi [F2].\n- D izlendi [F3]."
    assert sections["impression"] == "C ve D birlikte [F2, F3]. A ve B birlikte [F1]."


def test_passage_markers_follow_the_fresh_retrieval() -> None:
    previous = _report("- C izlendi [F3, S1].", "C olası [F3, S2]. Literatür [S1].", citation_map=OLD_MAP)
    sections = _sent(previous, rag=Passages()).previous_sections
    assert sections["findings"] == "- C izlendi [F2]."
    assert sections["impression"] == "C olası [F2, S1]. Literatür."


def test_the_radiologists_note_uses_the_same_numbers_as_the_draft_it_comes_with() -> None:
    previous = _report("- C izlendi [F3].", "C olası [F3].", citation_map=OLD_MAP)
    note = _sent(previous, "F3'ü kısalt, [F2] cümlesini çıkar. L7-S1 ve S1 aynı kalsın.").expert_note
    assert note == "F2'ü kısalt, [artık listede yok] cümlesini çıkar. L7-S1 ve S1 aynı kalsın."


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Kitle (F3).", "Kitle (F2)."),
        ("Kitle (F2).", "Kitle."),
        ("Kitle [F1 ve F3].", "Kitle [F1 ve F2]."),
        ("Kitle [ F3 ; F4 ].", "Kitle [F2, F3]."),
        ("Kitle [F9].", "Kitle."),  # never had a meaning: must not get one now
        ("L7-S1 düzeyi (S1), T2A FLAIR.", "L7-S1 düzeyi (S1), T2A FLAIR."),
    ],
)
def test_other_ways_of_writing_a_marker(text: str, expected: str) -> None:
    today = {"F1": "find-a", "F2": "find-c", "F3": "find-d"}
    assert renumber_citations(text, OLD_MAP, today) == expected


def test_unchanged_findings_leave_the_text_alone() -> None:
    text = CONTRADICTING.findings.text + "\n\n  [F1]  "
    assert renumber_citations(text, ALIASES, ALIASES) == text


def test_the_automatic_round_gets_the_first_drafts_own_numbers() -> None:
    provider = ScriptedProvider(CONTRADICTING, FIXED)
    report = LLMGateway(provider).revise_draft(CASE, FINDINGS, FIXED, "Değerlendirmeyi kısalt.")
    assert provider.requests[1].revision.source == "automatic"
    assert provider.requests[1].revision.previous_sections["findings"] == CONTRADICTING.findings.text
    assert report.generation.auto_revision.kept == "revised"
