"""Report text follows the TRD guide (Geleneksel Radyoloji Raporu Yazım Rehberi, Belge No 001).

Short findings without a diagnosis or viewer coordinates, a short technique, and the meaning in
"Sonuç / Yorum". What limits the reading (partial study, safety alerts) is never dropped.
"""

from __future__ import annotations

import pytest

from app.llm.chat_providers import _ChatProviderBase
from app.llm.interfaces import LLMFindingRef, LLMGenerationInput
from app.llm.prompts import build_aliases, build_system_prompt, build_user_prompt
from app.llm.structured_output import ReportWire, auto_findings_text, viewer_details
from app.schemas.enums import AnatomicalRegion, FindingStatus, Modality, ModelExecutionStatus, Species


def _gen() -> LLMGenerationInput:
    return LLMGenerationInput(
        case_id="c1",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
        execution_status=ModelExecutionStatus.SUCCESS,
        findings=[
            LLMFindingRef(
                finding_id="f1",
                finding_code="BRAIN-VENTRICLE",
                description="Sol lateral ventrikülde genişleme",
                anatomical_location="brain",
                finding_status=FindingStatus.SUSPECTED,
                source_model="m",
                evidence_locus="series 3, instance 14, bbox 0.1,0.2",
            )
        ],
    )


def test_prompt_keeps_viewer_and_software_detail_out_of_the_report() -> None:
    system = build_system_prompt("tr")
    assert "mention it briefly in findings" not in system
    assert "state that N frames" not in system
    assert "field strength if given" not in system
    assert "otomatik analiz tamamlandı" not in system
    assert "never write it in the report" in build_user_prompt(_gen(), build_aliases(_gen()))


def test_prompt_separates_findings_from_their_meaning() -> None:
    system = build_system_prompt("tr")
    assert "never name a diagnosis in findings" in system
    assert "descending order of importance" in system
    assert "Never repeat" in system


def test_limits_of_the_reading_stay_in_the_report() -> None:
    system = build_system_prompt("tr")
    assert "only part of the study was evaluated" in system
    assert "Never drop or soften them" in system
    assert "never call the study normal" in system


@pytest.mark.parametrize(
    "text",
    [
        "Sol ventrikülde genişleme şüphesi (seri 3, kesit 14) [F1].",
        "Hyperintensity on series 3, instance 14 [F1].",
        "Lezyon şüphesi, bbox 0.1,0.2 [F1].",
        "Seri no: 4'te sinyal artışı [F1].",
        "3. seride 14. kesitte sinyal artışı [F1].",
        "Güvenlik uyarısı: kilo uyuşmuyor.\n- Genişleme şüphesi (seri 3, kesit 14) [F1].",
        "- Güvenlik uyarısı: kilo uyuşmuyor.\n- Genişleme şüphesi (seri 3, kesit 14) [F1].",
    ],
)
def test_viewer_details_are_found(text: str) -> None:
    assert viewer_details(text)


@pytest.mark.parametrize(
    "text",
    [
        "T10-T11 düzeyinde 4 mm kalınlıkta disk materyali şüphesi [F1].",
        "Güvenlik uyarısı: Görüntü analizi eksik: 6 serinin 4'i, 120 kesitin 80'i incelendi.",
        "Güvenlik uyarısı: İncelenmeyen seriler: Seri 4, Seri 5.",
        "Güvenlik uyarısı:\n- İncelenmeyen seriler: Seri 4, Seri 5.",
        "Güvenlik uyarısı: İncelenmeyen seriler:\nSeri 4, Seri 5.",
        "Kesit 2,5 mm.",
        "kesit 4-5 mm",
        "Transvers T2A ve kontrast sonrası T1A seriler incelendi.",
        "Yalnızca incelenen Torakal STIR sagittal kesitlerde bası izlenmedi.",
    ],
)
def test_clinical_text_and_safety_alerts_are_not_viewer_details(text: str) -> None:
    assert viewer_details(text) == []


def test_draft_with_viewer_details_is_sent_back_once_for_repair() -> None:
    wire = ReportWire(
        technique="Köpek, beyin MR.",
        findings="- Genişleme şüphesi (seri 3, kesit 14) [F1].",
        impression="Ventrikülomegali ile uyumlu olabilir [F1].",
        recommendations="Klinik korelasyon.",
    )
    problems = _ChatProviderBase._draft_problems(wire, build_aliases(_gen()))
    assert len(problems) == 1 and "seri 3" in problems[0]


def test_demo_draft_has_no_codes_scores_or_passages_in_the_text() -> None:
    from app.llm.interfaces import LLMRequest
    from app.llm.mock_provider import MockLLMProvider
    from app.schemas.rag import RagPassage

    passage = RagPassage(source_id="src-1", title="Hydrocephalus", section="Imaging", passage="Background.", score=0.43)
    for language in ("tr", "en"):
        gen = _gen().model_copy(update={"rag_passages": [passage], "language": language})
        report = MockLLMProvider().generate(LLMRequest(generation=gen)).report
        text = report.findings.text
        assert "Sol lateral ventrikülde genişleme" in text
        assert not any(bit in text for bit in ("BRAIN-VENTRICLE", "src-1", "0.43", "RAG", "instance"))
        assert report.used_passage_ids == ["src-1"]  # still listed next to the draft


def test_automatic_finding_list_has_no_viewer_coordinates() -> None:
    text = auto_findings_text(_gen(), build_aliases(_gen()), "tr")
    assert "instance" not in text and "bbox" not in text
    assert "[F1]" in text and "şüpheli" in text


@pytest.mark.parametrize("line", [
    "Ax T2: T2 ağırlıklı (kaynak=protocol_name, güven=medium); TR 4200, TE 98, 1.5T, aralık 3.3 mm",
    "Ax T2: T2 ağırlıklı (kaynak=protocol_name, güven=medium); TR=4200 ms, TE=98 ms, B0=1.5 T, kesit=3 mm, matris=256x256, Siemens — not",
    "Ax T2: T2 ağırlıklı (kaynak=name, güven=low); TR=4200 ms — TR/TE (4200/98 ms) daha yakın. Yüksek alanlı (7 T) tarayıcı; klinik 1.5–3 T görüntüler.",
    "Ax T2: T2 ağırlıklı, TR 4200, TE 98, 3 Tesla",
])
def test_field_strength_and_timing_never_reach_the_writer(line: str) -> None:
    gen = _gen().model_copy(update={"acquisition_notes": [line]})
    prompt = build_user_prompt(gen, build_aliases(gen))
    assert "Ax T2: T2 ağırlıklı" in prompt
    assert not any(bit in prompt for bit in ("4200", "TE 98", "TE=98", "1.5T", "1.5 T", "7 T", "1.5–", "3 Tesla", "matris", "Siemens"))


def test_a_high_field_limitation_keeps_its_meaning_without_the_number() -> None:
    note = "Yüksek alanlı (7 T) preklinik tarayıcı; kontrast klinik 1.5–3 T görüntülerden farklıdır."
    gen = _gen().model_copy(update={"limitations": [note]})
    prompt = build_user_prompt(gen, build_aliases(gen))
    assert "Yüksek alanlı preklinik tarayıcı" in prompt and "farklıdır" in prompt
    assert "7 T" not in prompt and "3 T " not in prompt


def test_t_weighting_is_not_a_field_strength() -> None:
    assert viewer_details("Bulgu 2 T ağırlıklı sekansta izlenir [F1].") == []
