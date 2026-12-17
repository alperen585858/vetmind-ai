"""What the approved report prints around a figure: whose mark it is, in Turkish, without internal ids."""

from __future__ import annotations

from datetime import datetime, timezone

import numpy as np
import pytest

from app.imaging.evidence_renderer import annotate_figure
from app.imaging.report_figures import figure_font
from app.models.evidence_store import EvidenceArtifactStore
from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, ExpertReviewStatus, Modality, ReportStatus, Species
from app.schemas.findings import EvidenceReference, Finding, StructuredFindings
from app.schemas.report import DraftReport, GenerationMetadata, ReportEvidenceFigure, ReportSection
from app.services.pdf_report import build_approved_report_pdf
from app.services.report_evidence_snapshot import append_evidence_figures, freeze_evidence_into_report

LOCATION = "beyin / olfaktör bulbus bölgesi"


def _case() -> CaseRecord:
    return CaseRecord(
        case_id="case-fig-1",
        patient_name="Fındık",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
    )


def _draft(**kwargs) -> DraftReport:
    base = dict(
        report_id="rpt-1",
        case_id="case-fig-1",
        status=ReportStatus.APPROVED,
        version=1,
        generation=GenerationMetadata(provider_id="t", model_id="t", model_version="0", prompt_version="v1"),
        technique=ReportSection(text="Teknik."),
        findings=ReportSection(text="Bulgu."),
        impression=ReportSection(text="Yorum."),
        recommendations=ReportSection(text="Öneri."),
        expert_review_status=ExpertReviewStatus.APPROVED,
        reviewed_by="expert@demo.local",
        updated_at=datetime.now(timezone.utc),
    )
    return DraftReport(**{**base, **kwargs})


def _figure(tmp_path, origin: str, description: str, *, late: bool = False) -> ReportEvidenceFigure:
    store = EvidenceArtifactStore(tmp_path)
    art = store.write_bytes("case-fig-1", "ev1", filename="overlay.png", data=b"png", working=True)
    findings = StructuredFindings(
        case_id="case-fig-1",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
        source_model_id="m",
        source_model_version="1",
        execution_status="success",
        findings=[
            Finding(
                finding_id="case-fig-1-f-brain-01",
                finding_code="MASS",
                description="Şüpheli kitle etkisi.",
                finding_status="suspected",
                source_model="m",
                anatomical_location=LOCATION,
                evidence_references=[
                    EvidenceReference(
                        evidence_id="ev1",
                        description=description,
                        origin=origin,
                        review_status="accepted",
                        include_in_report=True,
                        overlay_ref=art.relative_path,
                    )
                ],
            )
        ],
    )
    if late:
        draft = append_evidence_figures(_case(), _draft(), store=store, evidence_ids=["ev1"], findings=findings)
    else:
        draft = freeze_evidence_into_report(_case(), _draft(), store=store, findings=findings)
    return draft.evidence_figures[0]


@pytest.mark.parametrize("late", [False, True])
def test_radiologist_mark_is_never_called_an_ai_mark(tmp_path, late: bool) -> None:
    fig = _figure(tmp_path, "vet_manual", "Radiologist manual mark", late=late)
    text = f"{fig.caption} {fig.disclaimer}"
    assert "Radyoloğun işaretlediği" in fig.disclaimer
    assert "AI" not in text and "yapay zek" not in text.lower()
    assert "case-" not in text and "Radiologist" not in text
    assert fig.caption == "Beyin / olfaktör bulbus bölgesi"


@pytest.mark.parametrize("late", [False, True])
def test_accepted_ai_mark_says_so(tmp_path, late: bool) -> None:
    fig = _figure(tmp_path, "ai_proposed", "T2A transvers seri ipucu.", late=late)
    assert "Yapay zekânın önerdiği, radyoloğun kabul ettiği" in fig.disclaimer
    assert "tanı değildir" in fig.disclaimer
    assert fig.caption == "Beyin / olfaktör bulbus bölgesi · T2A transvers seri ipucu."


def _label_pixels(width: int, label: str) -> np.ndarray:
    rgb = np.zeros((width, width, 3), dtype=np.uint8)
    return annotate_figure(rgb, label=label, anchor=(width // 3, width // 2)).any(axis=2)


@pytest.mark.parametrize("width", [128, 256, 512])
def test_long_label_stays_inside_the_image(width: int) -> None:
    painted = _label_pixels(width, LOCATION)
    assert painted.any()
    assert not painted[:, 0].any() and not painted[:, -1].any()


def test_label_font_has_turkish_letters() -> None:
    font = figure_font(24)
    missing = bytes(font.getmask("￿"))
    for letter in "ğüşıöçĞÜŞİÖÇ":
        assert bytes(font.getmask(letter)) != missing, letter


def test_pdf_prints_the_approver_name_not_the_account(monkeypatch) -> None:
    seen: list[str] = []
    real = __import__("reportlab.platypus", fromlist=["Paragraph"]).Paragraph
    monkeypatch.setattr(
        "app.services.pdf_report.Paragraph", lambda text, *a, **k: (seen.append(str(text)), real(text, *a, **k))[1]
    )
    build_approved_report_pdf(_case(), _draft(), approver_name="Prof. Dr. Ahmet Demir")
    assert sum("Prof. Dr. Ahmet Demir" in s for s in seen) == 3
    assert not any("expert@demo.local" in s for s in seen)
    seen.clear()
    build_approved_report_pdf(_case(), _draft())  # no known name: the account, never an invented name
    assert sum("expert@demo.local" in s for s in seen) == 3
