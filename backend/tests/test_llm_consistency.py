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
            SimpleNamespace(
                finding_id=f"find-{i}", description=d, anatomical_location="torakolumbal omurga", uncertainty_note=None
            )
            for i, d in enumerate(descriptions, 1)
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


# --- side (sağ / sol) and vertebral level ---------------------------------------------------

from app.llm.consistency import level_mismatches, side_mismatches  # noqa: E402


def _located(*items: tuple[str, str]) -> SimpleNamespace:
    """Findings find-1, find-2 … with (location, description); the report cites them as F1, F2 …"""
    return SimpleNamespace(
        findings=[
            SimpleNamespace(finding_id=f"find-{i}", anatomical_location=loc, description=desc, uncertainty_note=None)
            for i, (loc, desc) in enumerate(items, 1)
        ]
    )


LEFT_MASS = _located(("left frontal lobe", "Extra-axial mass with contrast enhancement."))
DISC_T13 = _located(("T13-L1, left", "Ventral extradural disc material compressing the spinal cord."))


@pytest.mark.parametrize(
    "sentence",
    [
        "Sağ frontal lobda kontrast tutan kitle izlenmektedir [F1].",
        "Sağda ekstra-aksiyel kitle ile uyumlu olabilir [F1].",
        "Extra-axial mass in the right frontal lobe [F1].",
    ],
)
def test_wrong_side_is_flagged(sentence: str) -> None:
    r = _report("- Sol frontal lobda kitle izlenmektedir [F1].", sentence)
    assert side_mismatches(r, LEFT_MASS) == [("impression", sentence, "right", "left")]
    assert any("says right" in w and "on the left side" in w for w in check_consistency(r, LEFT_MASS))


@pytest.mark.parametrize(
    "sentence",
    [
        "Sol frontal lobda kitle izlenmektedir [F1].",
        "Sağ hemisferde lezyon izlenmemiştir [F1].",  # pertinent negative
        "Kitle sola doğru ve sağa doğru yayılım gösterebilir [F1].",  # both sides: not judged
        "Frontal lobda kitle izlenmektedir, sağlam beyin dokusu çevrede [F1].",  # "sağlam" is not a side
        "Solunum artefaktı mevcuttur [F1].",  # "solunum" is not a side
        "Sağ frontal lobda kitle izlenmektedir.",  # cites nothing
    ],
)
def test_matching_or_unjudgeable_sides_pass(sentence: str) -> None:
    r = _report("- Sol frontal lobda kitle izlenmektedir [F1].", sentence)
    assert side_mismatches(r, LEFT_MASS) == []


def test_a_finding_without_side_is_not_judged() -> None:
    r = _report("- Kitle [F1].", "Sağ frontal lobda kitle [F1].")
    assert side_mismatches(r, _located(("frontal lobe", "Mass."))) == []


@pytest.mark.parametrize(
    ("sentence", "level"),
    [
        ("L4–L5 düzeyinde disk ekstrüzyonu izlenmektedir [F1].", "L4–L5"),
        ("Disk materyali L2 vertebra seviyesinde [F1].", "L2"),
        ("T11-12 arasında omurilik basısı [F1].", "T11-12"),
    ],
)
def test_level_no_finding_reports_is_flagged(sentence: str, level: str) -> None:
    r = _report("- T13–L1 seviyesinde disk materyali [F1].", sentence)
    assert level_mismatches(r, DISC_T13) == [("impression", sentence, level, "T13-L1")]
    assert any(f"names level {level}" in w for w in check_consistency(r, DISC_T13))


@pytest.mark.parametrize(
    "sentence",
    [
        "T13–L1 seviyesinde sol taraflı disk ekstrüzyonu ile uyumlu olabilir [F1].",
        "L1 vertebra düzeyine uzanan bası [F1].",  # inside / touching the finding's span
        "T2/STIR görüntülerde hiperintensite [F1].",  # T2 is a sequence, not a level
        "T1 ağırlıklı görüntülerde izointens [F1].",
        "L4–L5 düzeyinde bası izlenmemiştir.",  # pertinent negative
        "Diğer seviyeler (L2–L7) olağan.",
    ],
)
def test_matching_levels_sequences_and_negatives_pass(sentence: str) -> None:
    r = _report("- T13–L1 seviyesinde disk materyali [F1].", sentence)
    assert level_mismatches(r, DISC_T13) == []


def test_uncited_sentence_is_checked_against_all_findings() -> None:
    two = _located(("T13-L1", "Disc extrusion."), ("L4-L5", "Disc protrusion."))
    ok = _report("- Bulgular [F1, F2].", "L4–L5 düzeyinde protrüzyon olası.")
    bad = _report("- Bulgular [F1, F2].", "C2–C3 düzeyinde protrüzyon olası.")
    assert level_mismatches(ok, two) == []
    assert [m[2] for m in level_mismatches(bad, two)] == ["C2–C3"]


def test_findings_without_levels_skip_the_level_check() -> None:
    r = _report("- Kitle [F1].", "L4–L5 düzeyinde kitle [F1].")
    assert level_mismatches(r, LEFT_MASS) == []


# --- sizes, species, sex -------------------------------------------------------------------

from app.llm.consistency import patient_mismatches, size_mismatches  # noqa: E402

MASS_12MM = _located(("left frontal lobe", "Extra-axial mass, 12 x 8 mm, with contrast enhancement."))


@pytest.mark.parametrize(
    ("sentence", "size"),
    [
        ("Sol frontal lobda 2 cm çaplı kitle izlenmektedir [F1].", "2 cm"),
        ("Yaklaşık 25 mm boyutunda kitle [F1].", "25 mm"),
    ],
)
def test_size_no_finding_measures_is_flagged(sentence: str, size: str) -> None:
    r = _report("- Kitle [F1].", sentence)
    assert size_mismatches(r, MASS_12MM) == [("impression", sentence, size, "12 x 8 mm")]
    assert any(f"gives a size of {size}" in w for w in check_consistency(r, MASS_12MM))


@pytest.mark.parametrize(
    "sentence",
    [
        "Sol frontal lobda 1,2 cm çaplı kitle izlenmektedir [F1].",  # same size in cm
        "12 x 8 mm boyutunda kitle [F1].",
        "Yaklaşık 8 mm kalınlığında perilezyonel ödem [F1].",  # the second dimension
        "3 mm kesit kalınlığında T2 görüntüler [F1].",  # a technique number
        "5 mm'den büyük başka lezyon izlenmemiştir [F1].",  # pertinent negative
    ],
)
def test_matching_sizes_and_technique_numbers_pass(sentence: str) -> None:
    r = _report("- Kitle [F1].", sentence)
    assert size_mismatches(r, MASS_12MM) == []


def test_findings_without_sizes_skip_the_size_check() -> None:
    r = _report("- Kitle [F1].", "2 cm kitle [F1].")
    assert size_mismatches(r, LEFT_MASS) == []


def _case(species: str, sex: str | None = None) -> SimpleNamespace:
    return SimpleNamespace(species=SimpleNamespace(value=species), clinical_history_structured=SimpleNamespace(sex=sex))


@pytest.mark.parametrize(
    "sentence",
    [
        "Kedi, beyin MR incelemesi.",
        "Feline hipertrofik kardiyomiyopati ile uyumlu olabilir [F1].",
    ],
)
def test_other_species_is_flagged(sentence: str) -> None:
    r = _report("- Kitle [F1].", sentence)
    assert patient_mismatches(r, _case("canine")) == [("impression", sentence, "species", "dog")]
    assert any("but the patient is a dog" in w for w in check_consistency(r, LEFT_MASS, _case("canine")))


@pytest.mark.parametrize(
    "sentence",
    [
        "Köpek, beyin MR incelemesi.",
        "Köpek ve kedilerde sık görülen bir lezyondur [F1].",  # both named
        "Kedilerde nadir görülür [F1].",  # a comparison
        "Kitle izlenmektedir [F1].",
    ],
)
def test_right_or_comparative_species_passes(sentence: str) -> None:
    r = _report("- Kitle [F1].", sentence)
    assert patient_mismatches(r, _case("canine")) == []


def test_other_sex_is_flagged_but_a_tooth_is_not_a_female() -> None:
    wrong = _report("- Kitle [F1].", "8 yaşında erkek köpekte kitle [F1].")
    tooth = _report("- Kitle [F1].", "Üst çenede dişi kırık izlenmektedir [F1].")
    right = _report("- Kitle [F1].", "Kısırlaştırılmış dişi köpekte kitle [F1].")
    case = _case("canine", "Dişi (kısır)")
    assert [m[2:] for m in patient_mismatches(wrong, case)] == [("sex", "female")]
    assert patient_mismatches(tooth, case) == [] and patient_mismatches(right, case) == []
    assert patient_mismatches(wrong, _case("canine", None)) == []  # no sex on record: not judged


def test_without_a_case_the_patient_checks_are_skipped() -> None:
    r = _report("- Kitle [F1].", "Kedi, beyin MR.")
    assert not any("species" in w for w in check_consistency(r, LEFT_MASS))


# --- English sentences in a Turkish draft ------------------------------------------------

from app.llm.consistency import english_sentences  # noqa: E402


def test_an_english_sentence_in_a_turkish_draft_is_flagged() -> None:
    r = _report(
        "- Sol frontal lobda kitle izlenmektedir [F1].\n- There is mild perilesional edema in the white matter [F1].",
        "Meningiom ile uyumlu olabilir [F1].",
    )
    (hit,) = english_sentences(r)
    assert hit[0] == "findings" and hit[1].startswith("There is mild perilesional edema")
    assert any("has an English sentence" in w for w in check_consistency(r, LEFT_MASS))


def test_latin_terms_short_phrases_and_english_reports_pass() -> None:
    turkish = _report("- Sol frontal lobda kitle izlenmektedir [F1].", "Meningioma ile uyumlu olabilir (T2 FLAIR) [F1].")
    english = _report(
        "- There is an extra-axial mass in the left frontal lobe [F1].",
        "Findings are consistent with a meningioma [F1].",
    )
    assert english_sentences(turkish) == []
    assert english_sentences(english) == []  # the whole report is English: a language setting, not a slip
