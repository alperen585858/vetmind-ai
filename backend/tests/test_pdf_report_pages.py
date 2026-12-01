"""Approved-report PDF: page numbers, running header, report type and closing line."""

from __future__ import annotations

from io import BytesIO

import pypdf

from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, Modality, Species
from app.services.pdf_report import CLOSING_TR, build_approved_report_pdf, report_type_label
from tests.test_pdf_report_quality import _draft


def _case() -> CaseRecord:
    return CaseRecord(
        case_id="case-pages-1",
        patient_name="Mia",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.THORACOLUMBAR,
    )


def _pages(pdf: bytes) -> list[str]:
    return [" ".join((p.extract_text() or "").split()) for p in pypdf.PdfReader(BytesIO(pdf)).pages]


def test_report_type_label() -> None:
    assert report_type_label(1) == "Kesin Rapor"
    assert report_type_label(3) == "Ek Rapor (sürüm 3)"


def test_every_page_numbered_and_later_pages_carry_header() -> None:
    long_findings = "\n\n".join(f"Bulgu paragrafı {i}: " + "omurilik sinyali olağan. " * 12 for i in range(40))
    pages = _pages(build_approved_report_pdf(_case(), _draft(findings={"text": long_findings})))
    assert len(pages) >= 2
    for no, text in enumerate(pages, 1):
        assert f"Sayfa {no} / {len(pages)}" in text
        assert "VRM Görüntüleme" in text
    assert "Rapor No: VMR-PAGES-1" in pages[1]
    joined = " ".join(pages)
    assert " ".join(CLOSING_TR.split()) in joined
    assert "Kesin Rapor" in joined


def test_addendum_is_labelled() -> None:
    joined = " ".join(_pages(build_approved_report_pdf(_case(), _draft(version=2))))
    assert "Ek Rapor (sürüm 2)" in joined


def _level_map(**kw):  # noqa: ANN003, ANN202
    from app.schemas.report import ReportFigureSpec

    return ReportFigureSpec.model_validate(
        {"figure_id": "levelmap", "kind": "level_map", "items": [{"sop_instance_uid": "1.2"}], **kw}
    )


def test_field_of_view_line_needs_both_limits() -> None:
    from app.services.pdf_report import field_of_view_line

    assert field_of_view_line(_draft(figure_specs=[_level_map(field_cranial="T2")])) == ""
    assert field_of_view_line(_draft(figure_specs=[_level_map(field_cranial="T2", field_caudal="Cd3")])) == (
        "Görüntü alanının sınırları kranialde T2, kaudalde Cd3 düzeyidir."
    )


def test_pdf_prints_field_of_view_and_report_types() -> None:
    draft = _draft(figure_specs=[_level_map(field_cranial="T2", field_caudal="L7")])
    joined = " ".join(_pages(build_approved_report_pdf(_case(), draft)))
    assert "Görüntü alanının sınırları kranialde T2, kaudalde L7 düzeyidir." in joined
    for name in ("Kesin Rapor:", "Ek Rapor:", "Konsültasyon:"):
        assert name in joined
