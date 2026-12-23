"""Radiologist-grade spine reports: DICOM header safety checks, spine layout, uncited negatives."""

from __future__ import annotations

import pytest

from app.imaging.analysis_limitations import SAFETY_PREFIX
from app.imaging.header_checks import header_safety_notes, parse_weight_kg, weight_mismatch
from app.llm.grounding import uncited_claims
from app.llm.interfaces import LLMGenerationInput
from app.llm.prompts import build_aliases, build_system_prompt, build_user_prompt
from app.schemas.enums import AnatomicalRegion, Modality, ModelExecutionStatus, Species

# --- header checks -------------------------------------------------------------------------


@pytest.mark.parametrize("raw,expected", [("60", 60.0), ("2,5", 2.5), (0, None), ("", None), (None, None), ("x", None)])
def test_parse_weight(raw, expected) -> None:
    assert parse_weight_kg(raw) == expected


def test_weight_mismatch_needs_relative_and_absolute_gap() -> None:
    assert weight_mismatch(60, 2.5)
    assert not weight_mismatch(3.4, 2.5)  # 1.36× — scale rounding
    assert not weight_mismatch(4.0, 2.5)  # 1.6× but only 1.5 kg apart
    assert weight_mismatch(30, 15)


def test_mia_weight_mismatch_becomes_safety_note() -> None:
    notes = header_safety_notes(header_weights_kg=[60.0], reported_weight_kg=2.5, contrast_agents=["Gadovist"])
    assert len(notes) == 1
    assert notes[0].startswith(SAFETY_PREFIX)
    assert "60 kg" in notes[0] and "2.5 kg" in notes[0] and "Gadovist" in notes[0]


def test_no_note_when_weights_agree_or_unknown() -> None:
    assert header_safety_notes(header_weights_kg=[2.6], reported_weight_kg=2.5) == []
    assert header_safety_notes(header_weights_kg=[], reported_weight_kg=2.5) == []
    assert header_safety_notes(header_weights_kg=[60.0], reported_weight_kg=None) == []


def test_conflicting_series_weights_and_species() -> None:
    notes = header_safety_notes(
        header_weights_kg=[4.0, 12.0],
        reported_weight_kg=None,
        header_species=["Feline"],
        case_species="CANINE",
    )
    assert any("farklı hasta kiloları" in n for n in notes)
    assert any("tür bilgisi" in n for n in notes)
    assert header_safety_notes(header_weights_kg=[], reported_weight_kg=None, header_species=["Canine"], case_species="CANINE") == []


# --- prompt --------------------------------------------------------------------------------


def _gen(region: AnatomicalRegion, **kw) -> LLMGenerationInput:
    return LLMGenerationInput(
        case_id="c1",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=region,
        execution_status=ModelExecutionStatus.SUCCESS,
        **kw,
    )


def test_spine_layout_and_safety_block_in_user_prompt() -> None:
    gen = _gen(AnatomicalRegion.THORACOLUMBAR, safety_notes=["DICOM kilo 60 kg, bildirilen 2.5 kg."])
    text = build_user_prompt(gen, build_aliases(gen))
    assert "REPORT LAYOUT (spinal MR" in text
    assert "Omurilik:" in text and "OMURGA VE DİSKLER:" in text
    assert "IRKA ÖZGÜ TARAMA:" not in text and "described ONCE" in text
    assert "daha az olasıdır" in text  # ranking reasoning example
    assert "SAFETY ALERTS" in text and "60 kg" in text
    # safety comes before the history so the model reads it first
    assert text.index("SAFETY ALERTS") < text.index("Clinical history")


def test_brain_has_no_spine_layout_and_no_empty_safety_block() -> None:
    gen = _gen(AnatomicalRegion.BRAIN)
    text = build_user_prompt(gen, build_aliases(gen))
    assert "REPORT LAYOUT" not in text
    assert "SAFETY ALERTS" not in text


def test_english_layout() -> None:
    gen = _gen(AnatomicalRegion.CERVICAL, language="en")
    text = build_user_prompt(gen, build_aliases(gen))
    assert "Spinal cord:" in text and "Omurilik:" not in text


def test_system_prompt_rules_for_safety_and_negatives() -> None:
    system = build_system_prompt("tr")
    assert "SAFETY ALERTS" in system
    assert "Pertinent negatives" in system
    assert "REPORT LAYOUT" in system


# --- citation checker ----------------------------------------------------------------------


def test_negatives_and_safety_lines_need_no_citation() -> None:
    text = (
        "Güvenlik uyarısı:\n"
        "- DICOM kaydındaki hasta kilosu (60 kg) bildirilen kiloyla (2.5 kg) uyuşmuyor.\n"
        "- İncelenen kesitlerde vertebral kanalda daralma izlenmedi.\n"
        "- T13-L2 düzeyinde intramedüller T2 hiperintensite şüphesi izlenmektedir."
    )
    assert uncited_claims(text) == ["T13-L2 düzeyinde intramedüller T2 hiperintensite şüphesi izlenmektedir."]
