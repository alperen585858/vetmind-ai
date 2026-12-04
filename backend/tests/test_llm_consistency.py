"""Consistency checks: disc compression no finding reports, and a draft contradicting itself.

Sentences follow the errors seen on the first real MR cases (spine vaka_05, brain cases).
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from app.llm.consistency import (
    check_consistency,
    clinical_predictions,
    symmetry_contradictions,
    unsupported_compression,
)
from tests.test_llm_grounding import _report


def _findings(*descriptions: str) -> SimpleNamespace:
    return SimpleNamespace(
        findings=[
            SimpleNamespace(description=d, anatomical_location="torakolumbal omurga", uncertainty_note=None)
            for d in descriptions
        ]
    )


CORD_ONLY = _findings("T12–L3 arası uzun segment intramedüller T2/STIR hiperintensite ve şişme")


@pytest.mark.parametrize(
    "sentence",
    [
        "L4–L5 ve L5–S1 düzeyinde disk herniasyonu ve omurilik basısı izlenmektedir [F1].",
        "L3–L5 arasında disk ekstrüzyonu mevcuttur [F1].",
        "L4–L5 düzeyinde omuriliğe bası izlenmektedir [F1]; diğer seviyeler olağan.",
        "Disc extrusion at L4-L5 compresses the spinal cord [F1].",
    ],
)
def test_invented_disc_compression_is_flagged(sentence: str) -> None:
    r = _report("- Uzun segment intramedüller hiperintensite izlenmektedir [F1].", sentence)
    assert unsupported_compression(r, CORD_ONLY) == [("impression", sentence)]
    assert any("disc herniation or cord compression" in w for w in check_consistency(r, CORD_ONLY))


@pytest.mark.parametrize(
    "sentence",
    [
        "Bası izlenmediğinden disk ekstrüzyonu daha az olasıdır [F1].",
        "T10–T11, T11–T12 ve T12–T13: olağan; vertebral kanala taşma ve omurilik basısı izlenmemiştir.",
        "Disk herniasyonu, bası veya ekstrüzyon saptanmamıştır.",
        "Bası yapan disk hernisi yoktur [F1].",
        "No compressive disc herniation is seen.",
        "Kafa içi basınç artışı bulgusu olası [F1].",
    ],
)
def test_negated_or_unrelated_wording_is_not_flagged(sentence: str) -> None:
    r = _report("- Uzun segment intramedüller hiperintensite izlenmektedir [F1].", sentence)
    assert unsupported_compression(r, CORD_ONLY) == []


def test_compression_backed_by_a_finding_is_not_flagged() -> None:
    r = _report("- L4–L5 disk ekstrüzyonu izlenmektedir [F1].", "L4–L5 düzeyinde omurilik basısı izlenmektedir [F1].")
    assert unsupported_compression(r, _findings("L4–L5 ventral ekstradural disk materyali, omurilik basısı")) == []


def test_no_findings_skips_the_compression_check() -> None:
    r = _report("- Hiperintensite izlenmektedir [F1].", "L4–L5 disk herniasyonu izlenmektedir [F1].")
    assert check_consistency(r, None) == []


def test_asymmetric_and_symmetric_ventricles_is_a_contradiction() -> None:
    r = _report(
        "- Lateral ventriküller asimetriktir, sol taraf daha geniştir [F1].\n- Hafif periventriküler ödem olası [F2].",
        "Lateral ventriküller simetrik görünmektedir [F1].",
    )
    [(structure, asym, sym)] = symmetry_contradictions(r)
    assert structure == "ventricles"
    assert "asimetrik" in asym and "simetrik görünmektedir" in sym
    assert any("both asymmetric" in w for w in check_consistency(r, None))


def test_negated_asymmetry_counts_as_symmetric() -> None:
    r = _report(
        "- Lateral ventriküllerde asimetri izlenmektedir [F1].",
        "Ventriküller arasında belirgin asimetri izlenmemiştir [F1].",
    )
    assert [c[0] for c in symmetry_contradictions(r)] == ["ventricles"]


@pytest.mark.parametrize(
    ("findings", "impression"),
    [
        # consistent: asymmetric everywhere
        ("- Lateral ventriküllerde asimetri izlenmektedir [F1].", "Asimetrik ventrikülomegali olası [F1]."),
        # different structures
        ("- Lateral ventriküller asimetriktir [F1].", "Temporal kaslar simetriktir."),
        # a sentence naming both is ambiguous and skipped
        ("- Hemisferler simetrik, ancak sol frontal lob asimetrik görünüyor [F1].", "Ödem olası [F1]."),
    ],
)
def test_no_contradiction(findings: str, impression: str) -> None:
    assert symmetry_contradictions(_report(findings, impression)) == []


def test_template_drafts_are_not_checked() -> None:
    r = _report("- Ventriküller asimetriktir [F1].", "Ventriküller simetriktir [F1].")
    r.generation.prompt_version = None
    assert check_consistency(r, CORD_ONLY) == []


@pytest.mark.parametrize(
    "sentence",
    [
        "Uzun segment intramedüller lezyon nedeniyle derin ağrı algısı kaybı beklenmektedir [F1].",
        "Bu lezyonla hastanın paraplejik kalacağı muhtemeldir [F1].",
        "Prognoz ihtiyatlı ile kötü arasındadır [F1].",
        "Loss of deep pain perception is expected [F1].",
    ],
)
def test_clinical_prediction_is_flagged(sentence: str) -> None:
    r = _report("- Uzun segment intramedüller hiperintensite izlenmektedir [F1].", sentence)
    assert clinical_predictions(r) == [("impression", sentence)]
    assert any("predicts a clinical exam result" in w for w in check_consistency(r, None))


@pytest.mark.parametrize(
    "sentence",
    [
        "Derin ağrı algısının nörolojik muayene ile değerlendirilmesi önerilir [F1].",
        "Öyküde bildirilen paraparezi ile lezyon yeri uyumludur [F1].",
        "Klinik bulgularla birlikte değerlendirildiğinde miyelit olasıdır [F1, S1].",
        "Uzun intramedüller lezyon ilerleyici miyelomalazi riski taşıyabilir [F1].",
    ],
)
def test_advice_and_reported_signs_are_not_flagged(sentence: str) -> None:
    r = _report("- Uzun segment intramedüller hiperintensite izlenmektedir [F1].", sentence)
    assert clinical_predictions(r) == []
