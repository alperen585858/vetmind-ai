import tempfile
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field

from app.api.deps import get_case_service, get_container
from app.auth.deps import AuthPrincipal, require_auth, require_capability
from app.auth.rbac import CAP_CASE_READ, CAP_REVIEW
from app.auth.visibility import (
    approved_versions,
    can_see_radiologist_fields,
    case_for_principal,
    latest_approved_report,
    report_not_approved,
    without_lesion_masks,
)
from app.container import AppContainer
from app.http_errors import api_error
from app.models.evidence_store import EvidenceArtifactStore
from app.schemas.case import CaseActivityEvent, CaseRecord, ReportDraftUpdate, ReviewFeedback
from app.schemas.enums import CaseLifecycleStatus, ReportStatus, ReviewAction
from app.schemas.report import DraftReport, ReportFigureSpec, ReportVersionSnapshot, ReportVersionSummary
from app.services.case_service import CaseService
from app.services.pdf_report import build_approved_report_pdf
from app.services.report_figures import freeze_figure_specs
from app.validation.final_look import FinalLookNote, final_look

router = APIRouter(prefix="/api/v1", tags=["reports"], dependencies=[Depends(require_auth)])


@router.post("/cases/{case_id}/report/deliver", response_model=CaseRecord)
def mark_report_delivered(
    case_id: str,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> CaseRecord:
    """Mark approved report as delivered to clinic (does not alter report content)."""
    return case_for_principal(service.mark_report_delivered(case_id, principal=principal), principal)


@router.delete("/cases/{case_id}/report/deliver", response_model=CaseRecord)
def undo_report_delivered(
    case_id: str,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> CaseRecord:
    """Take back a "shared with the owner" mark pressed by mistake, within a day."""
    return case_for_principal(service.undo_report_delivered(case_id, principal=principal), principal)


@router.post("/cases/{case_id}/report/viewed", response_model=CaseRecord)
def mark_report_viewed(
    case_id: str,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> CaseRecord:
    """Record first clinic/viewer open of an approved report (immutable content preserved)."""
    return case_for_principal(service.mark_report_viewed(case_id, principal=principal), principal)


@router.get("/cases/{case_id}/report", response_model=DraftReport)
def get_report(
    case_id: str,
    version: int | None = Query(default=None, ge=1),
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> DraftReport:
    if not can_see_radiologist_fields(principal):
        # Vet / clinic manager: the approved report only, never the AI working draft.
        case = service.get_case(case_id, principal=principal)
        if version is not None:
            snap = next((s for s in approved_versions(case) if s.version == version), None)
            if snap is None:
                raise report_not_approved()
            return snap.content
        approved = latest_approved_report(case)
        if approved is None:
            raise report_not_approved()
        return approved
    return service.get_report(case_id, version=version, principal=principal)


@router.post("/cases/{case_id}/report/manual-init", response_model=DraftReport)
def init_manual_report(
    case_id: str,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> DraftReport:
    """Bootstrap a blank radiologist draft for failed/unsupported cases (no AI draft)."""
    return service.init_manual_report(case_id, principal=principal)


@router.put("/cases/{case_id}/report/draft", response_model=DraftReport)
def save_draft_report(
    case_id: str,
    payload: ReportDraftUpdate,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> DraftReport:
    """Save draft sections without approve/reject. Approved reports remain immutable."""
    return service.save_draft_report(case_id, payload, principal=principal)


class FinalLookBody(BaseModel):
    """The text on the specialist's screen, saved or not."""

    model_config = ConfigDict(extra="forbid")

    technique: str = Field(default="", max_length=20_000)
    findings: str = Field(default="", max_length=20_000)
    impression: str = Field(default="", max_length=20_000)


@router.post("/cases/{case_id}/report/final-look", response_model=list[FinalLookNote])
def look_before_approval(
    case_id: str,
    payload: FinalLookBody,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> list[FinalLookNote]:
    """Slips between the report's own parts or with the patient record. Changes and saves nothing."""
    case = service.get_case(case_id, principal=principal)
    return final_look(**payload.model_dump(), case=case)


class FigureSpecsBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    specs: list[ReportFigureSpec] = Field(default_factory=list, max_length=6)


class TrainingOptInBody(BaseModel):
    opt_in: bool


@router.put("/cases/{case_id}/report/training", response_model=CaseRecord)
def set_report_training_opt_in(
    case_id: str,
    body: TrainingOptInBody,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> CaseRecord:
    """Radiologist marks an approved report as usable for training (off by default)."""
    return without_lesion_masks(service.set_training_opt_in(case_id, body.opt_in, principal=principal))


class WarningVerdictBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    warning: str = Field(min_length=1, max_length=2000)
    verdict: Literal["wrong", "useful"] | None = None  # None clears the verdict


@router.put("/cases/{case_id}/report/warning-verdict", response_model=DraftReport)
def set_report_warning_verdict(
    case_id: str,
    body: WarningVerdictBody,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> DraftReport:
    """Radiologist marks one draft warning as wrong (or useful); the report text is unchanged."""
    return service.set_warning_verdict(case_id, body.warning, body.verdict, principal=principal)


@router.put("/cases/{case_id}/report/figures", response_model=DraftReport)
def save_report_figures(
    case_id: str,
    body: FigureSpecsBody,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> DraftReport:
    """Radiologist-composed figures (level map, A–D panel); rendered into the PDF at approval."""
    return service.save_figure_specs(case_id, body.specs, principal=principal)


@router.post("/cases/{case_id}/report/figures/preview")
def preview_report_figure(
    case_id: str,
    spec: ReportFigureSpec,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> Response:
    """PNG preview of one figure exactly as it will appear in the report."""
    png = service.preview_figure(case_id, spec, principal=principal)
    return Response(content=png, media_type="image/png", headers={"Cache-Control": "no-store"})


class PdfPreviewBody(BaseModel):
    """The sections as they stand in the editor (unsaved edits included)."""

    model_config = ConfigDict(extra="forbid")

    technique: str = Field(default="", max_length=20_000)
    findings: str = Field(default="", max_length=40_000)
    impression: str = Field(default="", max_length=20_000)
    recommendations: str = Field(default="", max_length=20_000)


@router.post("/cases/{case_id}/report/preview.pdf")
def preview_report_pdf(
    case_id: str,
    body: PdfPreviewBody,
    service: CaseService = Depends(get_case_service),
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> Response:
    """The report PDF as it would print now, watermarked as a draft. Nothing is stored."""
    case = service.get_case(case_id, principal=principal)
    if case.draft_report is None:
        raise HTTPException(status_code=409, detail=api_error("no_draft", "No draft report to preview."))
    draft = case.draft_report.model_copy(deep=True)
    for attr in ("technique", "findings", "impression", "recommendations"):
        setattr(draft, attr, getattr(draft, attr).model_copy(update={"text": getattr(body, attr)}))
    # Only the radiologist's composed figures are shown; AI evidence crops join at approval.
    draft.evidence_figures = []
    with tempfile.TemporaryDirectory(prefix="vetmind-preview-") as tmp:
        store = EvidenceArtifactStore(Path(tmp))
        draft = freeze_figure_specs(case, draft, store=store)
        pdf = build_approved_report_pdf(
            case, draft, quarantine=container.quarantine, evidence_root=store.root, preview=True
        )
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={"Cache-Control": "no-store", "Content-Disposition": "inline"},
    )


@router.get(
    "/cases/{case_id}/report/versions",
    response_model=list[ReportVersionSummary],
    summary="List report version history for a case",
)
def list_report_versions(
    case_id: str,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> list[ReportVersionSummary]:
    rows = service.list_report_versions(case_id, principal=principal)
    if not can_see_radiologist_fields(principal):
        rows = [r for r in rows if r.status == ReportStatus.APPROVED]
    return rows


@router.get(
    "/cases/{case_id}/report/versions/{version}",
    response_model=ReportVersionSnapshot,
    summary="Get a specific report version snapshot",
)
def get_report_version(
    case_id: str,
    version: int,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> ReportVersionSnapshot:
    snap = service.get_report_version(case_id, version, principal=principal)
    if not can_see_radiologist_fields(principal) and snap.status != ReportStatus.APPROVED:
        raise report_not_approved()
    return snap


@router.post("/cases/{case_id}/review", response_model=CaseRecord, status_code=status.HTTP_200_OK)
def submit_review(
    case_id: str,
    payload: ReviewFeedback,
    service: CaseService = Depends(get_case_service),
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> CaseRecord:
    saved = service.submit_review(case_id, payload, principal=principal)
    if payload.action == ReviewAction.APPROVE:
        # The clinic's quality sample: some approved reports get a second read.
        saved = container.peer_review.on_approved(saved)
    return without_lesion_masks(saved)


class RegenerateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reviewer_id: str = Field(min_length=1, max_length=80)
    note: str = Field(min_length=10, max_length=2000, description="What the expert wants changed.")


class AppendReportFiguresRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    evidence_ids: list[str] = Field(min_length=1, max_length=40)


@router.post("/cases/{case_id}/report/regenerate", response_model=CaseRecord)
def regenerate_report(
    case_id: str,
    payload: RegenerateRequest,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> CaseRecord:
    """Rewrite the AI draft from the expert's revision request (new version, awaiting review)."""
    return without_lesion_masks(
        service.regenerate_report(case_id, payload.note, payload.reviewer_id, principal=principal)
    )


@router.post("/cases/{case_id}/report/figures", response_model=CaseRecord)
def append_report_figures(
    case_id: str,
    payload: AppendReportFiguresRequest,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> CaseRecord:
    """Append selected evidence overlays to an approved report (additive; text stays frozen)."""
    return case_for_principal(
        service.append_report_figures(case_id, payload.evidence_ids, principal=principal),
        principal,
    )


@router.get("/cases/{case_id}/report/pdf")
def download_approved_report_pdf(
    case_id: str,
    version: int | None = Query(default=None, ge=1),
    service: CaseService = Depends(get_case_service),
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> Response:
    """Download a server-generated PDF of an immutable approved report version."""
    case = service.get_case(case_id, principal=principal)
    # A version the radiologist approved and locked stays printable while a later revision is
    # open (#296); without a version the case itself must be approved.
    if version is None and case.status != CaseLifecycleStatus.APPROVED:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=api_error("pdf_not_approved", "PDF only for approved cases."),
        )
    quarantine = container.quarantine
    if version is not None:
        snap = service.get_report_version(case_id, version, principal=principal)
        if not snap.immutable or snap.status != ReportStatus.APPROVED:
            raise HTTPException(
                status_code=409,
                detail=api_error(
                    "pdf_version_not_immutable",
                    "Selected version is not an approved immutable snapshot.",
                ),
            )
        pdf = build_approved_report_pdf(
            case,
            snap,
            quarantine=quarantine,
            evidence_root=container.evidence_store.root,
            approver_name=service.collaboration.display_name_for(snap.reviewed_by or snap.content.reviewed_by),
        )
        ver = version
    else:
        report = case.draft_report
        if report is None or not report.immutable or report.status != ReportStatus.APPROVED:
            snaps = [v for v in case.report_versions if v.immutable]
            if not snaps:
                raise HTTPException(
                    status_code=409,
                    detail=api_error("pdf_not_approved", "No immutable approved report to export."),
                )
            snap = max(snaps, key=lambda s: s.version)
            pdf = build_approved_report_pdf(
                case,
                snap,
                quarantine=quarantine,
                evidence_root=container.evidence_store.root,
                approver_name=service.collaboration.display_name_for(snap.reviewed_by or snap.content.reviewed_by),
            )
            ver = snap.version
        else:
            pdf = build_approved_report_pdf(
                case,
                report,
                quarantine=quarantine,
                evidence_root=container.evidence_store.root,
                approver_name=service.collaboration.display_name_for(report.reviewed_by),
            )
            ver = report.version
    filename = f"radyoloji-raporu-{case_id}-v{ver}.pdf"
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/cases/{case_id}/activity", response_model=list[CaseActivityEvent])
def list_case_activity(
    case_id: str,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> list[CaseActivityEvent]:
    return service.list_activity(case_id, principal=principal)
