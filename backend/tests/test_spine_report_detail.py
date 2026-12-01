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


def _coverage(analyzed: list[bool], failed: int):
    from app.schemas.analysis_coverage import AnalysisCoverage, SeriesCoverage

    series = [
        SeriesCoverage(series_instance_uid=f"1.{i}", series_description=f"Seri {i}", is_localizer=False,
                       frames_detected=9, frames_planned=9, frames_decoded=9,
                       frames_visually_analyzed=9 if ok else 0, analyzed=ok)
        for i, ok in enumerate(analyzed)
    ]
    return AnalysisCoverage(
        dicom_files_total=9 * len(series), series_total=len(series), series_analyzed=sum(analyzed),
        frames_detected=9 * len(series), frames_detected_non_localizer=9 * len(series),
        frames_visually_analyzed=9 * sum(analyzed), batches_total=len(series), batches_failed=failed,
        batches_succeeded=len(series) - failed, series=series,
    )


def test_incomplete_analysis_becomes_a_safety_note() -> None:
    from app.imaging.analysis_limitations import SAFETY_PREFIX, incomplete_analysis_note

    note = incomplete_analysis_note(_coverage([True, False, False], failed=2))
    assert note is not None and note.startswith(SAFETY_PREFIX)
    assert "3 serinin 1'i" in note and "27 kesitin 9'i" in note and "2 parti" in note
    assert "Seri 1, Seri 2" in note and "dışlamaz" in note
    assert incomplete_analysis_note(_coverage([True, True], failed=0)) is None


def test_prompt_forbids_citing_findings_for_negatives() -> None:
    from app.llm.prompts import build_system_prompt

    text = build_system_prompt("tr")
    assert "never cite a finding [F#] for a sentence it does not describe" in text
    assert "cannot be answered until every series is reviewed" in text
