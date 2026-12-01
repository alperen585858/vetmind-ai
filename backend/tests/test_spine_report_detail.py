"""Expert-level detail for spine MR drafts: full checklist, merged per-series notes, scoped negatives."""

from __future__ import annotations

from app.imaging.systematic_checklist import checklist_for, merge_systematic_review
from app.llm.grounding import needs_no_citation
from app.schemas.findings import SystematicReviewItem


def test_thoracolumbar_checklist_covers_expert_report_structures() -> None:
    items = " | ".join(checklist_for("THORACOLUMBAR")).lower()
    for word in ("seviye sayımı", "disk düzeyleri", "foramen", "bos halkası", "meninks", "kauda ekina",
                 "kontrast", "kemik iliği", "aort", "idrar kesesi", "siringomiyeli"):
        assert word in items, word
    assert "kraniyoservikal" in " ".join(checklist_for("CERVICAL")).lower()


def test_same_verdict_notes_from_two_series_are_kept() -> None:
    region = "Omurilik (çap, T2/STIR sinyali, uzanım düzeyleri)"
    a = SystematicReviewItem(region=region, status="abnormality_suspected", note="Sagittal T2: T12–L5 hiperintensite")
    b = SystematicReviewItem(region=region, status="abnormality_suspected", note="Transvers T2: kesitin çoğunda")
    merged = merge_systematic_review([[a], [b], [a]], region="THORACOLUMBAR")
    cord = next(m for m in merged if m.region == region)
    assert cord.note == "Sagittal T2: T12–L5 hiperintensite | Transvers T2: kesitin çoğunda"


def test_higher_verdict_still_wins() -> None:
    region = "Meninksler"
    a = SystematicReviewItem(region=region, status="no_abnormality_seen", note="olağan")
    b = SystematicReviewItem(region=region, status="abnormality_suspected", note="kalınlaşma")
    merged = merge_systematic_review([[a], [b]])
    assert merged[0].status == "abnormality_suspected" and merged[0].note == "kalınlaşma"


def test_turkish_scoped_negatives_need_no_citation() -> None:
    for text in (
        "T2–T3 ve T3–T4: olağan; vertebral kanala taşma izlenmemiştir.",
        "Epidural alanda kitle saptanmamaktadır.",
        "Kontrast sonrası tutulum: değerlendirilememiştir.",
        "Disk aralıklarının yükseklikleri korunmuştur.",
    ):
        assert needs_no_citation(text), text
    assert not needs_no_citation("T12–L5 arasında omurilik içinde T2 sinyal artışı izlenmektedir.")
