from datetime import date, datetime
from typing import Annotated, Literal, Optional
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, PrivateAttr, model_validator

from app.clock import utcnow

# Phase 12: NORMAL / URGENT / STAT (+ legacy "high" retained for existing rows).
from app.schemas.clinical import CasePriority, StructuredClinicalHistory
from app.schemas.dicom import DicomStudyMeta
from app.schemas.documents import CaseDocumentContext
from app.schemas.enums import (
    AnatomicalRegion,
    CaseLifecycleStatus,
    MockScenario,
    Modality,
    ReviewAction,
    Species,
)
from app.schemas.findings import StructuredFindings, StudyInfo
from app.schemas.lesion_mask import LesionMask
from app.schemas.model_input import ImagingModelInput
from app.schemas.model_runs import ModelConflictMark
from app.schemas.report import DraftReport, ReportVersionSnapshot
from app.schemas.workflow import AttachmentRef, ClinicalNoteEntry, InfoRequest


class CaseMessage(BaseModel):
    """Case-scoped vet ↔ radiologist message (tenant-scoped via parent case)."""

    model_config = ConfigDict(extra="forbid")

    message_id: str = Field(default_factory=lambda: f"msg-{uuid4().hex[:12]}")
    case_id: str = ""
    author_id: str = Field(min_length=1, max_length=80)
    author_role: str = Field(min_length=1, max_length=40)
    body: str = Field(min_length=1, max_length=4000)
    created_at: datetime = Field(default_factory=utcnow)
    read_by: list[str] = Field(default_factory=list)


class CaseMessageCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    body: str = Field(min_length=1, max_length=4000)


class AiChatTurn(BaseModel):
    """Expert ↔ case-context LLM chat (not clinical advice; draft assistant only)."""

    model_config = ConfigDict(extra="forbid")

    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=8000)
    created_at: datetime = Field(default_factory=utcnow)
    author_id: Optional[str] = None


class AiChatAsk(BaseModel):
    model_config = ConfigDict(extra="forbid")

    message: str = Field(min_length=1, max_length=4000)


class AiChatResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    case_id: str
    reply: str
    history: list[AiChatTurn] = Field(default_factory=list)
    provider: str = "mock"
    note: str = "Vaka bağlamlı asistan yanıtı. Klinik karar / tanı yerine geçmez; uzman onayı olmadan iletilmez."


class CaseMessageView(BaseModel):
    model_config = ConfigDict(extra="forbid")

    message_id: str
    case_id: str
    author_id: str
    author_role: str
    body: str
    created_at: datetime
    unread: bool = False


class CaseListExpert(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    name: Optional[str] = None
    count: int = 0


class CaseListCounts(BaseModel):
    """Case list cards over every visible case, counted on the server (#343)."""

    model_config = ConfigDict(extra="forbid")

    all: int = 0  # without cancelled drafts
    in_progress: int = 0  # awaiting a report
    overdue: int = 0
    approved: int = 0
    failed: int = 0  # analysis failed or rejected
    cancelled: int = 0
    by_status: dict[str, int] = Field(default_factory=dict)
    experts: list[CaseListExpert] = Field(default_factory=list)


class WorklistCounts(BaseModel):
    """Radiologist worklist tab counters, counted on the server (#368)."""

    model_config = ConfigDict(extra="forbid")

    all: int = 0
    urgent: int = 0  # STAT or urgent priority
    sla: int = 0  # overdue or due within ATTENTION_WITHIN_HOURS
    mine: int = 0  # assigned to the caller
    model_conflicts: Optional[int] = None  # the models disagree; None for a role that may not know
    by_modality: dict[str, int] = Field(default_factory=dict)  # whole queue, no search
    by_region: dict[str, int] = Field(default_factory=dict)  # whole queue, no search


class CaseTrendDay(BaseModel):
    """One day of the dashboards' case chart (#368), in the viewer's local calendar."""

    model_config = ConfigDict(extra="forbid")

    day: str  # YYYY-MM-DD, viewer's local date
    created: int = 0  # cases created that day
    approved: int = 0  # of those, approved now
    in_review: int = 0  # of those, with the radiologist now (awaiting review or revision)


class ClinicDashboardStats(BaseModel):
    """Clinic workboard counters (tenant-scoped)."""

    model_config = ConfigDict(extra="forbid")

    active_cases: int = 0
    awaiting_review: int = 0
    urgent_cases: int = 0
    completed_reports: int = 0
    unread_messages: int = 0


class CaseCreate(BaseModel):
    """Synthetic case intake (manual metadata). DICOM upload is a separate endpoint."""

    model_config = ConfigDict(extra="forbid")

    patient_name: str = Field(min_length=1, max_length=120)
    species: Species
    breed: Optional[str] = None
    patient_age_years: Optional[float] = Field(default=None, ge=0, le=80)
    modality: Modality
    anatomical_region: AnatomicalRegion
    clinical_history: Optional[str] = None
    clinical_history_structured: Optional[StructuredClinicalHistory] = None
    priority: CasePriority = "normal"
    assigned_reviewer_id: Optional[str] = Field(default=None, max_length=80)
    scenario: Optional[MockScenario] = None
    study: StudyInfo = Field(default_factory=StudyInfo)
    referring_clinic: Optional[str] = None
    # Optional pet-owner name for the vet's records (B2B: owners have no account, no email).
    owner_name: Optional[str] = Field(default=None, max_length=120)
    # Deprecated: accepted so older clients keep working, but ignored and never stored.
    owner_email: Optional[str] = Field(default=None, max_length=200)
    owner_email_consent: bool = False
    pet_owner_subject: Optional[str] = Field(default=None, max_length=120)
    # Issue #108: existing clinic patient this study belongs to (optional).
    patient_id: Optional[str] = Field(default=None, max_length=40)


class CasePatientInfoUpdate(BaseModel):
    """Correct the patient and history of a case before the specialist decides.

    Only the fields sent change; ``null`` clears an optional one. Name and species cannot be cleared.
    """

    model_config = ConfigDict(extra="forbid")

    patient_name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    species: Optional[Species] = None
    breed: Optional[str] = Field(default=None, max_length=120)
    patient_age_years: Optional[float] = Field(default=None, ge=0, le=80)
    sex: Optional[str] = Field(default=None, max_length=40)
    weight_kg: Optional[float] = Field(default=None, ge=0, le=200)
    neutered: Optional[bool] = None
    complaint: Optional[str] = Field(default=None, max_length=4000)
    clinical_history: Optional[str] = Field(default=None, max_length=8000)
    medications: Optional[str] = Field(default=None, max_length=4000)


class CaseOwnerUpdate(BaseModel):
    """Set or clear the optional owner name on an existing case (including legacy rows)."""

    model_config = ConfigDict(extra="forbid")

    # Optional pet-owner name for the vet's records (B2B: owners have no account, no email).
    owner_name: Optional[str] = Field(default=None, max_length=120)
    # Deprecated: accepted so older clients keep working, but ignored and never stored.
    owner_email: Optional[str] = Field(default=None, max_length=200)
    owner_email_consent: bool = False
    pet_owner_subject: Optional[str] = Field(default=None, max_length=120)


class AcknowledgedNote(BaseModel):
    """A final-look note the specialist saw and approved anyway (``app.validation.final_look``)."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["species", "sex", "side", "level", "size"]
    section: Literal["technique", "findings", "impression"]
    sentence: str = Field(max_length=4000)


class ReviewFeedback(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reviewer_id: str = Field(min_length=1, max_length=80)
    action: ReviewAction
    comment: Optional[str] = None
    reason_codes: list[str] = Field(
        default_factory=list,
        description="Training-signal codes: wrong_finding | missing_finding | report_quality | …",
    )
    edited_technique: Optional[str] = None
    edited_findings: Optional[str] = None
    edited_impression: Optional[str] = None
    edited_recommendations: Optional[str] = None
    # Approval only: urgent result the referring vet must acknowledge, and a recommended
    # follow-up study ("4 hafta sonra kontrol çekimi").
    critical_note: Optional[str] = Field(default=None, max_length=500)
    follow_up_weeks: Optional[int] = Field(default=None, ge=1, le=104)
    follow_up_reason: Optional[str] = Field(default=None, max_length=300)
    # Approval only: what the specialist read and approved anyway. Final-look notes on the text being
    # approved must all be here, or the approval is refused; serious check warnings still open are
    # recorded as the client showed them (the server does not classify those).
    acknowledged_notes: list[AcknowledgedNote] = Field(default_factory=list, max_length=12)
    acknowledged_warnings: list[Annotated[str, Field(max_length=2000)]] = Field(default_factory=list, max_length=40)
    # Approval only: keys of conflict rows between models (latest analysis) the specialist saw and
    # approved without deciding. A row neither decided nor listed here refuses the approval.
    acknowledged_model_conflicts: list[Annotated[str, Field(max_length=40)]] = Field(
        default_factory=list, max_length=100
    )


class CriticalFinding(BaseModel):
    """Result the radiologist flagged as urgent; open until the referring side acknowledges it."""

    model_config = ConfigDict(extra="forbid")

    note: str = Field(min_length=1, max_length=500)
    flagged_by: str
    flagged_at: datetime = Field(default_factory=utcnow)
    report_version: Optional[int] = None
    acknowledged_by: Optional[str] = None
    acknowledged_at: Optional[datetime] = None
    # Taken back by a specialist. Reports up to ``withdrawn_after_version`` keep the note and say so.
    withdrawn_by: Optional[str] = None
    withdrawn_at: Optional[datetime] = None
    withdrawn_reason: Optional[str] = None
    withdrawn_after_version: Optional[int] = None


class FollowUpPlan(BaseModel):
    """Follow-up imaging the radiologist recommended with the approved report."""

    model_config = ConfigDict(extra="forbid")

    due_date: date
    weeks: int = Field(ge=1, le=104)
    reason: Optional[str] = Field(default=None, max_length=300)
    set_by: str
    set_at: datetime = Field(default_factory=utcnow)
    dismissed_by: Optional[str] = None
    dismissed_at: Optional[datetime] = None
    dismiss_reason: Optional[str] = Field(default=None, max_length=300)
    # The newer study of the same animal and region that fulfilled the plan, written by the
    # SLA sweep so a done plan stops counting as an open care item.
    done_by_case_id: Optional[str] = None
    done_at: Optional[datetime] = None


OutcomeSource = Literal["surgery", "pathology", "necropsy", "laboratory", "course"]
OutcomeMatch = Literal["matches", "partly", "differs", "unclear"]


class CaseOutcomeUpdate(BaseModel):
    """What was found in the end, in the clinic's words, against the approved report."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    source: OutcomeSource
    match: OutcomeMatch
    note: str = Field(min_length=3, max_length=600)


class CaseOutcome(CaseOutcomeUpdate):
    """Feedback for the radiologist. It never changes the report and no model reads it."""

    recorded_by: str
    recorded_at: datetime = Field(default_factory=utcnow)
    report_version: Optional[int] = None


PeerReviewScore = Literal["agree", "minor", "major"]


class PeerReview(BaseModel):
    """Second radiologist's quality read of an approved report (internal QA, never shown to vets).

    It never changes the approved report: a correction goes through the normal revision flow.
    """

    model_config = ConfigDict(extra="forbid")

    reviewer_id: str
    report_version: int
    original_reviewer_id: Optional[str] = None
    source: Literal["sampled", "requested"] = "sampled"
    requested_by: Optional[str] = None
    assigned_at: datetime = Field(default_factory=utcnow)
    score: Optional[PeerReviewScore] = None
    comment: Optional[str] = Field(default=None, max_length=1000)
    completed_at: Optional[datetime] = None


class ReportDraftUpdate(BaseModel):
    """Save editable draft sections without approve/reject. Never touches immutable reports."""

    model_config = ConfigDict(extra="forbid")

    editor_id: str = Field(min_length=1, max_length=80)
    technique: Optional[str] = None
    findings: Optional[str] = None
    impression: Optional[str] = None
    recommendations: Optional[str] = None
    # Issue #108: radiologist's wording of the "change since the prior study" section.
    comparison: Optional[str] = Field(default=None, max_length=4000)
    note: Optional[str] = None


class CaseAssignmentUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    assigned_reviewer_id: Optional[str] = Field(default=None, max_length=80)
    priority: Optional[CasePriority] = None


class CaseActivityEvent(BaseModel):
    """Persistent case activity (never invented — only emitted on real actions)."""

    model_config = ConfigDict(extra="forbid")

    event_id: str = Field(default_factory=lambda: f"act-{uuid4().hex[:12]}")
    kind: str
    actor_subject: str
    at: datetime = Field(default_factory=utcnow)
    detail: Optional[str] = None


class OwnerSummary(BaseModel):
    """Plain-language note for the pet owner (issue #113), from the approved report."""

    model_config = ConfigDict(extra="forbid")

    text: str = Field(max_length=6000)
    language: Literal["tr", "en"] = "tr"
    source: Literal["template", "llm"] = "template"
    provider: str = "mock"
    status: Literal["draft", "approved"] = "draft"
    # Approved report version the text was written from; a newer approval makes it stale.
    report_version: int
    generated_at: datetime = Field(default_factory=utcnow)
    generated_by: str = "system"
    edited: bool = False
    approved_by: Optional[str] = None
    approved_at: Optional[datetime] = None
    warnings: list[str] = Field(default_factory=list)


class CaseClassificationUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    modality: Modality
    anatomical_region: AnatomicalRegion


class ImagingClassificationCorrection(BaseModel):
    """The clinic corrects a sent imaging case's modality or region; a new analysis follows."""

    model_config = ConfigDict(extra="forbid")

    modality: Modality
    anatomical_region: AnatomicalRegion
    reason: str = Field(min_length=3, max_length=500)


# "key" marks the whole slice as a key image (#411): it has no points.
ViewerMarkKind = Literal["distance", "angle", "vhs", "cord", "arrow", "key"]
ViewerMarkUnit = Literal["mm", "deg", "vhs", "ratio"]
ViewerArrowColor = Literal["yellow", "cyan", "red"]
VIEWER_MARKS_PER_CASE = 300


class ViewerMarkPoint(BaseModel):
    """A point in the slice's native pixels."""

    model_config = ConfigDict(extra="forbid")

    x: float = Field(ge=-1, le=100_000, allow_inf_nan=False)
    y: float = Field(ge=-1, le=100_000, allow_inf_nan=False)


class ViewerMarkCreate(BaseModel):
    """A finished measurement or arrow on one slice (#347). The reader's working layer: it is not
    part of the report, and the value is what the viewer showed when it was drawn."""

    model_config = ConfigDict(extra="forbid")

    kind: ViewerMarkKind
    sop_instance_uid: str = Field(min_length=1, max_length=128)
    frame_index: int = Field(default=0, ge=0, le=10_000)
    points: list[ViewerMarkPoint] = Field(default_factory=list, max_length=12)
    value: Optional[float] = Field(default=None, allow_inf_nan=False)
    unit: Optional[ViewerMarkUnit] = None
    label: str = Field(default="", max_length=120)
    color: Optional[ViewerArrowColor] = None

    @model_validator(mode="after")
    def _points_fit_the_kind(self) -> "ViewerMarkCreate":
        if (self.kind == "key") == bool(self.points):
            raise ValueError("a key image has no points; every other mark needs at least one")
        return self


class ViewerMark(ViewerMarkCreate):
    mark_id: str = Field(default_factory=lambda: uuid4().hex)
    author_subject: str
    created_at: datetime = Field(default_factory=utcnow)


class CaseRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # Row version this object was read at (SQL stores; never serialised). Saving checks it, so
    # a write based on an outdated read fails instead of silently overwriting newer data.
    _row_version: Optional[int] = PrivateAttr(default=None)

    case_id: str
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)
    status: CaseLifecycleStatus = CaseLifecycleStatus.CREATED
    patient_name: str
    species: Species
    breed: Optional[str] = None
    patient_age_years: Optional[float] = None
    # Issue #108: clinic patient record (None for cases created before patients existed).
    patient_id: Optional[str] = None
    modality: Modality
    anatomical_region: AnatomicalRegion
    clinical_history: Optional[str] = None
    clinical_history_structured: Optional[StructuredClinicalHistory] = None
    priority: CasePriority = "normal"
    assigned_reviewer_id: Optional[str] = None
    # Expert response SLA clock (urgent/STAT=24h, else=48h from awaiting_review_since).
    awaiting_review_since: Optional[datetime] = None
    review_due_at: Optional[datetime] = None
    # The expert answered (reject/revision); the next wait for review gets its own clock.
    review_answered_at: Optional[datetime] = None
    # Start of the wait that ended with the first approval, once a later wait has begun.
    first_report_since: Optional[datetime] = None
    scenario: Optional[MockScenario] = None
    study: StudyInfo = Field(default_factory=StudyInfo)
    referring_clinic: Optional[str] = None
    # Phase 5: ownership / clinic isolation (null = legacy unscoped demo row).
    owner_subject: Optional[str] = None
    clinic_id: Optional[str] = None
    dicom_study: Optional[DicomStudyMeta] = None
    dicom_ingest_id: Optional[str] = None
    quarantine_dir: Optional[str] = None
    document_context: Optional[CaseDocumentContext] = None
    classification_confirmed: bool = True
    classification_source: Optional[Literal["veterinarian"]] = None
    # Explicit verified grants for future pixel inference (default deny when False/unverifiable).
    imaging_source_permission_verified: bool = False
    imaging_analysis_consent_verified: bool = False
    latest_job_id: Optional[str] = None
    model_input: Optional[ImagingModelInput] = None
    structured_findings: Optional[StructuredFindings] = None
    # Why no real model read the study (codes of app.routing.model_router); the screens word them.
    # Outside the findings: vets do not see those, and they can fix a missing consent.
    not_analyzed_reasons: list[str] = Field(default_factory=list)
    draft_report: Optional[DraftReport] = None
    # Phase 4: append-only version history (approved snapshots are immutable).
    report_versions: list[ReportVersionSnapshot] = Field(default_factory=list)
    current_report_version: Optional[int] = None
    review_history: list[ReviewFeedback] = Field(default_factory=list)
    # Phase 12: case messaging + report delivery (approved content never mutated).
    messages: list[CaseMessage] = Field(default_factory=list)
    # Expert AI assistant chat (ChatGPT-style Q&A over case context). Cap in service.
    ai_chat: list[AiChatTurn] = Field(default_factory=list)
    # Subjects who removed this case from their own lists ("delete" for non-admins);
    # the clinical record itself is kept (approved reports are medical records).
    hidden_for: list[str] = Field(default_factory=list)
    report_available_at: Optional[datetime] = None
    report_delivered_at: Optional[datetime] = None
    report_viewed_at: Optional[datetime] = None
    # Phase 14: pet-owner linkage (owner ACL uses pet_owner_subject, not clinic-wide).
    pet_id: Optional[str] = None
    pet_owner_subject: Optional[str] = None
    # Contact for delivery when owner has no account (or for display).
    owner_contact_name: Optional[str] = None
    owner_contact_email: Optional[str] = None
    owner_email_consent: bool = False
    # Last outbound report-email attempt: sent | failed_smtp | skipped_no_consent | skipped_linked | none
    owner_email_delivery_status: Optional[str] = None
    owner_email_delivery_detail: Optional[str] = None
    # Cancellation of a draft case (#78): the record is kept, never hard-deleted.
    cancelled_at: Optional[datetime] = None
    cancelled_by: Optional[str] = None
    cancel_reason: Optional[str] = None
    # First time a specialist saved or started the draft. Until then the clinic may withdraw a
    # sent case (CaseLifecycleMixin.is_cancellable); None on cases from before this field.
    review_started_at: Optional[datetime] = None
    # Report-ready email to the submitting vet (issue #90):
    # sent | failed | not_configured | skipped_no_recipient | skipped_user_opt_out
    vet_email_delivery_status: Optional[str] = None
    vet_email_delivery_detail: Optional[str] = None
    vet_email_delivery_attempts: int = 0
    # Report versions already emailed — one email per approval, never repeated.
    vet_email_sent_versions: list[int] = Field(default_factory=list)
    submission_id: Optional[str] = None
    vet_verified: bool = True
    # Phase 17: append-only real activity events.
    activity: list[CaseActivityEvent] = Field(default_factory=list)
    # Phase 18: append-only notes, attachments, structured info requests.
    clinical_notes_log: list[ClinicalNoteEntry] = Field(default_factory=list)
    internal_notes: list[ClinicalNoteEntry] = Field(default_factory=list)
    info_requests: list[InfoRequest] = Field(default_factory=list)
    attachment_refs: list[AttachmentRef] = Field(default_factory=list)
    # Created by app.demo_seed (VETMIND_DEMO_SEED / scripts/seed_demo.py); removable as a set.
    demo_seed: bool = False
    # Issue #113: plain-language summary for the owner (None until the vet makes one).
    owner_summary: Optional[OwnerSummary] = None
    # Radiologist's explicit "use for training" mark. Off by default, so test or practice
    # approvals never reach fine-tuning / feedback exports or the expert report library.
    training_opt_in: bool = False
    training_marked_by: Optional[str] = None
    training_marked_at: Optional[datetime] = None
    critical_finding: Optional[CriticalFinding] = None
    # Urgent flags that were replaced or withdrawn, oldest first: older reports keep showing theirs.
    earlier_critical_findings: list[CriticalFinding] = Field(default_factory=list)
    follow_up: Optional[FollowUpPlan] = None
    outcome: Optional[CaseOutcome] = None
    peer_review: Optional[PeerReview] = None
    # Written when an analysis ends; None = not worked out yet. Radiologists and admins only.
    model_conflicts: Optional[ModelConflictMark] = None
    # #347: finished measurements and arrows readers kept on slices. Radiologists only; frozen
    # once a report is approved.
    viewer_marks: list[ViewerMark] = Field(default_factory=list)
    # Lesions painted voxel by voxel (app.services.case_lesion_masks), under the same rules. Never
    # part of a case response: they have their own endpoint.
    lesion_masks: list[LesionMask] = Field(default_factory=list)


class CaseSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    case_id: str
    patient_name: str
    species: Species
    breed: Optional[str] = None
    patient_age_years: Optional[float] = None
    patient_id: Optional[str] = None
    # Chief complaint for list cards (owner dashboard) without fetching the full record.
    complaint: Optional[str] = None
    modality: Modality
    anatomical_region: AnatomicalRegion
    status: CaseLifecycleStatus
    priority: CasePriority = "normal"
    assigned_reviewer_id: Optional[str] = None
    # Issue #77: the assigned expert's display name (None when only the e-mail is known).
    assigned_reviewer_name: Optional[str] = None
    # Display name of the vet who submitted the case (owner_subject).
    submitted_by_name: Optional[str] = None
    awaiting_review_since: Optional[datetime] = None
    review_due_at: Optional[datetime] = None
    first_report_since: Optional[datetime] = None
    scenario: Optional[MockScenario] = None
    created_at: datetime
    latest_job_id: Optional[str] = None
    classification_confirmed: bool = True
    study_instance_uid: Optional[str] = None
    series_count: Optional[int] = None
    instance_count: Optional[int] = None
    owner_subject: Optional[str] = None
    clinic_id: Optional[str] = None
    referring_clinic: Optional[str] = None
    unread_messages: int = 0
    # Findings on which the models of the latest analysis disagree; None = unknown or not for this role.
    model_conflicts: Optional[int] = None
    report_available_at: Optional[datetime] = None
    # Who gave the first approval (#415): for the clinic figures only, never sent to a client.
    first_approved_by: Optional[str] = Field(default=None, exclude=True)
    report_delivered_at: Optional[datetime] = None
    report_viewed_at: Optional[datetime] = None
    pet_id: Optional[str] = None
    pet_owner_subject: Optional[str] = None
    owner_contact_name: Optional[str] = None
    owner_contact_email: Optional[str] = None
    owner_email_consent: bool = False
    owner_email_delivery_status: Optional[str] = None
    vet_email_delivery_status: Optional[str] = None
    submission_id: Optional[str] = None
    vet_verified: bool = True
    # Report revision signal for list UIs (approved v1 stays locked; v2+ = revised).
    current_report_version: Optional[int] = None
    report_version_count: int = 0
    critical_finding: Optional[CriticalFinding] = None
    follow_up: Optional[FollowUpPlan] = None


class CaseCancelRequest(BaseModel):
    """Cancel a draft case; the reason is required and kept with the record."""

    model_config = ConfigDict(extra="forbid")

    reason: str = Field(min_length=3, max_length=500)


class TeamCounts(BaseModel):
    """One person's cases at the clinic (#368). Cancelled drafts are left out."""

    model_config = ConfigDict(extra="forbid")

    total: int = 0
    open: int = 0  # still waiting for a report (not approved, rejected or cancelled)
    overdue: int = 0  # open and past the review due time
    due_soon: int = 0  # open, not late, due within the attention window (12 h)
    approved: int = 0


class TeamReviewer(TeamCounts):
    id: str  # reviewer subject (e-mail), lowercased
    name: str | None = None
    open_cases: list[CaseSummary] = Field(default_factory=list)  # least time left first


class TeamSender(TeamCounts):
    email: str  # sending vet's subject, lowercased
    recent: list[CaseSummary] = Field(default_factory=list)  # newest first


class TeamWorkload(BaseModel):
    """Who carries which cases at the clinic, counted on the server over every visible case (#368)."""

    model_config = ConfigDict(extra="forbid")

    reviewers: list[TeamReviewer] = Field(default_factory=list)
    senders: list[TeamSender] = Field(default_factory=list)
    unassigned_open: int = 0
    unassigned_cases: list[CaseSummary] = Field(default_factory=list)  # least time left first
    overdue: int = 0  # every open late case, assigned or not


class VetPipeline(BaseModel):
    """Where the vet's cases are: draft or AI analysis, radiologist, report ready, report shared."""

    model_config = ConfigDict(extra="forbid")

    preparing: int = 0
    review: int = 0
    ready: int = 0  # approved, report not delivered yet
    shared: int = 0  # approved and delivered


class VetSpeciesMix(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dog: int = 0
    cat: int = 0
    other: int = 0


class VetTodo(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["failed", "messages", "report", "draft"]
    case: CaseSummary


class VetWeek(BaseModel):
    model_config = ConfigDict(extra="forbid")

    start: str  # YYYY-MM-DD, the week's Monday in the viewer's calendar
    count: int = 0


class VetOverview(BaseModel):
    """The vet dashboard, counted on the server over every visible case (#368). Cancelled
    drafts are left out of the pipeline, species, weeks and recent cases."""

    model_config = ConfigDict(extra="forbid")

    pipeline: VetPipeline
    species: VetSpeciesMix
    todo_counts: dict[str, int] = Field(default_factory=dict)  # per kind; a case counts once
    todo_total: int = 0
    todos: list[VetTodo] = Field(default_factory=list)  # most pressing first, then newest
    on_the_way: list[CaseSummary] = Field(default_factory=list)  # with AI or radiologist, least time left first
    weeks: list[VetWeek] = Field(default_factory=list)  # oldest first
    recent: list[CaseSummary] = Field(default_factory=list)  # newest first
