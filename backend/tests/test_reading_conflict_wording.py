"""#485: an aspect read two opposite ways across slices is worded by the code, not the writer."""

from __future__ import annotations

from app.llm.gateway import LLMGateway, build_generation_input
from app.llm.grounding import check_grounding
from app.models.mock_vision import MockBrainMriModel
from app.models.normalizer import normalize_outputs
from tests.test_llm_grounding import _report
from tests.test_llm_self_check import ScriptedProvider
from tests.test_reading_consistency import _case, _f

ALIASES = {"F1": "f1", "F2": "f2", "F3": "f3"}
OTHER = "Beyin sapında T2 hiperintensite izlenmektedir [F3]."
FIXED = "Lateral ventrikül simetrisi kesitler arasında farklı okunmuştur: asimetrik [F2] / simetrik [F1]."


def _findings(*, conflict: bool = True):
    second = "Lateral ventriküllerde hafif asimetri; sağ taraf daha geniş." if conflict else "Lateral ventriküller simetrik."
    out = MockBrainMriModel().analyze(_case()).model_copy(update={"findings": [
        _f("f1", "Lateral ventriküller simetrik.", series="s1"),
        _f("f2", second, series="s2"),
        _f("f3", "Beyin sapında T2 hiperintensite.", code="BRAINSTEM-SIGNAL", series="s3"),
    ]})
    return normalize_outputs([out])


HEDGE = "Lateral ventrikül simetrisi için kesitler arasında tutarsız okuma vardır"


def _write(
    findings_text: str, impression_text: str, *, conflict: bool = True, language: str = "tr", recommendations: str = ""
):
    merged = _findings(conflict=conflict)
    draft = _report(findings_text, impression_text, ALIASES)
    if recommendations:
        draft.recommendations.text = recommendations
    gateway = LLMGateway(ScriptedProvider(draft), auto_revise=False)
    return gateway.generate_draft(_case(), merged, language=language)


def test_the_conflict_reaches_the_writer_with_its_names() -> None:
    gen = build_generation_input(_case(), _findings())
    (ref,) = gen.reading_conflicts
    assert ref.key == "lateral_ventricle_symmetry" and ref.label == "lateral ventrikül simetrisi"
    assert ref.readings == {"asimetrik": ["f2"], "simetrik": ["f1"]}


def _no_side_stated(report, *, grounding: bool = True) -> None:
    """No sentence in any section states one reading alone (the issue's acceptance line)."""
    from app.llm.grounding import report_sentences
    from app.models.reading_consistency import sentence_readings

    for name in ("findings", "impression", "recommendations"):
        for s in report_sentences(getattr(report, name).text):
            if s in FIXED or s.startswith(HEDGE) or s.startswith("Hangi okumanın"):
                continue  # the code's own two-sided wording
            assert len(sentence_readings(s, "lateral_ventricle_symmetry")) != 1, (name, s)
    if grounding:
        assert not [w for w in check_grounding(report) if "one of two opposite readings" in w]


def test_a_one_sided_sentence_gives_way_to_the_fixed_sentence() -> None:
    report = _write(
        f"- Lateral ventriküllerde asimetri izlenmektedir [F2].\n- {OTHER}",
        "Asimetrik ventriküller ile uyumludur [F2]. Beyin sapı sinyali değerlendirilmelidir [F3].",
    )
    assert f"- {FIXED}" in report.findings.text  # a list item, like the other findings
    assert OTHER in report.findings.text  # other findings stay
    assert HEDGE in report.impression.text
    assert "Beyin sapı sinyali değerlendirilmelidir [F3]." in report.impression.text
    assert report.generation.fixed_reading_conflicts == ["lateral_ventricle_symmetry"]
    _no_side_stated(report)


def test_one_sided_sentences_without_markers_go_too() -> None:
    """Audit finding: 'Ventriküller asimetriktir.' carries no [F#] and must not survive."""
    report = _write(
        f"Ventriküller asimetriktir.\n{OTHER}",
        "Ventriküller asimetriktir. Beyin sapı sinyali değerlendirilmelidir [F3].",
        recommendations="Simetrik ventriküller nedeniyle kontrol gerekmez. Uzman radyolog incelemesi gerekir.",
    )
    assert "asimetriktir" not in report.findings.text + report.impression.text
    assert "Simetrik ventriküller" not in report.recommendations.text
    assert "Uzman radyolog incelemesi gerekir." in report.recommendations.text
    assert FIXED in report.findings.text and HEDGE in report.impression.text
    _no_side_stated(report)


def test_the_models_own_two_sided_wording_is_replaced_not_repeated() -> None:
    report = _write(
        f"Lateral ventriküller bazı kesitlerde simetrik [F1], bazılarında asimetrik [F2].\n{OTHER}",
        "Ventrikül simetrisi kesitler arasında farklıdır [F1, F2].",
    )
    assert report.findings.text.count("Lateral ventrikül") == 1 and FIXED in report.findings.text
    assert report.impression.text.startswith(HEDGE) and "farklıdır" not in report.impression.text


def test_the_impression_is_always_hedged_when_a_conflict_exists() -> None:
    report = _write(f"{OTHER}", "Beyin sapı sinyali değerlendirilmelidir [F3].")
    assert HEDGE in report.impression.text
    assert "Beyin sapı sinyali değerlendirilmelidir [F3]." in report.impression.text


def test_a_one_sided_sentence_with_another_finding_goes_and_that_finding_comes_back() -> None:
    report = _write(
        "Asimetrik ventriküller ve beyin sapında T2 hiperintensite birlikte izlenmektedir [F2, F3].",
        "Asimetrik ventriküller ve beyin sapı sinyali birlikte değerlendirilmelidir [F2, F3].",
    )
    assert "Asimetrik ventriküller" not in report.findings.text + report.impression.text
    # F3 was only cited in the removed sentences: it comes back as its own line, nothing is lost.
    assert "[F3]" in report.findings.text and "[F3]" in report.impression.text
    assert FIXED in report.findings.text and HEDGE in report.impression.text
    _no_side_stated(report)


def test_only_the_reading_goes_other_content_of_the_sentence_stays() -> None:
    """Audit finding: unrelated content in a sentence citing a conflict finding was deleted."""
    report = _write(
        "Lateral ventriküller simetrik olup sağ frontalde 2 cm kitle izlenmektedir [F1].\n"
        f"Sağ temporalde kist vardır [F2].\n{OTHER}",
        "Sağ frontalde kitle [F1]. Lateral ventriküller asimetrik, beyin sapı sinyali değerlendirilmelidir [F3].",
    )
    assert "Sağ frontalde 2 cm kitle izlenmektedir [F1]." in report.findings.text
    assert "Sağ temporalde kist vardır [F2]." in report.findings.text  # not about the aspect: untouched
    assert "simetrik olup" not in report.findings.text
    assert report.impression.text.startswith("Sağ frontalde kitle [F1]. Beyin sapı sinyali değerlendirilmelidir [F3].")
    # The kept content still cites one side's finding: the grounding check keeps warning about it.
    _no_side_stated(report, grounding=False)
    assert [w for w in check_grounding(report) if "one of two opposite readings" in w]


def test_a_sentence_is_never_touched_for_its_markers_alone() -> None:
    report = _write(f"Sağ temporalde kist vardır [F2].\n{OTHER}", "Sağ temporalde kist [F2].")
    assert report.findings.text.startswith("Sağ temporalde kist vardır [F2].")
    assert report.impression.text.startswith("Sağ temporalde kist [F2].")


def test_a_midline_shift_read_both_ways_is_worded_by_the_code_too() -> None:
    out = MockBrainMriModel().analyze(_case()).model_copy(update={"findings": [
        _f("f1", "Orta hat korunmuştur.", code="MIDLINE", series="s1"),
        _f("f2", "Orta hatta sağa kayma izlenmektedir.", code="MIDLINE", series="s2"),
    ]})
    merged = normalize_outputs([out])
    draft = _report("Orta hatta kayma izlenmektedir [F2].", "Orta hat kayması ile uyumludur [F2].", {"F1": "f1", "F2": "f2"})
    report = LLMGateway(ScriptedProvider(draft), auto_revise=False).generate_draft(_case(), merged)
    assert "Orta hat kayması kesitler arasında farklı okunmuştur: kayma var [F2] / kayma yok [F1]." in report.findings.text
    assert "Orta hatta kayma izlenmektedir" not in report.findings.text
    assert report.impression.text == "Orta hat kayması için kesitler arasında tutarsız okuma vardır; bu konuda kesin bir yargı verilmemiştir."


def test_without_an_opposite_reading_the_draft_is_untouched() -> None:
    findings = f"- Lateral ventriküller simetriktir [F1, F2].\n- Ventriküller asimetriktir.\n- {OTHER}"
    impression = "Ventriküller asimetriktir. Beyin sapı sinyali değerlendirilmelidir [F3]."
    recommendations = "Simetrik ventriküller nedeniyle kontrol gerekmez."
    report = _write(findings, impression, conflict=False, recommendations=recommendations)
    assert (report.findings.text, report.impression.text) == (findings, impression)
    assert report.recommendations.text == recommendations
    assert report.generation.fixed_reading_conflicts == []


def test_the_fixed_sentence_is_written_once_even_when_run_again() -> None:
    from app.llm.opposing_readings import enforce_reading_conflicts

    report = _write("Lateral ventriküllerde asimetri vardır [F2].", "Asimetri ile uyumlu [F2].")
    gen = build_generation_input(_case(), _findings())
    before = (report.findings.text, report.impression.text, report.recommendations.text)
    enforce_reading_conflicts(report, gen)
    assert (report.findings.text, report.impression.text, report.recommendations.text) == before
    assert report.findings.text.count(FIXED) == 1 and report.impression.text.count(HEDGE) == 1
    assert report.generation.fixed_reading_conflicts == ["lateral_ventricle_symmetry"]


def test_english_drafts_get_the_english_wording() -> None:
    report = _write("Asymmetric lateral ventricles [F2].", "Consistent with asymmetry [F2].", language="en")
    assert "Lateral ventricle symmetry was read differently across slices: asymmetric [F2] / symmetric [F1]." in (
        report.findings.text
    )
    assert "inconsistent across slices" in report.impression.text
    # English words are not read, but the sentence is about the ventricles and cites one side only.
    assert "Asymmetric lateral ventricles" not in report.findings.text
    assert "Consistent with asymmetry" not in report.impression.text


def test_an_english_sentence_about_something_else_stays() -> None:
    report = _write("A 2 cm mass in the right frontal lobe [F1].", "Right frontal mass [F1].", language="en")
    assert "A 2 cm mass in the right frontal lobe [F1]." in report.findings.text
    assert report.impression.text.startswith("Right frontal mass [F1].")


def test_other_wordings_of_one_reading_go_too() -> None:
    """Third audit: 'Ventriküler sistem simetriktir [F1].' was outside the word list and stayed."""
    report = _write(f"Ventriküler sistem simetriktir [F1].\n{OTHER}", "Ventriküler sistem simetrik görünümdedir [F1].")
    assert "Ventriküler sistem" not in report.findings.text + report.impression.text
    assert FIXED in report.findings.text and HEDGE in report.impression.text


def test_unrecognised_words_about_the_structure_citing_one_side_go() -> None:
    report = _write(f"Lateral ventriküller hafifçe farklı konfigürasyondadır [F2].\n{OTHER}", "Ventrikül konfigürasyonu dikkat çekicidir [F2].")
    assert "konfigürasyon" not in report.findings.text + report.impression.text
    assert OTHER in report.findings.text


def test_midline_shift_in_other_words() -> None:
    out = MockBrainMriModel().analyze(_case()).model_copy(update={"findings": [
        _f("f1", "Orta hat korunmuştur.", code="MIDLINE", series="s1"),
        _f("f2", "Orta hatta sağa kayma izlenmektedir.", code="MIDLINE", series="s2"),
    ]})
    merged = normalize_outputs([out])
    draft = _report(
        "Orta hat sağa doğru yer değiştirmiştir [F2]. Orta hatta 4 mm deviasyon mevcuttur [F2].",
        "Orta hat deviasyonu ile uyumludur [F2].",
        {"F1": "f1", "F2": "f2"},
    )
    report = LLMGateway(ScriptedProvider(draft), auto_revise=False).generate_draft(_case(), merged)
    assert "yer değiştirmiştir" not in report.findings.text and "deviasyon" not in report.findings.text
    assert "deviasyon" not in report.impression.text


def test_the_impression_says_nothing_on_the_topic_but_the_hedge() -> None:
    """Fourth audit + owner's choice (2026-12-24): in any wording, cited or not, the impression
    leaves the topic of a conflict to the fixed hedge."""
    report = _write(
        f"Ventriküllerde kanama izlenmedi.\n{OTHER}",
        "Ventrikül sistemi doğaldır. Lezyon önceki tetkike göre daha büyük [F3].",
    )
    assert "doğaldır" not in report.impression.text
    assert "Lezyon önceki tetkike göre daha büyük [F3]." in report.impression.text  # not about the ventricles
    assert HEDGE in report.impression.text
    # A note on the same structure that states no reading stays in the findings.
    assert "Ventriküllerde kanama izlenmedi." in report.findings.text


def test_an_english_impression_on_the_topic_goes_too() -> None:
    report = _write("A 2 cm mass in the right frontal lobe [F1].", "Normal ventricles. Right frontal mass [F1].", language="en")
    assert "Normal ventricles" not in report.impression.text
    assert "Right frontal mass [F1]." in report.impression.text
    assert "inconsistent across slices" in report.impression.text


def test_another_finding_in_a_removed_impression_sentence_comes_back() -> None:
    report = _write(f"{OTHER}", "Ventrikül sistemi doğaldır ve beyin sapında T2 sinyal artışı vardır [F3].")
    assert "doğaldır" not in report.impression.text
    assert "[F3]" in report.impression.text and HEDGE in report.impression.text


def test_two_conflicts_on_the_same_structure_keep_both_fixed_wordings() -> None:
    """Final audit: the size conflict's pass cut the symmetry hedge in the impression."""
    out = MockBrainMriModel().analyze(_case()).model_copy(update={"findings": [
        _f("f1", "Lateral ventriküller simetrik, normal boyutta.", series="s1"),
        _f("f2", "Lateral ventriküllerde hafif asimetri; sağ taraf daha geniş ve genişlemiş.", series="s2"),
        _f("f3", "Beyin sapında T2 hiperintensite.", code="BRAINSTEM-SIGNAL", series="s3"),
    ]})
    merged = normalize_outputs([out])
    keys = {c.group_key for c in merged.potential_conflicts}
    assert {"reading:lateral_ventricle_symmetry", "reading:lateral_ventricle_size"} <= keys
    draft = _report(f"Ventriküller asimetrik ve genişlemiştir [F2].\n{OTHER}", "Beyin sapı lezyonu [F3].", ALIASES)
    report = LLMGateway(ScriptedProvider(draft), auto_revise=False).generate_draft(_case(), merged)
    hedges = [
        "Lateral ventrikül simetrisi için kesitler arasında tutarsız okuma vardır; bu konuda kesin bir yargı verilmemiştir.",
        "Lateral ventrikül boyutu için kesitler arasında tutarsız okuma vardır; bu konuda kesin bir yargı verilmemiştir.",
    ]
    for hedge in hedges:
        assert report.impression.text.count(hedge) == 1
    assert "\nBu konuda" not in report.impression.text and not report.impression.text.startswith("Bu konuda")
    assert "Beyin sapı lezyonu [F3]." in report.impression.text
    assert report.findings.text.count("kesitler arasında farklı okunmuştur") == 2
    assert set(report.generation.fixed_reading_conflicts) >= {"lateral_ventricle_symmetry", "lateral_ventricle_size"}


def test_the_codes_own_wording_raises_no_uncited_warning() -> None:
    report = _write(f"Lateral ventriküllerde asimetri vardır [F2].\n{OTHER}", "Beyin sapı sinyali değerlendirilmelidir [F3].")
    assert not [w for w in check_grounding(report) if "uncited" in w]


def test_a_midline_conflict_in_the_models_own_words_is_worded_by_the_code() -> None:
    """The phantom benchmark (#524): models write "şift izlenmemektedir", "orta hat düzdür"."""
    out = MockBrainMriModel().analyze(_case()).model_copy(update={"findings": [
        _f("f1", "Orta hat düzdür, şift izlenmemektedir.", code="MIDLINE", series="s1"),
        _f("f2", "Orta hat sağa kaymış.", code="MIDLINE", series="s2"),
        _f("f3", "Beyin sapında T2 hiperintensite.", code="BRAINSTEM-SIGNAL", series="s3"),
    ]})
    merged = normalize_outputs([out])
    draft = _report(
        f"Şift izlenmemektedir [F1].\n{OTHER}",
        "Belirgin kayma yok. Beyin sapı lezyonu [F3].",
        {"F1": "f1", "F2": "f2", "F3": "f3"},
    )
    report = LLMGateway(ScriptedProvider(draft), auto_revise=False).generate_draft(_case(), merged)
    assert "Orta hat kayması kesitler arasında farklı okunmuştur: kayma var [F2] / kayma yok [F1]." in report.findings.text
    assert "Şift izlenmemektedir" not in report.findings.text
    assert "Belirgin kayma yok" not in report.impression.text
    assert "Orta hat kayması için kesitler arasında tutarsız okuma vardır" in report.impression.text
    assert "Beyin sapı lezyonu [F3]." in report.impression.text
    assert report.generation.fixed_reading_conflicts == ["midline_shift"]
