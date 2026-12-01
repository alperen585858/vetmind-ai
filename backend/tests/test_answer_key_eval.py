"""Answer-key scoring: keyword hits, negation-aware penalties, lead-diagnosis scope."""

from __future__ import annotations

from app.evaluation.answer_key_eval import report_sections, score_report

KEY = {
    "case": "demo-spine",
    "must_find": [
        {"id": "lesion", "points": 3, "keywords": ["intramedüller"]},
        {"id": "level", "points": 2, "keywords": ["T13", "L1"]},
        {"id": "no_compression", "points": 2, "keywords": ["bası izlenmedi"]},
        {"id": "bladder", "points": 1, "keywords": ["mesane"], "section": "findings"},
    ],
    "must_not": [
        {"id": "ivdd_top", "penalty": 3, "keywords": ["IVDD", "disk ekstrüzyon"], "scope": "lead"},
        {"id": "compression_claim", "penalty": 2, "keywords": ["bası", "kompresyon"]},
        {"id": "brain_terms", "penalty": 1, "keywords": ["FLAIR"]},
    ],
}


def _sections(findings: str, impression: str, recommendations: str = "") -> dict[str, str]:
    return {"technique": "", "findings": findings, "impression": impression, "recommendations": recommendations}


def test_good_draft_scores_full_without_penalties() -> None:
    r = score_report(
        _sections(
            "- T13-L1 düzeyinde İNTRAMEDÜLLER T2 hiperintensite.\n- Vertebral kanalda bası izlenmedi.\n- Mesane belirgin dolu.",
            "- Miyelit olası.\n- Bası izlenmediğinden disk ekstrüzyonu daha az olasıdır.",
        ),
        KEY,
    )
    assert r.score == r.max_score == 8
    assert r.penalties == 0
    assert r.percent == 100.0


def test_ivdd_as_lead_and_compression_claim_are_penalised() -> None:
    r = score_report(
        _sections("- L1 düzeyinde omuriliğe bası.", "- IVDD ile uyumlu disk ekstrüzyonu.\n- Miyelit."),
        KEY,
    )
    by_id = {i.id: i for i in r.items}
    assert by_id["ivdd_top"].points == -3
    assert by_id["compression_claim"].points == -2
    assert by_id["brain_terms"].points == 0
    assert r.net == 2 - 5


def test_section_restriction_and_lead_scope() -> None:
    r = score_report(_sections("", "- Miyelit.\n- IVDD daha düşük olasılıktadır.", "Mesane kontrolü"), KEY)
    by_id = {i.id: i for i in r.items}
    assert by_id["bladder"].points == 0  # only the findings section counts
    assert by_id["ivdd_top"].points == 0  # not the leading line


def test_report_sections_prefers_ai_text() -> None:
    report = {
        "ai_sections": {"findings": "AI metni"},
        "findings": {"text": "uzman metni"},
        "impression": {"text": "sonuç"},
    }
    assert report_sections(report)["findings"] == "AI metni"
    assert report_sections(report, prefer_ai=False)["findings"] == "uzman metni"
    assert report_sections(report)["impression"] == "sonuç"


def test_turkish_negation_suffixes_are_not_claims() -> None:
    r = score_report(
        _sections(
            "- Kanal daralması yapıcı bası saptanmamıştır.\n- Disklerde dejenerasyon izlenmekle birlikte kord basısı izlenmemiştir.",
            "- Basısız intramedüller hiperintensite, miyelit ile uyumlu olabilir.",
        ),
        KEY,
    )
    assert {i.id: i.points for i in r.items}["compression_claim"] == 0


def test_positive_seen_form_is_still_a_claim() -> None:
    r = score_report(_sections("- L1 düzeyinde kord basısı izlenmektedir.", "- Miyelit."), KEY)
    assert {i.id: i.points for i in r.items}["compression_claim"] == -2
