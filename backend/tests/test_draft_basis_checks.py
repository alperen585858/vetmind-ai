"""Statements a draft has no basis for: "normal" for a structure nobody reviewed, raised certainty.

Both were seen in real model drafts of synthetic spine and brain cases (2026-12-22)."""

from __future__ import annotations

import pytest

from app.imaging.systematic_checklist import checklist_for
from app.llm.consistency import certainty_upgrades, check_consistency, unsupported_normals
from app.llm.self_check import draft_issues
from app.llm.structured_output import drop_empty_labels, parse_differentials_payload
from app.llm.warning_feedback import warning_kind
from app.schemas.findings import SystematicReviewItem
from tests.test_llm_grounding import _report
from tests.test_llm_self_check import ALIASES, FINDINGS


def _findings(*review: tuple[str, str], status: str = "possible"):
    return FINDINGS.model_copy(update={
        "systematic_review": [SystematicReviewItem(region=r, status=s) for r, s in review],
        "findings": [f.model_copy(update={"finding_status": status}) for f in FINDINGS.findings],
    })


def _draft(findings: str, impression: str = "Klinikle birlikte değerlendirilmelidir."):
    return _report(findings, impression, citation_map=ALIASES)


@pytest.mark.parametrize("sentence", [
    "Aort ve büyük damarlar: İncelenen alanda olağandır.",
    "Kemik iliği sinyali: İncelenen kesitlerde olağandır.",
    "Eklem çıkıntıları: İncelenen alanda eklem patolojisi bildirilmemiştir [F1].",
    "Bone marrow signal is unremarkable.",
])
def test_normal_statement_about_an_unreviewed_structure_is_flagged(sentence: str) -> None:
    review = _findings(("Paraspinal kaslar ve deri altı", "no_abnormality_seen"))
    report = _draft(sentence)
    assert [s for _, s in unsupported_normals(report, review)] == [sentence]
    assert "unsupported_normal" in {i.kind for i in draft_issues(report, review)}
    assert "unsupported_normal" in {warning_kind(w) for w in check_consistency(report, review)}


@pytest.mark.parametrize("status", ["not_in_view", "not_assessable"])
def test_a_structure_that_was_not_assessed_is_no_basis(status: str) -> None:
    review = _findings(("Kemik iliği sinyali", status))
    assert unsupported_normals(_draft("Kemik iliği sinyali olağandır."), review)


@pytest.mark.parametrize("sentence", [
    "Paraspinal kaslarda anormallik izlenmemiştir.",
    "Kemik iliği sinyali değerlendirilememiştir.",
    "Kemik iliği sinyali olağan değildir [F1].",
    "Aort incelenen alanda yer almamaktadır.",
    "Kemik iliğinde sinyal artışı şüphesi izlenmektedir [F1].",
])
def test_reviewed_unassessed_and_abnormal_statements_pass(sentence: str) -> None:
    review = _findings(("Paraspinal kaslar ve deri altı", "no_abnormality_seen"))
    assert unsupported_normals(_draft(sentence), review) == []


@pytest.mark.parametrize(("sentence", "flagged"), [
    ("Lezyona sekonder orta hat şifti mevcuttur [F1].", True),
    ("T12-T13 düzeyinde bası saptanmıştır [F1].", True),
    ("Orta hat şifti olasıdır [F1].", False),
    ("Kitle şüphesi mevcuttur [F1].", False),
    ("Nöbet öyküsü mevcuttur.", False),
    ("Lezyon izlenmektedir [F1].", True),
    ("Lezyon saptanmaktadır [F1].", True),
    ("Lezyon mevcut [F1].", True),
    ("Kitle bulunmaktadır [F1].", True),
    ("A mass is seen [F1].", True),
    ("Belirgin ödem mevcuttur ve meninjiom ile uyumlu olabilir [F1].", True),
    ("Kitle şüphesi izlenmektedir ve meninjiom ile uyumlu olabilir [F1].", False),
    ("Mevcut kesitlerde kitle şüphesi vardır [F1].", False),
    ("Kitle ile uyumlu görünüm mevcuttur [F1].", False),
    ("Kitle lehine görünüm izlenmektedir [F1].", False),
    ("Öyküyle uyumlu olarak T12-L1 basısı saptanmıştır [F1].", True),
])
def test_uncertain_finding_stated_as_fact(sentence: str, flagged: bool) -> None:
    report = _draft("Bulgu şüphesi [F1].", sentence)
    assert bool(certainty_upgrades(report, _findings())) is flagged
    assert ("certainty" in {i.kind for i in draft_issues(report, _findings())}) is flagged


def test_scanner_detail_is_sent_back_with_any_prompt_version() -> None:
    report = _draft("Bulgu şüphesi [F1].")
    report.technique.text = "1.5 Tesla MR cihazı ile T2A ve T1A sekanslar elde olunmuştur."
    assert "technical_detail" in {i.kind for i in draft_issues(report, _findings())}
    report.technique.text = "Köpek, beyin MR; sagittal T2A, kontrast sonrası T1A."
    assert "technical_detail" not in {i.kind for i in draft_issues(report, _findings())}


def test_labels_without_content_are_dropped() -> None:
    text = (
        "OMURGA VE DİSKLER:\n"
        "Hizalanma: / Omur gövdeleri: Anormallik izlenmemiştir. / Eklem çıkıntıları: / Disk aralıkları: T12-T13 daralmıştır [F1].\n"
        "OMURGA DIŞI YAPILAR:\n"
        "Aort: / Kemik iliği:"
    )
    assert drop_empty_labels(text) == (
        "OMURGA VE DİSKLER:\nOmur gövdeleri: Anormallik izlenmemiştir.\nDisk aralıkları: T12-T13 daralmıştır [F1]."
    )


@pytest.mark.parametrize("text", [
    "Güvenlik uyarısı:\nGörüntü analizi eksik.",
    "Omurilik:\nT12-L1 düzeyinde sinyal artışı [F1].",
    "Sinir kökleri (sağ / sol): anormallik izlenmemiştir.",
    "OMURİLİK:\nOmurilik: olağan.",
    "Disk düzeyleri T11-T12 / T12-L1:\nDisk materyali şüphesi [F1].",
    "Sinir kökleri (sağ / sol):\nAnormallik izlenmemiştir.",
    "Ventral ekstradural disk materyali T12-T13 / sol ventrolateral yerleşimli:\n5 mm [F1].",
    "- Lezyon miyelit / intramedüller neoplazi açısından değerlendirilmelidir:\n  BOS analizi",
    "AYIRICI TANI:\nMİYELİT:\nOlası [F1].",
    "T12-L1:\nL1-L2:\nDisk materyali şüphesi [F1].",
])
def test_text_without_empty_labels_is_unchanged(text: str) -> None:
    assert drop_empty_labels(text) == text


def test_differential_named_diagnosis_is_kept() -> None:
    items = parse_differentials_payload({"differentials": [{"diagnosis": "Meninjiom", "likelihood": "high", "citations": ["F1"]}]})
    assert [d.name for d in items] == ["Meninjiom"]


def test_the_last_label_keeps_the_text_on_the_next_line() -> None:
    assert drop_empty_labels("Hizalanma: / Disk aralıkları:\nT12-T13 daralmıştır [F1].") == (
        "Disk aralıkları:\nT12-T13 daralmıştır [F1]."
    )


CHECKLIST = [(r, line) for r in ("BRAIN", "CERVICAL", "THORACOLUMBAR", "THORAX") for line in checklist_for(r)]


@pytest.mark.parametrize(("region", "line"), CHECKLIST)
def test_every_checklist_structure_is_known_to_the_check(region: str, line: str) -> None:
    sentence = f"{line.split('(')[0].strip()}: olağandır."
    bare = _findings().model_copy(update={"findings": []})
    assert unsupported_normals(_draft(sentence), bare), "add this structure to _REVIEWABLE"
    reviewed = bare.model_copy(
        update={"systematic_review": [SystematicReviewItem(region=line, status="no_abnormality_seen")]}
    )
    assert unsupported_normals(_draft(sentence), reviewed) == []


@pytest.mark.parametrize("sentence", [
    "Omurilik olağandır.",
    "T10-T11 ve T11-T12: olağan; vertebral kanala taşma ve omurilik basısı izlenmemiştir.",
    "Vertebral kanalda daralma izlenmemiştir.",
    "Orta hat şifti izlenmemiştir.",
    "Disk aralıkları doğaldır.",
    "Omur cisimlerinde patoloji yoktur.",
    "Foramenler açıktır.",
])
def test_core_normal_statements_need_a_basis(sentence: str) -> None:
    assert unsupported_normals(_draft(sentence), _findings().model_copy(update={"findings": []}))


def test_a_full_review_supports_the_usual_negatives() -> None:
    review = _findings(*[(line, "no_abnormality_seen") for line in checklist_for("THORACOLUMBAR")])
    text = (
        "İncelenen kesitlerde omur gövdeleri ve paraspinal kaslarda anormallik izlenmemiştir.\n"
        "T10-T11: olağan; omurilik basısı izlenmemiştir.\nMeninkslerde kontrast tutulumu izlenmemiştir."
    )
    assert unsupported_normals(_draft(text), review) == []


def test_advice_before_a_semicolon_is_not_a_normal_statement() -> None:
    review = _findings(("Omurilik (çap)", "no_abnormality_seen"))
    text = "Kontrast tutulumunun değerlendirilmesi için kontrastlı seriler gereklidir; bası izlenmemiştir."
    assert unsupported_normals(_draft(text), review) == []


@pytest.mark.parametrize("sentence", [
    "Omurilik sinyali normal değildir [F1].",
    "Kemik iliği sinyali normal dışıdır [F1].",
    "The spinal cord is not normal [F1].",
    "The spinal cord is no longer normal [F1].",
    "Orta hat yapıları normal konumundan sağa yer değiştirmiştir [F1].",
    "Orta hat yapıları olağan konumundan sağa yer değiştirmiştir [F1].",
    "Lezyonun normal omurilik dokusundan ayrımı güçtür [F1].",
    "The abnormal signal extends beyond the normal margins of the spinal cord [F1].",
    "Omurilik sinyali normal sınırların dışındadır [F1].",
    "Omurilik normal sınırlarda değildir [F1].",
    "Omurilikte normal sinyal izlenmemiştir [F1].",
    "Omurilik normal ve simetrik değildir [F1].",
    "No normal disc signal is seen [F1].",
    "Bu düzeyde BOS halkası izlenmemiştir [F1].",
    "Normal ve anormal omurilik dokusu arasında sınır belirsizdir [F1].",
    "Ventriküller olağandan geniştir [F1].",
    "Omurilik normal sinyalini kaybetmiştir [F1].",
    "The ventricles are larger than normal [F1].",
    "The spinal cord is displaced from its normal position [F1].",
    "Omurilik çevresinde BOS sinyali net olarak izlenmemektedir [F1].",
    "Spinal cord does not have a normal signal [F1].",
    "The spinal cord doesn't appear normal [F1].",
    "Loss of normal signal in the spinal cord [F1].",
    "The normal cord signal is lost [F1].",
    "Normal epidural yağ sinyali silinmiştir [F1].",
    "Kalp hastalığı öyküsü bildirilmemiştir.",
    "Öyküde kalp hastalığı bildirilmemiştir.",
])
def test_abnormal_and_history_statements_are_never_read_as_normal(sentence: str) -> None:
    bare = _findings().model_copy(update={"findings": []})
    assert unsupported_normals(_draft(sentence), bare) == []


@pytest.mark.parametrize("sentence", [
    "Omurilik normaldir.",
    "Omurilik: normal.",
    "Omurilik normal sinyaldedir.",
    "Omurilik normal sınırlardadır.",
    "Omurilik kalınlığı normal izlenmektedir.",
    "Omurilikte normal dışı sinyal izlenmemiştir.",
    "Subaraknoid aralıkta daralma izlenmemiştir.",
    "Omurilik normal olarak değerlendirilmiştir.",
    "Omurilik normal görünümde olup sinyal artışı izlenmemiştir.",
    "Omurilik olağan görünümde olup patoloji saptanmamıştır.",
    "Kemik iliği sinyali normal olup lezyon izlenmemiştir.",
    "Vertebral kanal korunmuş olup bası izlenmemiştir.",
    "Omurilik normal çaptadır.",
    "Omurilik normal yapıdadır.",
    "Omurilik normal görünüyor.",
    "Omurilik tamamen normal görünümlü.",
    "Kemik iliği normal yoğunluktadır.",
    "Aort normal kalibrededir.",
    "Omurilik: olağan görünüm.",
    "Normal spinal cord signal.",
    "Spinal cord: normal signal.",
    "The discs are of normal height.",
    "The spinal cord has normal signal.",
    "The spinal cord is normal.",
    "The spinal cord is within normal limits.",
    "No disc abnormality is seen.",
    "Vertebralar olağandır.",
    "Omurga olağandır.",
    "Spinal kord olağandır.",
    "Medulla spinalis olağandır.",
    "Kemik yapılar olağandır.",
])
def test_normal_wordings_and_synonyms_need_a_basis(sentence: str) -> None:
    bare = _findings().model_copy(update={"findings": []})
    assert unsupported_normals(_draft(sentence), bare)
    review = _findings(*[(line, "no_abnormality_seen") for line in checklist_for("THORACOLUMBAR")])
    assert unsupported_normals(_draft(sentence), review) == []
