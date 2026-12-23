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


def _write(findings_text: str, impression_text: str, *, conflict: bool = True, language: str = "tr"):
    merged = _findings(conflict=conflict)
    draft = _report(findings_text, impression_text, ALIASES)
    gateway = LLMGateway(ScriptedProvider(draft), auto_revise=False)
    return gateway.generate_draft(_case(), merged, language=language)


def test_the_conflict_reaches_the_writer_with_its_names() -> None:
    gen = build_generation_input(_case(), _findings())
    (ref,) = gen.reading_conflicts
    assert ref.key == "lateral_ventricle_symmetry" and ref.label == "lateral ventrikül simetrisi"
    assert ref.readings == {"asimetrik": ["f2"], "simetrik": ["f1"]}


def test_a_one_sided_sentence_gives_way_to_the_fixed_sentence() -> None:
    report = _write(
        f"- Lateral ventriküllerde asimetri izlenmektedir [F2].\n- {OTHER}",
        "Asimetrik ventriküller ile uyumludur [F2]. Beyin sapı sinyali değerlendirilmelidir [F3].",
    )
    assert "asimetri izlenmektedir [F2]" not in report.findings.text
    assert FIXED in report.findings.text
    assert OTHER in report.findings.text  # other findings stay
    assert f"- {FIXED}" in report.findings.text  # a list item, like the other findings
    assert "Asimetrik ventriküller ile uyumludur" not in report.impression.text
    assert "kesitler arasında tutarsız okuma vardır" in report.impression.text
    assert "Beyin sapı sinyali değerlendirilmelidir [F3]." in report.impression.text
    assert report.generation.fixed_reading_conflicts == ["lateral_ventricle_symmetry"]
    # No sentence states one reading alone any more.
    assert not [w for w in check_grounding(report) if "one of two opposite readings" in w]


def test_the_models_own_two_sided_sentence_is_not_repeated() -> None:
    report = _write(
        f"Lateral ventriküller bazı kesitlerde simetrik [F1], bazılarında asimetrik [F2].\n{OTHER}",
        "Ventrikül simetrisi kesitler arasında farklıdır [F1, F2].",
    )
    assert report.findings.text.count("Lateral ventrikül") == 1 and FIXED in report.findings.text
    # A hedged two-sided impression is not one-sided: it stays as written.
    assert report.impression.text == "Ventrikül simetrisi kesitler arasında farklıdır [F1, F2]."


def test_a_sentence_that_also_cites_another_finding_stays() -> None:
    mixed = "Asimetrik ventriküller ve beyin sapı sinyali birlikte izlenmektedir [F2, F3]."
    report = _write(f"{mixed}\n{OTHER}", "Bulgular uzman değerlendirmesi gerektirir [F3].")
    assert mixed in report.findings.text and FIXED in report.findings.text


def test_without_an_opposite_reading_the_draft_is_untouched() -> None:
    findings = f"- Lateral ventriküller simetriktir [F1, F2].\n- {OTHER}"
    impression = "Beyin sapı sinyali değerlendirilmelidir [F3]."
    report = _write(findings, impression, conflict=False)
    assert report.findings.text == findings and report.impression.text == impression
    assert report.generation.fixed_reading_conflicts == []


def test_the_fixed_sentence_is_written_once_even_when_run_again() -> None:
    from app.llm.opposing_readings import enforce_reading_conflicts

    report = _write("Lateral ventriküllerde asimetri vardır [F2].", "Asimetri ile uyumlu [F2].")
    gen = build_generation_input(_case(), _findings())
    before = (report.findings.text, report.impression.text)
    enforce_reading_conflicts(report, gen)
    assert (report.findings.text, report.impression.text) == before
    assert report.generation.fixed_reading_conflicts == ["lateral_ventricle_symmetry"]


def test_english_drafts_get_the_english_wording() -> None:
    report = _write("Asymmetric lateral ventricles [F2].", "Consistent with asymmetry [F2].", language="en")
    assert "Lateral ventricle symmetry was read differently across slices: asymmetric [F2] / symmetric [F1]." in (
        report.findings.text
    )
    assert "inconsistent across slices" in report.impression.text
