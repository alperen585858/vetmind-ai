import math
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from app.api.deps import get_case_service, get_collaboration_service, get_container
from app.api.download_headers import attachment_header
from app.auth.deps import AuthPrincipal, require_auth, require_capability
from app.auth.rbac import CAP_ANALYZE, CAP_CASE_READ, CAP_CASE_WRITE, CAP_CLINIC_MANAGE, CAP_DICOM, CAP_REVIEW
from app.auth.visibility import (
    can_see_radiologist_fields,
    case_for_principal,
    latest_approved_report,
    report_not_approved,
)
from app.clock import utcnow
from app.container import AppContainer
from app.http_errors import api_error
from app.review_sla import is_urgent_priority
from app.schemas.case import (
    AiChatAsk,
    AiChatResponse,
    AiChatTurn,
    CaseAssignmentUpdate,
    CaseCancelRequest,
    CaseClassificationUpdate,
    CaseCreate,
    CaseListCounts,
    CaseMessageCreate,
    CaseMessageView,
    CaseOwnerUpdate,
    CasePatientInfoUpdate,
    CaseRecord,
    CaseSummary,
    CaseTrendDay,
    ClinicDashboardStats,
    ImagingClassificationCorrection,
    TeamWorkload,
    VetOverview,
    WorklistCounts,
)
from app.schemas.enums import CaseLifecycleStatus, Modality, Species
from app.schemas.jobs import AnalysisJob
from app.schemas.model_input import ImagingModelInput
from app.schemas.workflow import (
    CaseDocumentAttach,
    CaseNoteCreate,
    InfoRequestCreate,
    InfoRequestReply,
)
from app.security.audit import AuditOutcome
from app.security.rate_limit import AI_CHAT_PER_USER
from app.services.case_collaboration import CaseCollaborationService
from app.services.case_export import iter_csv
from app.services.case_listing import CaseListFilter
from app.services.case_service import CaseService
from app.services.clinic_insights import UsualReportTime, usual_report_time
from app.storage.quarantine import QuarantineFileRef

router = APIRouter(
    prefix="/api/v1/cases",
    tags=["cases"],
    dependencies=[Depends(require_auth)],
)


class CaseDicomFileInfo(BaseModel):
    model_config = ConfigDict(extra="forbid")

    index: int
    filename: str
    size_bytes: int
    content_kind: str = "dicom"
    # Phase 19: multi-ingest — global index spans primary + attachment DICOM ingests.
    ingest_id: str | None = None
    ingest_file_index: int | None = None
    # Which series the file belongs to (from the case study), so the viewer can load one
    # series at a time. None when the file is not matched to a study instance.
    series_instance_uid: str | None = None
    series_description: str | None = None
    instance_number: int | None = None
    # SOP UID the case uses for this file. Differs from the file's own tag when ingest gave
    # a colliding (non-standard) SOP a disambiguated UID; viewer, annotations and report
    # figures must all use this one (#217).
    sop_instance_uid: str | None = None


class CaseDicomFileList(BaseModel):
    model_config = ConfigDict(extra="forbid")

    case_id: str
    ingest_id: str | None = None
    ingest_ids: list[str] = Field(default_factory=list)
    files: list[CaseDicomFileInfo] = Field(default_factory=list)
    note: str = "Display bytes from quarantine. Not a clinical PACS retrieval."


def _case_dicom_ingest_ids(case) -> list[str]:
    """Primary dicom_ingest_id plus all authorized DICOM attachment_refs (deduped, stable order)."""
    ordered: list[str] = []
    seen: set[str] = set()
    if getattr(case, "dicom_ingest_id", None):
        ordered.append(case.dicom_ingest_id)
        seen.add(case.dicom_ingest_id)
    for att in getattr(case, "attachment_refs", None) or []:
        if getattr(att, "kind", None) == "dicom" and att.ingest_id and att.ingest_id not in seen:
            ordered.append(att.ingest_id)
            seen.add(att.ingest_id)
    return ordered


def _series_of_files(case) -> tuple[dict[str, tuple], dict[str, tuple]]:
    """(by quarantine path, by filename) -> (series uid, series description, instance number).

    The path is exact (set at ingest); the filename is a fallback and is dropped when two
    instances share a name, so a file is never shown under the wrong series.
    """
    by_path: dict[str, tuple] = {}
    by_name: dict[str, tuple] = {}
    clashing: set[str] = set()
    study = getattr(case, "dicom_study", None)
    for series in study.series if study is not None else []:
        for inst in series.instances:
            info = (series.series_instance_uid, series.series_description, inst.instance_number, inst.sop_instance_uid)
            if inst.quarantine_relative_path:
                by_path[inst.quarantine_relative_path] = info
            if inst.filename:
                if inst.filename in by_name and by_name[inst.filename] != info:
                    clashing.add(inst.filename)
                by_name[inst.filename] = info
    for name in clashing:
        by_name.pop(name, None)
    return by_path, by_name


def _series_fields(info: tuple | None) -> dict:
    if info is None:
        return {}
    uid, desc, number, sop = info
    return {
        "series_instance_uid": uid,
        "series_description": desc,
        "instance_number": number,
        "sop_instance_uid": sop,
    }


def _flatten_case_dicom_files(container, case) -> list[tuple[str, int, QuarantineFileRef]]:
    """Return list of (ingest_id, local_index, quarantine_ref) for every linked DICOM ingest."""
    flat: list[tuple[str, int, QuarantineFileRef]] = []
    for ingest_id in _case_dicom_ingest_ids(case):
        refs = container.quarantine.list_files(ingest_id)
        for local_i, ref in enumerate(refs):
            flat.append((ingest_id, local_i, ref))
    return flat


@router.post("", response_model=CaseRecord, status_code=status.HTTP_201_CREATED)
def create_case(
    payload: CaseCreate,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_WRITE)),
) -> CaseRecord:
    return case_for_principal(service.create_case(payload, principal=principal), principal)


_SORT = "^(created_desc|created_asc|priority|due)$"
_WORKLIST_SORT = "^(created_desc|created_asc|priority|due|worklist|worklist_due)$"


def case_list_filter(
    status: list[CaseLifecycleStatus] | None = Query(default=None, description="Any of these statuses."),
    exclude_status: list[CaseLifecycleStatus] | None = Query(default=None, description="None of these statuses."),
    overdue: bool = Query(default=False, description="Awaiting a report and past its review due time."),
    modality: list[Modality] | None = Query(default=None),
    species: list[Species] | None = Query(default=None),
    priority: list[Literal["normal", "high", "urgent", "stat"]] | None = Query(default=None),
    assigned_to: str | None = Query(default=None, max_length=320, description='Reviewer e-mail or "unassigned".'),
    submitted_by: str | None = Query(default=None, max_length=320, description="Sending vet (case owner)."),
    q: str | None = Query(default=None, max_length=200, description="Search every visible case."),
) -> CaseListFilter:
    """Case list filters shared by the list, its CSV export and tests (#343)."""

    def values(items: list | None) -> frozenset[str] | None:
        return frozenset(str(getattr(i, "value", i)) for i in items) if items else None

    return CaseListFilter(
        statuses=values(status),
        exclude_statuses=values(exclude_status),
        overdue=overdue,
        modalities=values(modality),
        species=values(species),
        priorities=values(priority),
        assigned_to=assigned_to,
        submitted_by=submitted_by,
        q=q,
    )


@router.get("", response_model=list[CaseSummary])
def list_cases(
    response: Response,
    limit: int | None = Query(default=None, ge=1, le=500, description="Page size; omit for every visible case."),
    offset: int = Query(default=0, ge=0),
    sort: str = Query(default="created_desc", pattern=_SORT),
    filters: CaseListFilter = Depends(case_list_filter),
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> list[CaseSummary]:
    """Visible cases (tenant-scoped in SQL), filtered. ``X-Total-Count`` = unpaged total."""
    rows, total = service.page_cases(principal=principal, limit=limit, offset=offset, sort=sort, filters=filters)
    response.headers["X-Total-Count"] = str(total)
    return rows


@router.get("/counts", response_model=CaseListCounts)
def case_list_counts(
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> CaseListCounts:
    """Case list cards over every visible case (tenant-scoped, counted in SQL)."""
    return CaseListCounts.model_validate(service.case_list_counts(principal=principal))


@router.get("/export.csv")
def export_cases_csv(
    sort: str = Query(default="created_desc", pattern=_SORT),
    lang: Literal["tr", "en"] = Query(default="tr"),
    utc_offset_minutes: int = Query(default=0, ge=-14 * 60, le=14 * 60, description="Viewer's offset for dates."),
    filters: CaseListFilter = Depends(case_list_filter),
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> StreamingResponse:
    """Every visible case matching the filters as CSV (tenant-scoped, formula-safe), streamed."""
    rows = service.export_case_rows(principal=principal, filters=filters, sort=sort)
    stamp = utcnow().strftime("%Y-%m-%d")
    return StreamingResponse(
        iter_csv(rows, lang=lang, utc_offset_minutes=utc_offset_minutes),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": attachment_header(f"vetmind-vakalar-{stamp}.csv"), "Cache-Control": "no-store"},
    )


@router.get("/usual-report-time", response_model=UsualReportTime | None)
def get_usual_report_time(
    priority: Literal["normal", "high", "urgent", "stat"] = Query(default="normal"),
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> UsualReportTime | None:
    """How long reports of this kind took lately, from the latest approved cases the caller may
    see. ``null`` when there are too few to say."""
    rows, _ = service.page_cases(
        principal=principal,
        limit=200,
        filters=CaseListFilter(statuses=frozenset({CaseLifecycleStatus.APPROVED.value})),
    )
    return usual_report_time(rows, urgent=is_urgent_priority(priority))


def _model_conflict_filter(
    model_conflict: bool = Query(
        default=False, description="Only cases whose models disagree in the latest analysis (radiologist / admin)."
    ),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> bool:
    if model_conflict and not principal.can(CAP_REVIEW):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not available for this role.")
    return model_conflict


@router.get("/worklist", response_model=list[CaseSummary])
def list_worklist(
    response: Response,
    status: list[str] | None = Query(default=None, description="Any of these statuses."),
    modality: str | None = Query(default=None),
    priority: list[str] | None = Query(default=None, description="Any of these priorities."),
    assigned_to: str | None = Query(default=None),
    q: str | None = Query(default=None, max_length=200),
    sla: bool = Query(default=False, description="Only cases overdue or due within 12 hours."),
    model_conflict: bool = Depends(_model_conflict_filter),
    limit: int | None = Query(default=None, ge=1, le=500, description="Page size; omit for the whole worklist."),
    offset: int = Query(default=0, ge=0),
    sort: str = Query(default="priority", pattern=_WORKLIST_SORT),
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> list[CaseSummary]:
    """Radiologist worklist with search/filter (tenant-scoped). ``X-Total-Count`` = unpaged total."""
    rows, total = service.page_worklist(
        principal=principal,
        status=status,
        modality=modality,
        priority=priority,
        assigned_to=assigned_to,
        q=q,
        limit=limit,
        offset=offset,
        sort=sort,
        sla=sla,
        model_conflict=model_conflict,
    )
    response.headers["X-Total-Count"] = str(total)
    return rows


@router.get("/worklist/counts", response_model=WorklistCounts)
def worklist_counts(
    status: list[str] | None = Query(default=None, description="Any of these statuses."),
    modality: str | None = Query(default=None),
    q: str | None = Query(default=None, max_length=200),
    model_conflict: bool = Depends(_model_conflict_filter),
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> WorklistCounts:
    """Worklist tab counters (tenant-scoped, counted in SQL)."""
    return WorklistCounts.model_validate(
        service.worklist_counts(principal=principal, status=status, modality=modality, q=q, model_conflict=model_conflict)
    )


@router.get("/trend", response_model=list[CaseTrendDay])
def case_trend(
    days: int = Query(default=7, ge=1, le=31),
    utc_offset_minutes: int = Query(default=0, ge=-14 * 60, le=14 * 60, description="Viewer's offset for days."),
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> list[CaseTrendDay]:
    """Cases created per day with their current state, for the dashboards' chart (tenant-scoped)."""
    rows = service.case_trend(principal=principal, days=days, utc_offset_minutes=utc_offset_minutes)
    return [CaseTrendDay.model_validate(r) for r in rows]


@router.get("/team", response_model=TeamWorkload)
def team_workload(
    per_person: int = Query(default=4, ge=0, le=20, description="Cases listed per person."),
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> TeamWorkload:
    """Open, late and finished cases per radiologist and per sending vet (tenant-scoped, #368)."""
    return TeamWorkload.model_validate(service.team_workload(principal=principal, per_person=per_person))


@router.get("/overview", response_model=VetOverview)
def vet_overview(
    todo_limit: int = Query(default=4, ge=0, le=20, description="Cases listed under what needs the vet."),
    recent_limit: int = Query(default=5, ge=0, le=20),
    weeks: int = Query(default=8, ge=1, le=26),
    utc_offset_minutes: int = Query(default=0, ge=-14 * 60, le=14 * 60, description="Viewer's offset for weeks."),
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> VetOverview:
    """Vet dashboard: pipeline, to-dos, weekly cases, species and newest cases (tenant-scoped, #368)."""
    return VetOverview.model_validate(
        service.vet_overview(
            principal=principal,
            todo_limit=todo_limit,
            recent_limit=recent_limit,
            weeks=weeks,
            utc_offset_minutes=utc_offset_minutes,
        )
    )


@router.get("/dashboard", response_model=ClinicDashboardStats)
def clinic_dashboard(
    status: str | None = Query(default=None),
    q: str | None = Query(default=None),
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> ClinicDashboardStats:
    """Clinic dashboard counters (active / awaiting / urgent+STAT / completed)."""
    return service.clinic_dashboard(principal=principal, status=status, q=q)


@router.get("/{case_id}/messages", response_model=list[CaseMessageView])
def list_messages(
    case_id: str,
    service: CaseCollaborationService = Depends(get_collaboration_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> list[CaseMessageView]:
    return service.list_messages(case_id, principal=principal)


@router.post(
    "/{case_id}/messages",
    response_model=CaseMessageView,
    status_code=status.HTTP_201_CREATED,
)
def post_message(
    case_id: str,
    payload: CaseMessageCreate,
    service: CaseCollaborationService = Depends(get_collaboration_service),
    principal: AuthPrincipal = Depends(require_auth),
) -> CaseMessageView:
    """Vet, radiologist, or pet owner (own approved case) may post."""
    if not (principal.can(CAP_CASE_WRITE) or principal.can(CAP_REVIEW) or principal.role == "owner"):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Messaging not allowed for this role.")
    return service.post_message(case_id, payload, principal=principal)


@router.post("/{case_id}/messages/read", response_model=list[CaseMessageView])
def mark_messages_read(
    case_id: str,
    service: CaseCollaborationService = Depends(get_collaboration_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> list[CaseMessageView]:
    return service.mark_messages_read(case_id, principal=principal)


@router.get("/{case_id}/ai-chat", response_model=list[AiChatTurn])
def list_ai_chat(
    case_id: str,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> list[AiChatTurn]:
    """Expert-only ChatGPT-style history for this case."""
    return service.list_ai_chat(case_id, principal=principal)


@router.post("/{case_id}/ai-chat", response_model=AiChatResponse)
def ask_ai_chat(
    case_id: str,
    payload: AiChatAsk,
    request: Request,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> AiChatResponse:
    """Ask a question about the case; answer uses findings/draft context + configured LLM."""
    container = get_container(request)

    def admit() -> None:
        # Each question is one LLM call on the model server the analyses also use.
        wait = container.rate_limiter.acquire("ai_chat_user", principal.subject, AI_CHAT_PER_USER)
        if wait is None:
            return
        minutes = max(1, math.ceil(wait / 60))
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=api_error(
                "ai_chat_rate_limited",
                f"Too many AI chat questions. Try again in {minutes} min.",
                minutes=minutes,
            ),
            headers={"Retry-After": str(wait)},
        )

    return service.ask_ai_chat(case_id, payload, settings=container.settings, principal=principal, admit=admit)


@router.delete("/{case_id}/ai-chat", response_model=list[AiChatTurn])
def clear_ai_chat(
    case_id: str,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> list[AiChatTurn]:
    return service.clear_ai_chat(case_id, principal=principal)


@router.patch("/{case_id}/assignment", response_model=CaseRecord)
def update_assignment(
    case_id: str,
    payload: CaseAssignmentUpdate,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_auth),
    container: AppContainer = Depends(get_container),
) -> CaseRecord:
    """Vet (cases:write) or radiologist (review) may assign / set priority.

    With sign-in on, the new radiologist must be an active radiologist who can see the
    case (same rule as ``/reassign``): otherwise a typo or another clinic's user would
    receive the assignment notice — with the patient's name — for a case they cannot open.
    """
    if not (principal.can(CAP_CASE_WRITE) or principal.can(CAP_REVIEW)):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Assignment not allowed.")
    target = (payload.assigned_reviewer_id or "").strip().lower()
    if target and principal.via != "disabled":
        case = service.get_case(case_id, principal=principal)
        if target != (case.assigned_reviewer_id or "").lower() and target not in set(
            container.radiologist_assigner.candidates(case)
        ):
            raise HTTPException(
                status_code=422,
                detail=api_error("reviewer_not_allowed", "Bu radyolog bu vakayı alamaz (pasif veya başka klinikte)."),
            )
        payload = payload.model_copy(update={"assigned_reviewer_id": target})
    return case_for_principal(service.update_assignment(case_id, payload, principal=principal), principal)


class ReviewReminderRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    note: str | None = Field(default=None, max_length=280)


class ReviewReminderResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    case_id: str
    sent_at: datetime


@router.post("/{case_id}/remind", response_model=ReviewReminderResponse)
def remind_reviewer(
    case_id: str,
    payload: ReviewReminderRequest | None = None,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CLINIC_MANAGE)),
) -> ReviewReminderResponse:
    """Clinic owner reminds the assigned radiologist about an open case (once an hour)."""
    sent_at = service.remind_reviewer(case_id, principal=principal, note=payload.note if payload else None)
    return ReviewReminderResponse(case_id=case_id, sent_at=sent_at)


@router.patch("/{case_id}/classification", response_model=CaseRecord)
def update_document_classification(
    case_id: str,
    payload: CaseClassificationUpdate,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_WRITE)),
) -> CaseRecord:
    return case_for_principal(service.update_document_classification(case_id, payload, principal=principal), principal)


@router.post("/{case_id}/classification/correct", response_model=AnalysisJob, status_code=status.HTTP_202_ACCEPTED)
def correct_imaging_classification(
    case_id: str,
    payload: ImagingClassificationCorrection,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_ANALYZE)),
) -> AnalysisJob:
    """Clinic corrects a sent imaging case's modality/region; the old AI result goes, a new analysis starts."""
    saved = service.correct_imaging_classification(case_id, payload, principal=principal)
    return service.enqueue_analyze(saved.case_id, principal=principal)


@router.patch("/{case_id}/patient-info", response_model=CaseRecord)
def update_case_patient_info(
    case_id: str,
    payload: CasePatientInfoUpdate,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_auth),
) -> CaseRecord:
    """Correct the patient details and history before the specialist decides (the clinic side)."""
    if not (principal.can(CAP_CASE_WRITE) or principal.can(CAP_CLINIC_MANAGE)):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=api_error("forbidden", "Only the clinic corrects the patient details."),
        )
    return case_for_principal(service.update_patient_info(case_id, payload, principal=principal), principal)


@router.patch("/{case_id}/owner", response_model=CaseRecord)
def update_case_owner(
    case_id: str,
    payload: CaseOwnerUpdate,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_WRITE)),
) -> CaseRecord:
    """Attach or update pet-owner contact (including legacy cases without an owner)."""
    return case_for_principal(service.update_owner_contact(case_id, payload, principal=principal), principal)


class ReportViewLinkCreated(BaseModel):
    """The raw token is returned once; only its hash is stored."""

    model_config = ConfigDict(extra="forbid")

    token: str
    expires_at: float  # unix seconds
    report_version: int


@router.post("/{case_id}/report-view-links", response_model=ReportViewLinkCreated, status_code=status.HTTP_201_CREATED)
def create_report_view_link(
    case_id: str,
    response: Response,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_auth),
) -> ReportViewLinkCreated:
    """Make a share link for the current approved report. The vet passes it on; nothing is sent."""
    # The clinic side: vets write cases, clinic owners manage the clinic. Specialists do not share.
    if not (principal.can(CAP_CASE_WRITE) or principal.can(CAP_CLINIC_MANAGE)):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=api_error("forbidden", "Only the clinic can share a report with the pet owner."),
        )
    response.headers["Cache-Control"] = "no-store"
    token, expires_at, version = service.issue_report_view_link(case_id, principal=principal)
    return ReportViewLinkCreated(token=token, expires_at=expires_at, report_version=version)


@router.post("/{case_id}/report-view-links/revoke", response_model=CaseRecord)
def revoke_report_view_links(
    case_id: str,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_auth),
) -> CaseRecord:
    """Invalidate outstanding report-view links for this case. The clinic side, like issuing."""
    if not (principal.can(CAP_CASE_WRITE) or principal.can(CAP_CLINIC_MANAGE)):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=api_error("forbidden", "Only the clinic can revoke report links."),
        )
    return case_for_principal(service.revoke_report_view_links(case_id, principal=principal), principal)


@router.post("/{case_id}/clinical-notes", response_model=CaseRecord)
def append_clinical_note(
    case_id: str,
    payload: CaseNoteCreate,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_auth),
) -> CaseRecord:
    if not (principal.can(CAP_CASE_WRITE) or principal.can(CAP_REVIEW)):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not allowed.")
    return case_for_principal(service.append_clinical_note(case_id, payload, principal=principal), principal)


@router.post("/{case_id}/internal-notes", response_model=CaseRecord)
def append_internal_note(
    case_id: str,
    payload: CaseNoteCreate,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> CaseRecord:
    return case_for_principal(service.append_internal_note(case_id, payload, principal=principal), principal)


@router.post("/{case_id}/info-requests", response_model=CaseRecord, status_code=status.HTTP_201_CREATED)
def create_case_info_request(
    case_id: str,
    payload: InfoRequestCreate,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_auth),
) -> CaseRecord:
    if not (principal.can(CAP_CASE_WRITE) or principal.can(CAP_REVIEW)):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not allowed.")
    return case_for_principal(service.create_info_request(case_id, payload, principal=principal), principal)


@router.post("/{case_id}/info-requests/{request_id}/reply", response_model=CaseRecord)
def reply_case_info_request(
    case_id: str,
    request_id: str,
    payload: InfoRequestReply,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_auth),
) -> CaseRecord:
    if not (principal.can(CAP_CASE_WRITE) or principal.can(CAP_REVIEW) or principal.role == "owner"):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not allowed.")
    return case_for_principal(service.reply_info_request(case_id, request_id, payload, principal=principal), principal)


@router.post("/{case_id}/info-requests/{request_id}/close", response_model=CaseRecord)
def close_case_info_request(
    case_id: str,
    request_id: str,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_auth),
) -> CaseRecord:
    if not (principal.can(CAP_CASE_WRITE) or principal.can(CAP_REVIEW)):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not allowed.")
    return case_for_principal(service.close_info_request(case_id, request_id, principal=principal), principal)


@router.post("/{case_id}/documents", response_model=CaseRecord)
def attach_case_document(
    case_id: str,
    payload: CaseDocumentAttach,
    request: Request,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_auth),
) -> CaseRecord:
    """Attach quarantined document ingest to existing case — never creates a duplicate case."""
    if not (principal.can(CAP_CASE_WRITE) or principal.can(CAP_REVIEW)):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not allowed.")
    container = get_container(request)
    case = service.attach_document_ingest(case_id, payload, principal=principal, documents_svc=container.documents)
    return case_for_principal(case, principal)


@router.get("/{case_id}", response_model=CaseRecord)
def get_case(
    case_id: str,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> CaseRecord:
    return case_for_principal(service.get_case(case_id, principal=principal), principal)


@router.delete(
    "/{case_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    response_model=None,
)
def delete_case(
    case_id: str,
    reason: str | None = Query(default=None, max_length=500),
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_auth),
) -> None:
    """Permanent delete — administrators only, reason required (#78). Clinics cancel drafts."""
    service.delete_case(case_id, principal=principal, reason=reason)


@router.post("/{case_id}/cancel", response_model=CaseRecord)
def cancel_case(
    case_id: str,
    payload: CaseCancelRequest,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_auth),
) -> CaseRecord:
    """Cancel a draft case that has not reached a radiologist; the record is kept."""
    return case_for_principal(service.cancel_case(case_id, payload.reason, principal=principal), principal)


@router.post("/{case_id}/hide", status_code=status.HTTP_204_NO_CONTENT, response_class=Response)
def hide_case(
    case_id: str,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_auth),
) -> Response:
    """ "Listemden gizle" — remove the case from the caller's own lists only."""
    service.hide_case(case_id, principal=principal)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{case_id}/model-input", response_model=ImagingModelInput)
def prepare_model_input(
    case_id: str,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_ANALYZE)),
) -> ImagingModelInput:
    """Build the versioned ImagingModelInput package Vision AI adapters consume."""
    return service.prepare_model_input(case_id, principal=principal)


@router.get("/{case_id}/model-input", response_model=ImagingModelInput)
def get_model_input(
    case_id: str,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> ImagingModelInput:
    case = service.get_case(case_id, principal=principal)
    if case.model_input is None:
        return service.prepare_model_input(case_id, principal=principal)
    return case.model_input


@router.get("/{case_id}/findings")
def get_findings(
    case_id: str,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
):
    if not can_see_radiologist_fields(principal):
        # AI findings reach the vet only behind an approved report.
        if latest_approved_report(service.get_case(case_id, principal=principal)) is None:
            raise report_not_approved()
    return service.get_findings(case_id, principal=principal)


@router.get("/{case_id}/dicom/files", response_model=CaseDicomFileList)
def list_case_dicom_files(
    case_id: str,
    request: Request,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_DICOM)),
) -> CaseDicomFileList:
    """List all authorized quarantined DICOM instances (primary + DICOM attachment_refs)."""
    case = service.get_case(case_id, principal=principal)
    ingest_ids = _case_dicom_ingest_ids(case)
    if not ingest_ids:
        return CaseDicomFileList(case_id=case_id, ingest_id=None, ingest_ids=[], files=[])
    container = get_container(request)
    flat = _flatten_case_dicom_files(container, case)
    by_path, by_name = _series_of_files(case)
    if container.audit is not None:
        container.audit.record(
            event_type="dicom.list",
            actor=principal.subject,
            resource=case_id,
            outcome=AuditOutcome.SUCCESS,
            clinic_id=principal.clinic_id,
        )
    return CaseDicomFileList(
        case_id=case_id,
        ingest_id=ingest_ids[0],
        ingest_ids=ingest_ids,
        files=[
            CaseDicomFileInfo(
                index=i,
                filename=ref.original_filename,
                size_bytes=ref.size_bytes,
                content_kind=ref.content_kind,
                ingest_id=ingest_id,
                ingest_file_index=local_i,
                **_series_fields(by_path.get(ref.relative_path) or by_name.get(ref.original_filename or "")),
            )
            for i, (ingest_id, local_i, ref) in enumerate(flat)
        ],
        note=("Display bytes from quarantine across all linked DICOM ingests. Not a clinical PACS retrieval."),
    )


@router.get("/{case_id}/dicom/files/{index}")
def download_case_dicom_file(
    case_id: str,
    index: int,
    request: Request,
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_DICOM)),
) -> Response:
    """Download one quarantined DICOM instance (global index across linked ingests)."""
    case = service.get_case(case_id, principal=principal)
    container = get_container(request)
    flat = _flatten_case_dicom_files(container, case)
    if not flat:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Case has no DICOM ingest.")
    if index < 0 or index >= len(flat):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="DICOM file index out of range.")
    ingest_id, _local_i, ref = flat[index]
    try:
        _name, data = container.quarantine.read_file(ref.relative_path, expected_sha256=ref.sha256 or None)
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="DICOM file not available.") from exc
    if container.audit is not None:
        container.audit.record(
            event_type="dicom.retrieve",
            actor=principal.subject,
            resource=f"{case_id}:{index}:{ingest_id}",
            outcome=AuditOutcome.SUCCESS,
            clinic_id=principal.clinic_id,
        )
    filename = ref.original_filename or ref.stored_filename or f"instance_{index}.dcm"
    return Response(
        content=data,
        media_type="application/dicom",
        headers={
            "Content-Disposition": attachment_header(filename),
            "X-VetMind-Case-Dicom-Count": str(len(flat)),
            "X-VetMind-Dicom-Ingest-Id": ingest_id,
        },
    )
