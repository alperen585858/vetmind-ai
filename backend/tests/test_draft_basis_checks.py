"""Statements a draft has no basis for: "normal" for a structure nobody reviewed, raised certainty.

Both were seen in real model drafts of synthetic spine and brain cases (2026-12-22)."""

from __future__ import annotations

import pytest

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
])
def test_text_without_empty_labels_is_unchanged(text: str) -> None:
    assert drop_empty_labels(text) == text


def test_differential_named_diagnosis_is_kept() -> None:
    items = parse_differentials_payload({"differentials": [{"diagnosis": "Meninjiom", "likelihood": "high", "citations": ["F1"]}]})
    assert [d.name for d in items] == ["Meninjiom"]
