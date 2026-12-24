"""#485: slices read two opposite ways reach the draft as one fixed sentence with both readings."""

from __future__ import annotations

import pytest

from app.llm.conflict_lines import reading_conflicts, write_conflicts
from app.llm.gateway import LLMGateway
from app.llm.grounding import check_grounding
from app.llm.self_check import draft_issues
from app.models.reading_consistency import detect_reading_conflicts
from app.schemas.findings import StructuredFindings
from app.schemas.report import DraftReport
from tests.test_llm_grounding import _report
from tests.test_llm_self_check import CASE, FINDINGS, ScriptedProvider
from tests.test_reading_consistency import _f

SYMMETRIC = _f("f1", "Lateral ventriküller simetrik.")
ASYMMETRIC = _f("f2", "Lateral ventriküllerde asimetri izleniyor.")
SIGNAL = _f("f3", "Beyin sapında T2 hiperintensite.", code="BRAINSTEM-SIGNAL")
BOTH = (
    "Lateral ventrikül simetrisi kesitler arasında tutarsız okunmuştur: bazı kesitlerde asimetrik [F2], "
    "bazı kesitlerde simetrik [F1]; uzman radyolog değerlendirmesi gerekir."
)
OTHER = "Beyin sapında T2 hiperintensite şüphesi vardır [F3]."


def _findings(*items) -> StructuredFindings:
    copies = [i.model_copy(deep=True) for i in items]
    return FINDINGS.model_copy(update={"findings": copies, "potential_conflicts": detect_reading_conflicts(copies)})


def _draft(findings: str, impression: str) -> DraftReport:
    return _report(findings, impression, citation_map={"F1": "f1", "F2": "f2", "F3": "f3", "S1": "kb-1"})


def _generate(findings: str, impression: str, *items, language: str = "tr") -> DraftReport:
    gateway = LLMGateway(ScriptedProvider(_draft(findings, impression)), auto_revise=False)
    return gateway.generate_draft(CASE, _findings(*(items or (SYMMETRIC, ASYMMETRIC, SIGNAL))), language=language)


def test_both_readings_are_added_to_a_one_sided_draft() -> None:
    findings, impression = f"- Lateral ventriküller simetriktir [F1].\n- {OTHER}", "Lateral ventriküller asimetriktir [F2]."
    report = _generate(findings, impression)
    assert report.findings.text == f"{findings}\n- {BOTH}"
    assert report.impression.text == f"{impression}\n{BOTH}"
    assert set(report.impression.cited_finding_ids) == {"f1", "f2"}
    assert len([w for w in check_grounding(report) if "opposite readings alone" in w]) == 2


ALL_AT_ONCE = (
    _f("f1", "Lateral ventriküller simetrik; boyutları normal sınırlar içinde. Orta hat kayması izlenmedi."),
    _f("f2", "Lateral ventriküllerde asimetri izleniyor; ventriküller genişlemiş. Orta hatta minimal kayma izlenmektedir."),
    SIGNAL,
)


@pytest.mark.parametrize("language", ["tr", "en"])
@pytest.mark.parametrize(
    "text",
    [
        "Sağ frontal lobda kitle izlenmektedir [F3]. Lateral ventriküller asimetriktir [F2]. Boyutu 12 mm ölçülmüştür.",
        "- Lateral ventriküller simetriktir [F1]\n- Görünüm kitlenin basısına bağlı olabilir [F3].",
        "3. ventrikül genişlemiştir.\n\nLateral ventrikül asimetrisi izlenmelidir [F2].",
        "Lateral ventriküller bazı kesitlerde asimetrik [F2], diğer kesitlerde simetrik [F1] izlenmektedir.",
        "The lateral ventricles are asymmetric.",
    ],
)
def test_no_word_of_the_model_is_changed(language: str, text: str) -> None:
    report = _generate(text, text, *ALL_AT_ONCE, language=language)
    phrase = "tutarsız okunmuştur" if language == "tr" else "read inconsistently"
    for section in (report.findings.text, report.impression.text):
        assert section.startswith(f"{text}\n") and section.count(phrase) == 3


def test_without_a_conflict_the_draft_is_untouched() -> None:
    text = f"- Lateral ventriküller simetriktir [F1].\n\n- {OTHER}"
    report = _generate(text, "Belirgin asimetri yoktur [F1].", SYMMETRIC, SIGNAL)
    assert (report.findings.text, report.impression.text) == (text, "Belirgin asimetri yoktur [F1].")


def test_a_conflict_the_model_left_out_is_added() -> None:
    report = _generate(f"- {OTHER}", OTHER)
    assert report.findings.text == f"- {OTHER}\n- {BOTH}"
    assert report.impression.text == f"{OTHER}\n{BOTH}"
    assert "tutarsız" not in report.recommendations.text


@pytest.mark.parametrize(
    "sentence",
    [
        "Lateral ventriküller asimetrik olup beyin sapında hiperintensite izlenmektedir [F2, F3].",
        "Sol lateral ventrikül 12 mm olup daha geniştir [F2].",
        "Lateral ventriküllerde asimetri mevcuttur ve kitle etkisine bağlı olabilir [F2].",
        # Aspects nobody disputes, with the negations and hedges a rewording could turn round.
        "Lateral ventriküller asimetrik olup genişleme yoktur [F2].",
        "Lateral ventriküller simetrik olup orta hatta kayma yoktur [F1].",
        "Lateral ventriküller simetrik ve normal boyuttadır [F1].",
        "Lateral ventriküller simetrik olup genişleme izlenebilir [F1].",
        "Asimetrik ventrikülomegali ile uyumlu olabilir [F2].",
        # A side, an advice, another structure after a semicolon.
        "Sağ lateral ventrikül daha geniştir [F2].",
        "Lateral ventriküller asimetriktir; kontrol MR önerilir [F2].",
        "Lateral ventriküller asimetriktir; beyin sapında hiperintensite izlenmektedir [F2, F3].",
        # "Some slices" with one reading only does not report the disagreement.
        "Bazı kesitlerde lateral ventriküllerde belirgin asimetri izlenmektedir [F2].",
        "Kesitler arasında izlenen lateral ventrikül asimetrisi belirgindir [F2].",
        "Çelişkili olsa da lateral ventriküllerde asimetri izlenmektedir [F2].",
        "Ventriküller simetriktir [F1].",
        # An advice in the verb, a course over time.
        "Lateral ventrikül asimetrisi izlenmelidir [F2].",
        "Lateral ventriküllerdeki asimetri gözlenmeli [F2].",
        "Lateral ventrikül asimetrisinde artış izlenmektedir [F2].",
        # The sentence after it would point at the wrong thing.
        "Lateral ventrikülde asimetri izlenmektedir [F2]. Bu durum hidrosefali ile uyumlu olabilir [F2].",
    ],
)
def test_a_sentence_that_says_more_stays_beside_both_readings(sentence: str) -> None:
    report = _generate(f"- {sentence}", sentence)
    assert sentence in report.findings.text and BOTH in report.findings.text
    assert sentence in report.impression.text and BOTH in report.impression.text
    assert any("opposite readings alone" in w for w in check_grounding(report))


@pytest.mark.parametrize(
    "impression",
    [
        "Lateral ventriküller asimetriktir; bu durum klinik bulgularla çelişmemektedir.",
        "Çelişkili okumalara rağmen lateral ventriküller belirgin asimetriktir.",
        "Lateral ventriküllerde kesin asimetri vardır, klinikle çelişki yoktur [F1, F2].",
        # Wording no pattern knows as a reading.
        "Lateral ventriküller eşit genişliktedir [F1].",
        "Sağ lateral ventrikül soldan geniştir [F2].",
        "Lateral ventriküller:\n- Simetrik [F1].",
    ],
)
def test_an_impression_that_speaks_about_it_always_gives_both(impression: str) -> None:
    text = _generate(f"- {OTHER}", impression).impression.text
    assert BOTH in text
    assert all(line in text for line in impression.split("\n"))


@pytest.mark.parametrize(
    ("language", "sentence"),
    [
        ("tr", "Lateral ventrikül asimetrisi kesitler arasında tutarlı olarak izlenmektedir [F1, F2]."),
        ("tr", "Kesitler arasında izlenen lateral ventrikül asimetrisi belirgindir [F1, F2]."),
        ("tr", "Bazı kesitlerde daha belirgin lateral ventrikül asimetrisi izlenmektedir [F1, F2]."),
        ("en", "Asymmetry of the lateral ventricles is consistent across slices [F1, F2]."),
    ],
)
def test_naming_slices_and_citing_both_is_no_exemption(language: str, sentence: str) -> None:
    draft = _draft(f"- {OTHER}", sentence)
    draft.recommendations.text = sentence
    gateway = LLMGateway(ScriptedProvider(draft), auto_revise=False)
    report = gateway.generate_draft(CASE, _findings(SYMMETRIC, ASYMMETRIC, SIGNAL), language=language)
    for text in (report.impression.text, report.recommendations.text):
        assert text.startswith(sentence) and ("tutarsız okunmuştur" in text or "inconsistently across slices" in text)


def test_two_agreeing_findings_are_no_conflict_whatever_else_they_deny() -> None:
    text = "Lateral ventriküller asimetriktir [F1, F2]."
    items = (_f("f1", "Lateral ventriküllerde asimetri izleniyor, kitle etkisi yoktur."), ASYMMETRIC, SIGNAL)
    report = _generate(text, text, *items)
    assert report.findings.text == report.impression.text == text


def test_a_conflict_that_rests_on_a_doubtful_finding_only_warns() -> None:
    text = "Lateral ventriküller asimetriktir [F2]."
    items = (SYMMETRIC, _f("f2", "Lateral ventriküllerde hafif asimetri ile kitle etkisi mevcut."), SIGNAL)
    report = _generate(text, text, *items)
    assert report.findings.text == text
    assert any("opposite readings" in w for w in check_grounding(report))


def test_the_two_sides_of_the_brain_are_no_conflict_for_code() -> None:
    left = _f("f1", "Genişleme yok.").model_copy(update={"anatomical_location": "Sol lateral ventrikül"})
    right = _f("f2", "Genişlemiş.").model_copy(update={"anatomical_location": "Sağ lateral ventrikül"})
    text = "Sağ lateral ventrikül genişlemiştir [F2]."
    report = _generate(text, text, left, right, SIGNAL)
    assert report.findings.text == report.impression.text == text


def test_the_fixed_phrase_with_one_side_is_still_flagged() -> None:
    report = _generate(f"- {OTHER}", OTHER)
    report.impression.text = "Lateral ventrikül simetrisi kesitler arasında tutarsız okunmuştur: asimetri belirgindir [F2]."
    assert any("opposite readings alone" in w for w in check_grounding(report))


@pytest.mark.parametrize("impression", [
    "Orta hat yapıları sola yer değiştirmiştir [F2].", "Orta hat şifti yoktur [F1].",
    "Sola kayma mevcuttur.", "Kayma izlenmemektedir.",
])
def test_the_same_for_the_midline(impression: str) -> None:
    shift = (
        _f("f1", "Orta hat kayması izlenmedi.", code="MIDLINE"),
        _f("f2", "Orta hatta minimal kayma izlenmektedir.", code="MIDLINE"),
        SIGNAL,
    )
    text = _generate(f"- {OTHER}", impression, *shift).impression.text
    assert (impression in text or impression == "Kayma izlenmemektedir.") and "Orta hat kayması kesitler arasında tutarsız okunmuştur" in text


SHARED = (  # one ordinary finding speaks about both structures in dispute
    _f("f1", "Orta hat kayması izlenmedi. Lateral ventriküller simetrik."),
    _f("f2", "Orta hatta minimal kayma izlenmektedir.", code="MIDLINE"),
    _f("f3", "Lateral ventriküllerde asimetri izleniyor."),
)


@pytest.mark.parametrize("items", [SHARED, (SYMMETRIC, ASYMMETRIC, SIGNAL)])
@pytest.mark.parametrize("language", ["tr", "en"])
@pytest.mark.parametrize(
    "text",
    [
        "Orta hat kayması vardır [F2].",
        "- Lateral ventriküller simetriktir [F1].\n- Orta hat korunmuştur [F1].",
        "Lateral ventriküller asimetriktir [F3]. Bu durum izlenmelidir.",
        "Lateral ventriküller kesitler arasında simetrik [F1] ve asimetrik [F2, F3] izlenmektedir.\n\nBeyin sapı olağan.",
        "Beyin sapı olağan.",
    ],
)
def test_code_changes_nothing_when_it_reads_its_own_draft(items: tuple, language: str, text: str) -> None:
    """A revision takes a difference for the radiologist's own writing, so there must be none."""
    once = _generate(text, text, *items, language=language)
    again = once.model_copy(deep=True)
    write_conflicts(again, reading_conflicts(_findings(*items)), language)
    assert (again.findings.text, again.impression.text) == (once.findings.text, once.impression.text)
    assert not [w for w in check_grounding(once) if "alone" in w and "tutarsız okunmuştur" in w]


def test_a_revision_keeps_two_disputes_that_share_a_finding() -> None:
    first = _generate(f"- {OTHER}", "Orta hat kayması vardır [F2].", *SHARED)
    answer = _draft("Lateral ventriküller simetriktir.", "Orta hat kayması vardır.")
    gateway = LLMGateway(ScriptedProvider(answer), auto_revise=False)
    report = gateway.revise_draft(CASE, _findings(*SHARED), first, "Öneriyi kısalt.")
    assert report.findings.text.count("tutarsız okunmuştur") == 2
    assert "Orta hat kayması kesitler arasında tutarsız okunmuştur" in report.impression.text


@pytest.mark.parametrize(
    ("language", "advice"),
    [
        ("tr", "Lateral ventriküllerdeki eşitsizlik nedeniyle takip önerilir [F2]."),
        ("tr", "Sağ lateral ventrikül soldan geniş olduğu için takip önerilir [F2]."),
        ("en", "Follow-up MRI for the asymmetric lateral ventricles."),
    ],
)
def test_recommendations_that_speak_about_it_give_both(language: str, advice: str) -> None:
    draft = _draft(f"- {OTHER}", OTHER)
    draft.recommendations.text = advice
    gateway = LLMGateway(ScriptedProvider(draft), auto_revise=False)
    text = gateway.generate_draft(CASE, _findings(SYMMETRIC, ASYMMETRIC, SIGNAL), language=language).recommendations.text
    assert advice in text and "[F1]" in text and "[F2]" in text


def test_the_midline_and_the_wider_side() -> None:
    shift = (
        _f("f1", "Orta hat kayması izlenmedi.", code="MIDLINE"),
        _f("f2", "Orta hatta minimal kayma izlenmektedir.", code="MIDLINE"),
        SIGNAL,
    )
    report = _generate("- Orta hat korunmuştur [F1].", "Orta hat kayması izlenmemiştir [F1].", *shift)
    assert "\n- Orta hat kayması kesitler arasında tutarsız okunmuştur" in report.findings.text
    assert "kayma var [F2]" in report.impression.text and "kayma yok [F1]" in report.impression.text

    sides = (
        _f("f1", "Sağ lateral ventrikül daha geniş."),
        _f("f2", "Sol lateral ventrikül daha geniş."),
        SIGNAL,
    )
    report = _generate("- Sağ lateral ventrikül daha geniştir [F1].", OTHER, *sides)
    assert report.findings.text == (
        "- Sağ lateral ventrikül daha geniştir [F1].\n- Hangi lateral ventrikülün daha geniş olduğu kesitler arasında tutarsız okunmuştur: bazı kesitlerde "
        "sağ daha geniş [F1], bazı kesitlerde sol daha geniş [F2]; uzman radyolog değerlendirmesi gerekir."
    )


def test_the_fixed_sentence_raises_no_check_of_its_own() -> None:
    report = _generate(f"- {BOTH}\n- {OTHER}", OTHER)
    assert report.findings.text == f"- {BOTH}\n- {OTHER}"
    findings = _findings(SYMMETRIC, ASYMMETRIC, SIGNAL)
    assert draft_issues(report, findings, CASE) == []
    assert check_grounding(report) == []


def test_an_english_draft_gets_both_readings_beside_its_own_words() -> None:
    own = "The lateral ventricles are asymmetric."
    report = _generate(f"- {own}", own, language="en")
    for text in (report.findings.text, report.impression.text):
        assert own in text and "asymmetric on some slices [F2], symmetric on some slices [F1]" in text


@pytest.mark.parametrize(
    ("before", "note", "expected"),
    [
        (BOTH, "Öneriyi kısalt.", True),
        (BOTH, "Lateral ventriküller asimetrik, öyle yaz.", False),
        ("Lateral ventriküller asimetriktir [F2].", "Öneriyi kısalt.", False),  # the radiologist decided it
    ],
)
def test_a_revision_keeps_what_the_radiologist_decided(before: str, note: str, expected: bool) -> None:
    answer = _draft("- Lateral ventriküller asimetriktir [F2].", OTHER)
    gateway = LLMGateway(ScriptedProvider(answer), auto_revise=False)
    report = gateway.revise_draft(
        CASE, _findings(SYMMETRIC, ASYMMETRIC, SIGNAL), _draft(f"- {before}", f"{OTHER}\n{BOTH}"), note
    )
    assert (BOTH in report.findings.text) is expected


@pytest.mark.parametrize("section", ["findings", "impression"])
@pytest.mark.parametrize("known_to_ai", [False, True])  # True: an earlier revision took the sentence over
def test_a_revision_does_not_touch_a_reading_the_radiologist_wrote(section: str, known_to_ai: bool) -> None:
    decided = "Lateral ventriküller asimetriktir [F2]."
    previous = _draft(f"- {BOTH}\n- {OTHER}", f"{OTHER}\n{BOTH}")
    previous.ai_sections = {"findings": previous.findings.text, "impression": previous.impression.text}
    getattr(previous, section).text += f"\n{decided}"
    if known_to_ai:
        previous.ai_sections = {}
    gateway = LLMGateway(ScriptedProvider(previous.model_copy(deep=True)), auto_revise=False)
    report = gateway.revise_draft(CASE, _findings(SYMMETRIC, ASYMMETRIC, SIGNAL), previous, "Öneriyi kısalt.")
    assert getattr(report, section).text == getattr(previous, section).text


@pytest.mark.parametrize(
    ("note", "answer"),
    [
        ("Genişleme yok, normal yaz.", "Lateral ventriküller simetriktir [F1]."),
        ("Sağ daha geniş, öyle yaz.", "Lateral ventriküller asimetriktir [F2]."),
        ("Kayma yok, bunu yaz.", "Lateral ventriküller simetriktir [F1]."),
        ("Şift yok olarak yaz.", "Lateral ventriküller simetriktir [F1]."),
        ("Deviasyon yok, öyle yaz.", "Lateral ventriküller simetriktir [F1]."),
        ("Uyuşmazlık kısmını çıkar.", "Lateral ventriküller asimetriktir [F2]."),
        ("Aynı görünüyorlar, ikisi de olağan yaz.", "Lateral ventriküller simetriktir [F1]."),
        ("Yer değiştirme yok, öyle yaz.", "Lateral ventriküller simetriktir [F1]."),
        ("Son cümleyi sil.", "Lateral ventriküller asimetriktir [F2]."),
        ("F2 doğru.", "Lateral ventriküller asimetriktir [F2]."),
        ("Fark yok, öyle yaz.", "Lateral ventriküller simetriktir [F1]."),
        ("İlk bulguyu esas al.", "Lateral ventriküller simetriktir [F1]."),
        ("İlk okuma yanlış.", "Lateral ventriküller asimetriktir [F2]."),
        ("The right one is wider.", "Lateral ventriküller asimetriktir [F2]."),
    ],
)
def test_a_note_about_the_reading_is_followed(note: str, answer: str) -> None:
    gateway = LLMGateway(ScriptedProvider(_draft(f"- {answer}", answer)), auto_revise=False)
    report = gateway.revise_draft(
        CASE, _findings(SYMMETRIC, ASYMMETRIC, SIGNAL), _draft(f"- {BOTH}\n- {OTHER}", f"{OTHER}\n{BOTH}"), note
    )
    assert (report.findings.text, report.impression.text) == (f"- {answer}", answer)


@pytest.mark.parametrize("copied", [True, False])  # the writer may copy the old sentence, with its old numbers
def test_a_decision_on_one_finding_keeps_the_disagreement_that_is_left(copied: bool) -> None:
    """A finding the radiologist ruled out is gone from the revision's findings, which renumbers the rest."""
    ruled_out = _f("f0", "Lateral ventriküller simetrik.")
    previous = _report(f"- {OTHER}", OTHER, citation_map={"F1": "f0", "F2": "f1", "F3": "f2", "F4": "f3"})
    write_conflicts(previous, reading_conflicts(_findings(ruled_out, SYMMETRIC, ASYMMETRIC, SIGNAL)), "tr")
    old = "bazı kesitlerde asimetrik [F3], bazı kesitlerde simetrik [F1, F2]"
    assert old in previous.findings.text and old in previous.impression.text

    answer = _draft(previous.findings.text if copied else f"- {OTHER}", OTHER)
    gateway = LLMGateway(ScriptedProvider(answer), auto_revise=False)
    report = gateway.revise_draft(CASE, _findings(SYMMETRIC, ASYMMETRIC, SIGNAL), previous, "Öneriyi kısalt.")
    assert report.findings.text == f"- {OTHER}\n- {BOTH}"
    assert report.impression.text == f"{OTHER}\n{BOTH}"


@pytest.mark.parametrize("note", ["Öneriyi kısalt.", "Simetri konusunda kararımı verdim."])
def test_a_copied_sentence_goes_when_the_radiologist_settled_the_matter(note: str) -> None:
    """Without the ruled-out finding the numbers move on: the old sentence would cite the brain stem."""
    previous = _generate(f"- {OTHER}", OTHER)
    answer = _report(
        previous.findings.text, f"{BOTH} {OTHER}", citation_map={"F1": "f2", "F2": "f3"}
    )
    gateway = LLMGateway(ScriptedProvider(answer), auto_revise=False)
    report = gateway.revise_draft(CASE, _findings(ASYMMETRIC, SIGNAL), previous, note)
    assert (report.findings.text, report.impression.text) == (f"- {OTHER}", OTHER)


def test_a_copied_sentence_gets_todays_numbers_when_the_note_is_about_it() -> None:
    old = BOTH.replace("[F2]", "[F3]").replace("[F1]", "[F1, F2]")
    gateway = LLMGateway(ScriptedProvider(_draft(f"- {old}", OTHER)), auto_revise=False)
    report = gateway.revise_draft(
        CASE, _findings(SYMMETRIC, ASYMMETRIC, SIGNAL), _draft(f"- {old}", f"{OTHER}\n{old}"), "Simetri cümlesi kalsın."
    )
    assert (report.findings.text, report.impression.text) == (f"- {BOTH}", OTHER)


def test_a_revision_in_the_other_language_keeps_the_disagreement() -> None:
    previous = _generate(f"- {OTHER}", OTHER)
    gateway = LLMGateway(ScriptedProvider(_draft(f"- {BOTH}", "Signal change [F3].")), auto_revise=False)
    report = gateway.revise_draft(
        CASE, _findings(SYMMETRIC, ASYMMETRIC, SIGNAL), previous, "Öneriyi kısalt.", language="en"
    )
    for text in (report.findings.text, report.impression.text):
        assert text.count("was read inconsistently across slices") == 1 and "tutarsız" not in text
