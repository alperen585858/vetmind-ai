"""#484: a safety alert no DICOM check raised is taken out of the AI draft, and the radiologist is told."""

from __future__ import annotations

import pytest

from app.llm.gateway import LLMGateway
from app.llm.grounding import check_grounding
from app.llm.safety_lines import strip_safety_lines
from app.llm.warning_feedback import warning_kind
from app.schemas.report import DraftReport
from tests.test_llm_grounding import _report
from tests.test_llm_self_check import ALIASES, ALL, CASE, FINDINGS, ScriptedProvider

FINDING = f"- Sol lateral ventrikülde belirgin asimetri izlenmektedir [{ALL}]."
IMPRESSION = "Asimetrik ventrikülomegali ile uyumlu olabilir [F1]."
INVENTED = "Güvenlik uyarısı: Klinik öykü, ırk ve yaş bilgisi eksiktir."
ALERT = "DICOM kaydındaki hasta kilosu (60 kg) bildirilen kiloyla uyuşmuyor."


def _draft(findings: str, impression: str = IMPRESSION) -> DraftReport:
    return _report(findings, impression, citation_map=ALIASES)


def _generate(draft: DraftReport, warnings: list[str] | None = None) -> DraftReport:
    findings = FINDINGS.model_copy(update={"warnings": warnings or []})
    return LLMGateway(ScriptedProvider(draft), auto_revise=False).generate_draft(CASE, findings)


def test_an_invented_alert_is_removed_and_the_radiologist_is_told() -> None:
    report = _generate(_draft(f"{INVENTED}\n{FINDING}", f"- {IMPRESSION}\n- {INVENTED}"))
    assert report.findings.text == FINDING
    assert report.impression.text == f"- {IMPRESSION}"
    notes = [w for w in check_grounding(report) if "safety alert" in w]
    assert len(notes) == 2 and all("Klinik öykü, ırk ve yaş bilgisi eksiktir." in w for w in notes)
    assert {warning_kind(w) for w in notes} == {"invented_safety"}


def test_a_real_alert_stays_word_for_word() -> None:
    text = f"Güvenlik uyarısı: {ALERT}\n{FINDING}"
    report = _generate(_draft(text), [f"Güvenlik: {ALERT}"])
    assert report.findings.text == text
    assert report.generation.removed_safety_lines == []


def test_a_finding_in_the_same_line_is_kept() -> None:
    report = _generate(_draft(f"{INVENTED} Sol ventrikül geniştir [{ALL}]."))
    assert report.findings.text == f"Sol ventrikül geniştir [{ALL}]."
    assert report.generation.removed_safety_lines[0].text == "Klinik öykü, ırk ve yaş bilgisi eksiktir."


@pytest.mark.parametrize(
    ("text", "kept"),
    [
        # A bare heading: its own lines go, findings and pertinent negatives after it stay.
        (f"Güvenlik uyarısı:\n- {ALERT}\n- Kanalda daralma izlenmedi.\n{FINDING}", f"- Kanalda daralma izlenmedi.\n{FINDING}"),
        (f"GÜVENLİK UYARISI:\n{ALERT}\n\nBEYİN:\n{FINDING}", f"BEYİN:\n{FINDING}"),
        (f"**Güvenlik uyarısı:** Öykü eksik.\n{FINDING}", FINDING),
        (f"**Güvenlik uyarısı**: Öykü eksik.\n{FINDING}", FINDING),
        (f"Safety alert: weight is missing.\n{FINDING}", FINDING),
        # A negative the model put behind the label is still a reading of the images.
        (f"Güvenlik uyarısı: Öykü eksik. Kanalda daralma izlenmedi.\n{FINDING}", f"Kanalda daralma izlenmedi.\n{FINDING}"),
        # Words about safety that are no alert label are left alone.
        (f"Güvenlik açısından değerlendirme önerilir.\n{FINDING}", f"Güvenlik açısından değerlendirme önerilir.\n{FINDING}"),
    ],
)
def test_only_the_alert_goes(text: str, kept: str) -> None:
    assert strip_safety_lines(text)[0] == kept


def test_a_section_that_held_only_the_alert_is_not_left_blank() -> None:
    report = _generate(_draft(FINDING, INVENTED))
    assert report.impression.text.strip() and "Güvenlik" not in report.impression.text
    assert any("left section(s) empty: impression" in w for w in check_grounding(report))


def test_the_radiologists_own_alert_survives_a_revision() -> None:
    previous = _draft(f"Güvenlik uyarısı: Lezyon/L2 oranı 3,1.\n{FINDING}")
    previous.ai_sections = {"findings": FINDING}
    answer = _draft(previous.findings.text)
    gateway = LLMGateway(ScriptedProvider(answer), auto_revise=False)
    report = gateway.revise_draft(CASE, FINDINGS, previous, "Değerlendirmeyi kısalt.")
    assert report.findings.text == previous.findings.text


def test_an_alert_the_radiologist_asked_for_survives() -> None:
    # Hedged like the suspected finding it cites, so the alert is the only thing a check could object to.
    finding = f"- Sol lateral ventrikülde asimetri şüphesi izlenmektedir [{ALL}]."
    answer = _draft(f"Güvenlik uyarısı: Miyelomalazi riski.\n{finding}")
    provider = ScriptedProvider(answer)
    gateway = LLMGateway(provider)
    report = gateway.revise_draft(CASE, FINDINGS, _draft(finding), "Güvenlik uyarısı ekle: miyelomalazi riski.")
    assert report.findings.text == answer.findings.text
    assert len(provider.requests) == 1  # and the automatic round does not ask the model to drop it


def test_the_alert_of_an_earlier_ai_draft_goes_in_a_revision() -> None:
    previous = _draft(f"{INVENTED}\n{FINDING}")
    previous.ai_sections = {"findings": previous.findings.text}
    gateway = LLMGateway(ScriptedProvider(_draft(previous.findings.text)), auto_revise=False)
    assert gateway.revise_draft(CASE, FINDINGS, previous, "Kısalt.").findings.text == FINDING


def test_the_automatic_round_keeps_what_was_removed_on_record() -> None:
    hedged = f"- Sol lateral ventrikülde asimetri şüphesi izlenmektedir [{ALL}]."
    first = _draft(f"{INVENTED}\n{hedged}", "Kesin tanı: asimetrik ventrikülomegali [F1].")
    report = LLMGateway(ScriptedProvider(first, _draft(hedged))).generate_draft(CASE, FINDINGS)
    assert "auto_revision" in report.generation.pipeline_steps
    assert [r.text for r in report.generation.removed_safety_lines] == ["Klinik öykü, ırk ve yaş bilgisi eksiktir."]
    assert any("safety alert no DICOM header check raised" in w for w in check_grounding(report))


def test_the_radiologists_alert_survives_every_later_revision_until_they_ask_for_its_removal() -> None:
    previous = _draft(f"Güvenlik uyarısı: Lezyon/L2 oranı 3,1.\n{FINDING}")
    previous.ai_sections = {"findings": FINDING}
    text = previous.findings.text
    for _ in range(2):
        gateway = LLMGateway(ScriptedProvider(_draft(text)), auto_revise=False)
        previous = gateway.revise_draft(CASE, FINDINGS, previous, "Kısalt.")
        previous.ai_sections = {"findings": previous.findings.text}  # as attach_pipeline_draft stores it
        assert previous.findings.text == text
    gateway = LLMGateway(ScriptedProvider(_draft(text)), auto_revise=False)
    assert gateway.revise_draft(CASE, FINDINGS, previous, "Güvenlik uyarısını kaldır.").findings.text == FINDING


def test_a_finding_cited_after_its_full_stop_is_kept_whole() -> None:
    text, removed = strip_safety_lines("Güvenlik uyarısı: Öykü eksik. Sol ventrikül geniştir. [F1]")
    assert (text, removed) == ("Sol ventrikül geniştir. [F1]", ["Öykü eksik."])


@pytest.mark.parametrize(
    ("note", "stays"),
    [
        ("Güvenlik uyarısını kaldırma.", True),
        ("Güvenlik uyarısını silme, değerlendirmeyi kısalt.", True),
        ("Do not remove the safety alert.", True),
        ("Please don't delete the safety alert.", True),
        ("Güvenlik uyarısı kalsın, öneri kısmını sil.", True),
        ("Güvenlik uyarısı ekle ve silüet cümlesini düzelt.", True),
        ("Güvenlik uyarısını sil", False),
        ("Kısalt. Güvenlik uyarısını çıkarır mısın?", False),
        ("Shorten it. Remove the safety alert.", False),
    ],
)
def test_only_a_plain_request_takes_the_radiologists_alert_out(note: str, stays: bool) -> None:
    previous = _draft(f"Güvenlik uyarısı: Lezyon/L2 oranı 3,1.\n{FINDING}")
    previous.ai_sections = {"findings": FINDING}
    gateway = LLMGateway(ScriptedProvider(_draft(previous.findings.text)), auto_revise=False)
    text = gateway.revise_draft(CASE, FINDINGS, previous, note).findings.text
    assert text == (previous.findings.text if stays else FINDING)
