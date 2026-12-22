"""PDF layout mirrors ApprovedReport page (sections + rapor görselleri)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from app.schemas.case import CaseRecord, CriticalFinding
from app.schemas.enums import AnatomicalRegion, ExpertReviewStatus, Modality, ReportStatus, Species
from app.schemas.findings import EVIDENCE_DISCLAIMER
from app.schemas.rag import RagPassage
from app.schemas.report import DraftReport, GenerationMetadata, ReportEvidenceFigure, ReportSection
from app.services.pdf_report import (
    _approver_display,
    _citation_legend_lines,
    _fmt_dt,
    _patient_line,
    _species_label,
    build_approved_report_pdf,
)


def _draft(**kwargs) -> DraftReport:
    base = dict(
        report_id="rpt-1",
        case_id="case-pdf-1",
        status=ReportStatus.APPROVED,
        version=1,
        generation=GenerationMetadata(
            provider_id="test",
            model_id="test",
            model_version="0",
            prompt_version="v1",
        ),
        technique=ReportSection(text="Teknik not."),
        findings=ReportSection(text="Şüpheli bulgu [F1]."),
        impression=ReportSection(text="Yorum [F1, S1]."),
        recommendations=ReportSection(text="Öneri."),
        citation_map={"F1": "finding-abc", "S1": "src-1"},
        rag_citations=[
            RagPassage(
                source_id="src-1",
                title="Demo Kaynak",
                section="Bölüm A",
                passage="pasaj",
                score=0.9,
            )
        ],
        expert_review_status=ExpertReviewStatus.APPROVED,
        reviewed_by="expert-demo",
        clinically_validated=False,
        updated_at=datetime.now(timezone.utc),
    )
    base.update(kwargs)
    return DraftReport(**base)


def test_species_and_missing_breed_labels() -> None:
    case = CaseRecord(
        case_id="case-pdf-1",
        patient_name="Pamuk",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
        breed=None,
    )
    assert _species_label(case) == "Köpek"
    assert _patient_line(case) == "Pamuk"
    case2 = case.model_copy(update={"breed": "Golden"})
    assert _patient_line(case2) == "Pamuk · Golden"


def test_demo_approver_label() -> None:
    assert "demo" in _approver_display("expert-demo", clinically_validated=False).lower()
    assert "klinik onay değil" in _approver_display("expert-demo", clinically_validated=False)
    assert _approver_display("Dr. Ada", clinically_validated=True) == "Dr. Ada"


def test_citation_legend_lists_used_aliases() -> None:
    lines = _citation_legend_lines(_draft())
    assert any(line.startswith("F1") for line in lines)
    assert any("Demo Kaynak" in line for line in lines)


def test_times_are_shown_in_clinic_time() -> None:
    assert _fmt_dt(datetime(2026, 12, 21, 11, 8, tzinfo=timezone.utc)) == "21.12.2026 14:08"
    assert _fmt_dt(datetime(2026, 12, 21, 22, 30, tzinfo=timezone.utc)) == "22.12.2026 01:30"
    # A stored value without a zone is UTC; one with another zone is converted.
    assert _fmt_dt(datetime(2026, 12, 21, 11, 8)) == "21.12.2026 14:08"
    assert _fmt_dt(datetime(2026, 12, 21, 14, 8, tzinfo=timezone(timedelta(hours=3)))) == "21.12.2026 14:08"
    assert _fmt_dt(None) == "—"


def test_pdf_without_figures_has_no_empty_figure_block(monkeypatch) -> None:
    seen: list[str] = []
    real_paragraph = __import__("reportlab.platypus", fromlist=["Paragraph"]).Paragraph

    def _capture(text, style, *args, **kwargs):
        seen.append(str(text))
        return real_paragraph(text, style, *args, **kwargs)

    monkeypatch.setattr("app.services.pdf_report.Paragraph", _capture)
    monkeypatch.setattr("app.services.pdf_report._resolve_font", lambda: "Helvetica")
    case = CaseRecord(
        case_id="case-pdf-1",
        patient_name="Pamuk",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
    )
    assert build_approved_report_pdf(case, _draft()).startswith(b"%PDF")
    blob = "\n".join(seen)
    assert "Rapor görselleri" not in blob
    assert "workspace" not in blob


def test_pdf_matches_approved_report_page(monkeypatch) -> None:
    # Capture Paragraph text (custom TTF embeds glyphs so PDF bytes are not greppable).
    seen: list[str] = []
    real_paragraph = __import__("reportlab.platypus", fromlist=["Paragraph"]).Paragraph

    def _capture(text, style, *args, **kwargs):
        seen.append(str(text))
        return real_paragraph(text, style, *args, **kwargs)

    monkeypatch.setattr("app.services.pdf_report.Paragraph", _capture)
    monkeypatch.setattr("app.services.pdf_report._resolve_font", lambda: "Helvetica")
    case = CaseRecord(
        case_id="case-pdf-1",
        patient_name="Pamuk",
        species=Species.FELINE,
        modality=Modality.XR,
        anatomical_region=AnatomicalRegion.THORAX,
        breed="Tekir",
        referring_clinic="Demo Klinik",
    )
    draft = _draft(
        evidence_figures=[
            ReportEvidenceFigure(
                finding_id="f1",
                evidence_id="ev1",
                origin="ai_proposed",
                overlay_ref="_report_evidence/case-pdf-1/v1/ev1/overlay.png",
                overlay_content_sha256="abc",
                caption="f1: demo",
                disclaimer=EVIDENCE_DISCLAIMER,
            )
        ]
    )
    pdf = build_approved_report_pdf(case, draft)
    assert pdf.startswith(b"%PDF")
    blob = "\n".join(seen)
    assert "Veteriner Radyoloji Değerlendirme Raporu" in blob
    assert "TEKNİK" in blob
    assert "BULGULAR" in blob
    assert "Rapor görselleri" in blob
    assert "SAYIN MESLEKTAŞIM" in blob
    assert "RÖNTGEN İNCELEMESİNDE:" in blob
    assert "Demo Klinik" in blob
    assert "Kedi" in blob
    assert "nihai klinik sorumluluk" in blob
    assert "expert-demo" in blob
    # PDF-only blocks removed for screen parity
    assert "Analiz kapsamı" not in blob
    assert "Atıf açıklaması" not in blob
    assert "Görüntü kanıtı" not in blob
    # The printed letter has no legend for [F1] / [S1], so the markers are left out
    assert "[F1" not in blob and "S1]" not in blob
    assert "Şüpheli bulgu." in blob
    assert "Teknik not." in blob


def test_pdf_skips_empty_sections(monkeypatch) -> None:
    seen: list[str] = []
    real_paragraph = __import__("reportlab.platypus", fromlist=["Paragraph"]).Paragraph

    def _capture(text, style, *args, **kwargs):
        seen.append(str(text))
        return real_paragraph(text, style, *args, **kwargs)

    monkeypatch.setattr("app.services.pdf_report.Paragraph", _capture)
    monkeypatch.setattr("app.services.pdf_report._resolve_font", lambda: "Helvetica")
    case = CaseRecord(
        case_id="case-pdf-2",
        patient_name="Pax",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
    )
    draft = _draft(recommendations=ReportSection(text="   "))
    build_approved_report_pdf(case, draft)
    blob = "\n".join(seen)
    assert "ÖNERİLER" not in blob
    assert "BULGULAR" in blob


def test_pdf_includes_comparison_only_when_present(monkeypatch) -> None:
    """Issue #108: the prior-study comparison prints after the findings, before the conclusion (TRD guide)."""
    from app.schemas.report import ReportComparison

    seen: list[str] = []
    real_paragraph = __import__("reportlab.platypus", fromlist=["Paragraph"]).Paragraph

    def _capture(text, style, *args, **kwargs):
        seen.append(str(text))
        return real_paragraph(text, style, *args, **kwargs)

    monkeypatch.setattr("app.services.pdf_report.Paragraph", _capture)
    monkeypatch.setattr("app.services.pdf_report._resolve_font", lambda: "Helvetica")
    case = CaseRecord(
        case_id="case-pdf-3",
        patient_name="Pax",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
    )
    build_approved_report_pdf(case, _draft())
    assert "ÖNCEKİ TETKİKE GÖRE DEĞİŞİM" not in seen

    seen.clear()
    comparison = ReportComparison(prior_case_id="case-old", text="Devam eden bulgu [P1].", citation_map={"P1": "case-old"})
    build_approved_report_pdf(case, _draft(comparison=comparison))
    titles = [s for s in seen if s in ("SONUÇ / YORUM", "ÖNCEKİ TETKİKE GÖRE DEĞİŞİM", "ÖNERİLER")]
    assert titles == ["ÖNCEKİ TETKİKE GÖRE DEĞİŞİM", "SONUÇ / YORUM", "ÖNERİLER"]
    assert seen.index("KLİNİK BİLGİ") < seen.index("BULGULAR")
    # Citation marks have no legend in the PDF, so [P1] is dropped like [F1].
    assert any("Devam eden bulgu." in s for s in seen)
    assert not any("[P1]" in s for s in seen)


def _urgent_case(**urgent) -> CaseRecord:
    return CaseRecord(
        case_id="case-pdf-1",
        patient_name="Pamuk",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
        critical_finding=CriticalFinding(
            note="Acil cerrahi değerlendirme gerekir.",
            flagged_by="expert-demo",
            flagged_at=datetime(2026, 12, 20, 9, 0, tzinfo=timezone.utc),
            report_version=1,
            **urgent,
        ),
    )


def _pdf_text(monkeypatch, case: CaseRecord, draft: DraftReport, **kwargs) -> str:
    seen: list[str] = []
    real_paragraph = __import__("reportlab.platypus", fromlist=["Paragraph"]).Paragraph

    def _capture(text, style, *args, **kw):
        seen.append(str(text))
        return real_paragraph(text, style, *args, **kw)

    monkeypatch.setattr("app.services.pdf_report.Paragraph", _capture)
    assert build_approved_report_pdf(case, draft, **kwargs).startswith(b"%PDF")
    return "\n".join(seen)


def test_urgent_result_is_noted_under_the_report_without_claiming_delivery(monkeypatch) -> None:
    text = _pdf_text(monkeypatch, _urgent_case(), _draft())
    assert "Acil cerrahi değerlendirme gerekir." in text and "20.12.2026" in text
    assert "onay kayıtlı değil" in text and "bildirildi" not in text
    assert text.index("Onaylayan uzman") < text.index("Acil bildirim")
    read = _urgent_case(acknowledged_by="vet", acknowledged_at=datetime(2026, 12, 21, 9, 0, tzinfo=timezone.utc))
    text = _pdf_text(monkeypatch, read, _draft())
    assert "21.12.2026" in text
    assert "hekim" not in text.split("Acil bildirim")[1].split("\n")[0]  # an owner or admin can confirm too


def test_an_addendum_carries_the_urgent_note_and_the_preview_does_not(monkeypatch) -> None:
    text = _pdf_text(monkeypatch, _urgent_case(), _draft(version=2))
    assert "Acil cerrahi değerlendirme gerekir." in text and "(rapor sürümü 1)" in text
    assert "Acil bildirim" not in _pdf_text(monkeypatch, _urgent_case(), _draft(), preview=True)
