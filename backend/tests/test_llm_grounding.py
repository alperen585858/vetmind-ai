import pytest

from app.llm.gateway import LLMGateway
from app.llm.grounding import check_grounding
from app.llm.mock_provider import MockLLMProvider
from app.models.mock_vision import MockBrainMriModel
from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, MockScenario, Modality, Species
from app.schemas.report import DifferentialDiagnosis, DraftReport, GenerationMetadata, ReportSection
from app.validation.report_validator import ReportValidator


def _report(findings: str, impression: str, citation_map: dict[str, str] | None = None) -> DraftReport:
    return DraftReport(
        report_id="r1",
        case_id="c1",
        generation=GenerationMetadata(
            provider_id="openai", model_id="m", model_version="m", prompt_version="vetmind-report-v1"
        ),
        technique=ReportSection(text="Köpek, beyin MR."),
        findings=ReportSection(text=findings),
        impression=ReportSection(text=impression),
        recommendations=ReportSection(text="Uzman radyolog incelemesi gereklidir."),
        citation_map=citation_map if citation_map is not None else {"F1": "find-1", "F2": "find-2", "S1": "kb-1"},
    )


def test_clean_draft_has_no_grounding_warnings() -> None:
    r = _report(
        "- Sol frontal lobda şüpheli kitle lezyonu izlenmektedir [F1].\n- Hafif perilezyonel ödem olasıdır [F2].",
        "Meningiom olası görünmekle birlikte glioma ekarte edilemez [F1, S1].",
    )
    assert check_grounding(r) == []


def test_marker_after_full_stop_counts_as_cited() -> None:
    r = _report(
        "Olfaktör bulbus bölgesinde şüpheli kitle etkisi izlenmektedir. [F1, S1].\nHafif ödem olasıdır. [F2]",
        "Ekstra-aksiyel neoplazi olası görünmektedir. [F1]",
    )
    assert check_grounding(r) == []


def test_flags_uncited_unknown_and_omitted() -> None:
    r = _report(
        "Sol frontal lobda şüpheli kitle lezyonu izlenmektedir [F1].",
        "Bu görünüm tipik olarak yüksek dereceli gliomu düşündürür. Ayrıca [S4] ile uyumludur.",
    )
    warnings = check_grounding(r)
    text = " | ".join(warnings)
    assert "unknown reference(s) S4" in text
    assert "1 uncited statement(s) in impression" in text and "yüksek dereceli" in text
    assert "not mentioned in the draft: F2 (find-2)" in text


def test_flags_overclaims_but_not_hedged_language() -> None:
    hedged = _report("Şüpheli kitle [F1]. Ödem olası [F2].", "Neoplazi ekarte edilemez; GME dışlanamaz [S1].")
    assert check_grounding(hedged) == []

    r = _report(
        "Kitle izlenmektedir [F1]. Ödem [F2].",
        "Kesin tanı meningiomdur [F1]. Enfeksiyon ekarte edildi [S1]. Başka patoloji saptanmadı [F2].",
    )
    text = " | ".join(check_grounding(r))
    assert "definitive diagnosis" in text
    assert "excluded diagnosis" in text
    assert "absence of disease" in text


def test_english_overclaims() -> None:
    r = _report("Mass [F1]. Edema [F2].", "This definitively represents meningioma and rules out GME [S1].")
    text = " | ".join(check_grounding(r))
    assert "definitive diagnosis" in text and "excluded diagnosis" in text


def test_mock_template_reports_are_not_grounding_checked() -> None:
    case = CaseRecord(
        case_id="case-1",
        patient_name="Pax",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
        scenario=MockScenario.BRAIN_MRI_SUSPECTED,
    )
    findings = MockBrainMriModel().analyze(case)
    report = LLMGateway(MockLLMProvider()).generate_draft(case, findings)
    assert report.generation.prompt_version is None
    assert check_grounding(report) == []


def test_validator_rechecks_after_expert_edit() -> None:
    r = _report("Şüpheli kitle [F1]. Ödem olası [F2].", "Meningiom olası [F1, S1].")
    ReportValidator().validate(r, None)
    assert not [w for w in r.validation_warnings if w.startswith("Grounding")]

    r.impression = ReportSection(text="Kesin tanı meningiomdur ve cerrahi gerekir.")
    ReportValidator().validate(r, None)
    grounding = [w for w in r.validation_warnings if w.startswith("Grounding")]
    assert any("definitive diagnosis" in w for w in grounding)
    assert any("uncited statement" in w for w in grounding)


def test_differentials_are_grounding_checked() -> None:
    r = _report("Şüpheli kitle izlenmektedir [F1]. Ödem olası [F2].", "Meningiom olası görünmektedir [F1, S1].")
    r.differentials = [
        DifferentialDiagnosis(name="Meningiom", likelihood="high", citations=["F1", "S1"]),
        DifferentialDiagnosis(name="Gliom", likelihood="low", citations=[]),
        DifferentialDiagnosis(name="Apse", likelihood="low", citations=["S7"]),
    ]
    text = " | ".join(check_grounding(r))
    assert 'differential(s) without citation: "Gliom"' in text
    assert "differentials cites unknown reference(s) S7" in text


def test_differential_citation_counts_as_mentioning_a_finding() -> None:
    r = _report("Şüpheli kitle izlenmektedir [F1].", "Meningiom olası görünmektedir [F1, S1].")
    assert any("not mentioned" in w for w in check_grounding(r))
    r.differentials = [DifferentialDiagnosis(name="Ödem", likelihood="moderate", citations=["F2"])]
    assert not any("not mentioned" in w for w in check_grounding(r))


def test_placeholder_sections_are_reported_not_flagged_as_uncited() -> None:
    from app.llm.structured_output import EMPTY_SECTION_TEXT

    r = _report(EMPTY_SECTION_TEXT["tr"]["findings"], EMPTY_SECTION_TEXT["tr"]["impression"], citation_map={})
    warnings = check_grounding(r)
    assert warnings == [
        "Grounding: model left section(s) empty: findings, impression — "
        "placeholder or auto-listed findings were inserted; write these sections manually."
    ]


def test_hedged_phrases_are_not_overclaims() -> None:
    hedged = _report(
        "Küçük T2 hiperintensite izlenmektedir, kesinlikle tanımlanamamış [F1]. Ödem olası [F2].",
        "Meningiom olası; kesin tanı için biyopsi gerekir [F1, S1]. "
        "Further evaluation is recommended to confirm the diagnosis [S1].",
    )
    assert not [w for w in check_grounding(hedged) if "statement" in w]


def test_no_disease_claims_are_flagged() -> None:
    r = _report("Kitle [F1]. Ödem [F2].", "Given the clinical history, no disease is present [S1].")
    assert any("absence of disease" in w for w in check_grounding(r))
    r = _report("Kitle [F1]. Ödem [F2].", "Hastalık bulunmamaktadır [S1].")
    assert any("absence of disease" in w for w in check_grounding(r))


def _blank_sections_after_parse(*, with_findings: bool, language: str) -> tuple[list[str], dict[str, str]]:
    """Run the real parser on a model reply that only wrote technique; return what grounding flags."""
    from app.llm.gateway import build_generation_input
    from app.llm.grounding import analyze_grounding
    from app.llm.interfaces import LLMRequest
    from app.llm.prompts import build_aliases
    from app.llm.structured_output import ReportWire, build_draft_report

    case = CaseRecord(
        case_id="c-blank",
        patient_name="Pax",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
        scenario=MockScenario.BRAIN_MRI_SUSPECTED,
    )
    findings = MockBrainMriModel().analyze(case)
    gen = build_generation_input(case, findings, language=language)
    if not with_findings:
        gen = gen.model_copy(update={"findings": [], "no_findings_returned": True})
    wire = ReportWire(technique="Köpek, beyin MR.", findings="", impression="", recommendations="", differentials=[])
    report = build_draft_report(
        wire,
        LLMRequest(generation=gen),
        build_aliases(gen),
        provider_id="test",
        model_id="m",
        model_version="0",
        prompt_version="t",
        language=language,
    )
    texts = {k: getattr(report, k).text for k in ("technique", "findings", "impression", "recommendations")}
    return analyze_grounding(report).blank_sections, texts


def test_every_blank_section_placeholder_is_flagged_by_grounding() -> None:
    # Guards against adding a new placeholder text that grounding/eval then mistakes for model prose.
    for language in ("tr", "en"):
        blanks, texts = _blank_sections_after_parse(with_findings=True, language=language)
        # findings is rebuilt from structured findings (also flagged), the rest are placeholders.
        assert set(blanks) == {"findings", "impression", "recommendations"}, (language, texts)

        blanks, texts = _blank_sections_after_parse(with_findings=False, language=language)
        # No findings: the findings section is written by code on purpose (not a placeholder).
        assert set(blanks) == {"impression", "recommendations"}, (language, texts)


def test_placeholder_tables_are_registered() -> None:
    import app.llm.structured_output as so

    tables = [
        v
        for name, v in vars(so).items()
        if name.isupper() and isinstance(v, dict) and set(v) >= {"tr", "en"}
        and all(isinstance(x, dict) and "impression" in x for x in v.values())
    ]
    assert tables, "expected section placeholder tables"
    assert all(any(t is r for r in so.PLACEHOLDER_TABLES) for t in tables)


@pytest.mark.parametrize(
    "leak",
    [
        "- Omurilik basısı olasıdır [F1, expert_lessons].",
        "- Omurilik basısı olasıdır [F1] [expert_lessons].",
        "- <expert_lessons> Sol taraf için kontrol önerilir.",
        "- EXPERT LESSONS FROM PAST REVISIONS: sol taraf.",
        "- Benzer olguda olduğu gibi [style_example] değerlendirildi [F1].",
        "- <example_report> Omurilik normal görünümde.",
    ],
)
def test_lessons_or_style_examples_quoted_in_the_report_are_flagged(leak: str) -> None:
    """Lessons and style examples guide the writing; they are never cited or copied into a report."""
    r = _report(f"- Sol frontal lobda şüpheli kitle lezyonu izlenmektedir [F1].\n{leak}", "Kitle olasıdır [F1].")
    assert any("prompt guidance" in w for w in check_grounding(r)), check_grounding(r)


@pytest.mark.parametrize(
    "sentence",
    [
        "Sol akciğer lobunda olağan dışı kitle izlenir.",
        "Olağan dışı opasite mevcuttur.",
        "Olağanın dışında bir genişleme izlenir.",
        "Plevral efüzyon olağan değildir.",
        "Karaciğer boyutu olağan sınırların dışındadır.",
        "Olağan olmayan kitle izlenir.",
        "Eklem aralığı korunmuş değildir.",
    ],
)
def test_an_abnormal_statement_is_never_exempt_from_a_source(sentence: str) -> None:
    """'olağan dışı' means abnormal: such a sentence needs its [F#] like any finding."""
    from app.llm.grounding import needs_no_citation

    assert needs_no_citation(sentence) is False


@pytest.mark.parametrize(
    "sentence",
    [
        "Kalp silüeti olağandır.",
        "Kortikal yapı korunmuştur.",
        "Plevral efüzyon izlenmedi.",
        "Kemik yapılar olağan sınırlardadır.",
        "Kalp silüeti olağan görünümdedir.",
    ],
)
def test_normal_checklist_statements_stay_exempt(sentence: str) -> None:
    from app.llm.grounding import needs_no_citation

    assert needs_no_citation(sentence) is True


@pytest.mark.parametrize(
    ("sentence", "kind"),
    [
        ("Beyinde başka lezyon saptanmamıştır [F1].", "absence of disease"),
        ("Patolojik bulgu izlenmemiştir [F1].", "absence of disease"),
        ("Patoloji görülmedi [F1].", "absence of disease"),
        ("Lezyona rastlanmadı [F1].", "absence of disease"),
        ("Çalışma normaldir [F1].", "absence of disease"),
        ("Meningiom tanısı konulmuştur [F1].", "confirmed diagnosis"),
        ("Tanı kesindir [F1].", "confirmed diagnosis"),
        ("Bulgu kesin olarak meningiomdur [F1].", "certainty"),
    ],
)
def test_common_turkish_absence_and_diagnosis_forms_are_flagged(sentence: str, kind: str) -> None:
    r = _report("Kitle [F1]. Ödem [F2].", sentence)
    assert any(kind in w for w in check_grounding(r)), check_grounding(r)


@pytest.mark.parametrize(
    "sentence",
    [
        "Kesin tanı konulamaz; biyopsi önerilir [F1].",
        "Neoplazi kesin olarak dışlanamaz [F1].",
        "Tanı koymak için biyopsi gerekir [F1].",
    ],
)
def test_hedged_turkish_forms_stay_quiet(sentence: str) -> None:
    r = _report("Kitle [F1]. Ödem [F2].", sentence)
    assert not [w for w in check_grounding(r) if "statement" in w or "diagnos" in w or "certainty" in w], check_grounding(r)
