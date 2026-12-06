"""Reference passages are linked to the findings they are cited next to (ISS-RAG-05),
and review feedback credits only the passages the draft actually cited."""

from __future__ import annotations

from typing import Any

from app.llm.gateway import build_generation_input
from app.llm.interfaces import LLMRequest
from app.llm.prompts import CitationAliases, build_aliases
from app.llm.structured_output import DifferentialWire, ReportWire, build_draft_report, link_sources_to_findings
from app.models.mock_vision import MockBrainMriModel
from app.schemas.case import CaseRecord, ReviewFeedback
from app.schemas.enums import AnatomicalRegion, MockScenario, Modality, ReviewAction, Species
from app.schemas.rag import RagPassage
from app.schemas.report import DraftReport, GenerationMetadata, ReportSection
from app.services.case_service import CaseService

ALIASES = CitationAliases(
    findings={"F1": "find-1", "F2": "find-2"},
    sources={"S1": "kb-1", "S2": "kb-2", "S3": "kb-3"},
)


def test_source_links_to_findings_in_the_same_sentence() -> None:
    links = link_sources_to_findings(
        [
            "Sol hemisferde kitle şüphesi [F1, S1]. Ventrikül asimetrisi olası [F2]. Literatür destekler [S2].",
            "Bulgular meningioma ile uyumlu olabilir. [F1] [S1]",
        ],
        ALIASES,
    )
    assert links == {"kb-1": ["find-1"]}  # S2 stands alone: no guessed link


def test_one_source_can_support_several_findings() -> None:
    links = link_sources_to_findings(["Kitle ve ödem şüphesi [F1, F2, S3].\nKitle [F2; S3]."], ALIASES)
    assert links == {"kb-3": ["find-1", "find-2"]}


def test_lower_case_after_abbreviation_stays_one_sentence() -> None:
    links = link_sources_to_findings(["Kitle şüphesi, örn. meningioma [F1] olası [S1]."], ALIASES)
    assert links == {"kb-1": ["find-1"]}


def _passage(source_id: str) -> RagPassage:
    return RagPassage(source_id=source_id, title=source_id, section="s", passage="p", score=0.8, keywords=[])


def test_real_draft_sets_related_findings_on_cited_passages() -> None:
    case = CaseRecord(
        case_id="c-link",
        patient_name="Pax",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
        scenario=MockScenario.BRAIN_MRI_SUSPECTED,
    )
    findings = MockBrainMriModel().analyze(case)
    gen = build_generation_input(case, findings, rag_passages=[_passage("kb-a"), _passage("kb-b"), _passage("kb-c")])
    aliases = build_aliases(gen)
    f1 = aliases.findings["F1"]
    wire = ReportWire(
        technique="Köpek, beyin MR.",
        findings="Sol hemisferde lezyon şüphesi [F1, S1].",
        impression="Bulgular inflamatuvar süreç ile uyumlu olabilir [F1].",
        recommendations="Kontrastlı inceleme önerilir [S2].",
        differentials=[],
    )
    report = build_draft_report(
        wire,
        LLMRequest(generation=gen),
        aliases,
        provider_id="test",
        model_id="m",
        model_version="0",
        prompt_version="t",
    )
    by_id = {p.source_id: p for p in report.rag_citations}
    assert by_id["kb-a"].related_finding_ids == [f1]
    assert by_id["kb-b"].related_finding_ids == []  # cited, but not next to a finding
    assert by_id["kb-c"].related_finding_ids == []  # retrieved only
    assert report.used_passage_ids == ["kb-a", "kb-b"]
    # S# numbering stays reconstructible: every retrieved passage is kept, in order.
    assert [p.source_id for p in report.rag_citations] == ["kb-a", "kb-b", "kb-c"]


def test_kept_differential_citing_finding_and_source_links_them() -> None:
    case = CaseRecord(
        case_id="c-diff",
        patient_name="Pax",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
        scenario=MockScenario.BRAIN_MRI_SUSPECTED,
    )
    gen = build_generation_input(case, MockBrainMriModel().analyze(case), rag_passages=[_passage("kb-a")])
    aliases = build_aliases(gen)
    wire = ReportWire(
        technique="Köpek, beyin MR.",
        findings="Sol hemisferde lezyon şüphesi [F1].",
        impression="Bulgular neoplazi ile uyumlu olabilir [F1].",
        recommendations="Kontrastlı inceleme önerilir.",
        differentials=[DifferentialWire(name="Meningioma", likelihood="moderate", citations=["F1", "S1"])],
    )
    report = build_draft_report(
        wire, LLMRequest(generation=gen), aliases, provider_id="t", model_id="m", model_version="0", prompt_version="t"
    )
    assert report.differentials, "mock brain finding F1 should be actionable"
    assert report.rag_citations[0].related_finding_ids == [aliases.findings["F1"]]


class _Store:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    def record(self, **kwargs: Any) -> None:
        self.calls.append(kwargs)


def test_feedback_records_only_cited_passages() -> None:
    draft = DraftReport(
        report_id="r1",
        case_id="c1",
        generation=GenerationMetadata(provider_id="openai", model_id="m", model_version="m", prompt_version="v"),
        technique=ReportSection(text="t"),
        findings=ReportSection(text="Lezyon [F1, S1]."),
        impression=ReportSection(text="i"),
        recommendations=ReportSection(text="r"),
        rag_citations=[_passage("kb-1"), _passage("kb-2"), _passage("kb-3")],
        used_passage_ids=["kb-1"],
    )
    case = CaseRecord(
        case_id="c1",
        patient_name="Pax",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
        scenario=MockScenario.BRAIN_MRI_SUSPECTED,
        draft_report=draft,
    )
    service = object.__new__(CaseService)
    store = _Store()
    service._feedback = store  # type: ignore[attr-defined]
    service._emit_feedback(case, ReviewFeedback(reviewer_id="dr", action=ReviewAction.APPROVE))
    assert store.calls[0]["rag_passage_ids"] == ["kb-1"]
