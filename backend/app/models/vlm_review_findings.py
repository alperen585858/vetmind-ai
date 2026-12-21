"""Keep what the vision model said in its checklist, and keep technique notes out of findings.

Two ways the Mia spine MR lost its main lesion (2026-12-01):
- the model flagged "spinal cord signal irregularity" only in systematic_review, never in
  findings[], so the report never saw it as a finding;
- image-quality sentences were listed as findings F1/F2 and led the report.
"""

from __future__ import annotations

from app.models.reading_trace import SliceLink
from app.models.vlm_grounding import (
    SentFrame,
    evidence_for_frame,
    is_technique_finding_code,
    resolve_source_frame,
)
from app.schemas.case import CaseRecord
from app.schemas.enums import FindingStatus
from app.schemas.findings import Finding, SystematicReviewItem

SUSPECTED_REVIEW_CODE = "CHECKLIST-SUSPECTED"


def findings_from_suspected_review(
    case: CaseRecord,
    review_items: list[SystematicReviewItem],
    batch_findings: list[Finding],
    *,
    sent: list[SentFrame],
    batch_index: int,
    model_id: str,
    version: str,
    links: list[SliceLink] | None = None,
) -> list[Finding]:
    """A checklist region marked abnormality_suspected becomes an (uncertain) finding when the
    same batch returned no real finding of its own, so the suspicion reaches the report."""
    if any(not is_technique_finding_code(f.finding_code) for f in batch_findings):
        return []
    out: list[Finding] = []
    for i, item in enumerate(review_items):
        if item.status != "abnormality_suspected" or not item.note.strip():
            continue
        fid = f"{case.case_id}-vlm-b{batch_index + 1}-sr{i + 1}"
        frame_item = {"source_image_index": item.source_image_index}
        frame = resolve_source_frame(frame_item, sent) if item.source_image_index else None
        if links is not None:
            links.append(SliceLink.of(frame_item, sent))
        out.append(
            Finding(
                finding_id=fid,
                finding_code=SUSPECTED_REVIEW_CODE,
                description=f"{item.region}: {item.note.strip()}",
                anatomical_location=item.region,
                anatomical_location_reported=True,
                finding_status=FindingStatus.UNCERTAIN,
                source_model=model_id,
                source_model_version=version,
                requires_review=True,
                evidence_references=[
                    evidence_for_frame(
                        finding_id=fid,
                        frame=frame,
                        item=frame_item,
                        image_count=len(sent),
                        finding_code=SUSPECTED_REVIEW_CODE,
                    )
                ],
                uncertainty_note="Model bu bölgeyi kontrol listesinde şüpheli işaretledi; radyolog doğrulaması gerekli.",
                synthetic=False,
            )
        )
    return out


def split_technique_findings(findings: list[Finding]) -> tuple[list[Finding], list[str]]:
    """When real findings exist, technique / image-quality items leave the findings list and
    become technique notes. Alone, they stay: the report then says nothing focal was claimed."""
    real = [f for f in findings if not is_technique_finding_code(f.finding_code)]
    if not real:
        return findings, []
    notes = [
        f"Teknik: {f.description.strip()}"
        for f in findings
        if is_technique_finding_code(f.finding_code) and f.description.strip()
    ]
    return real, notes
