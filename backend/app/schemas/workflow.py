"""Phase 14 — pets, owner imaging submissions, admin user directory."""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal, Optional
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field

from app.clock import utcnow
from app.schemas.enums import Species

SubmissionStatus = Literal[
    "draft",
    "pending_verification",
    "needs_info",
    "verified",
    "rejected",
    "linked",
]

ManagedRole = Literal["vet", "expert", "owner", "clinic_owner", "admin"]
InfoRequestStatus = Literal["OPEN", "ANSWERED", "CLOSED"]



class InfoRequest(BaseModel):
    """Structured information request with OPEN / ANSWERED / CLOSED lifecycle."""

    model_config = ConfigDict(extra="forbid")

    request_id: str = Field(default_factory=lambda: f"irq-{uuid4().hex[:12]}")
    status: InfoRequestStatus = "OPEN"
    from_role: str = Field(min_length=1, max_length=40)
    from_subject: str = Field(min_length=1, max_length=120)
    to_role: str = Field(min_length=1, max_length=40)
    body: str = Field(min_length=1, max_length=4000)
    reply: Optional[str] = None
    created_at: datetime = Field(default_factory=utcnow)
    answered_at: Optional[datetime] = None
    closed_at: Optional[datetime] = None


class AttachmentRef(BaseModel):
    """Persistent DICOM/document reference on a submission or case."""

    model_config = ConfigDict(extra="forbid")

    attachment_id: str = Field(default_factory=lambda: f"att-{uuid4().hex[:12]}")
    kind: Literal["dicom", "document"]
    ingest_id: str = Field(min_length=1, max_length=80)
    uploaded_by: str = Field(min_length=1, max_length=120)
    created_at: datetime = Field(default_factory=utcnow)
    label: Optional[str] = None


class ClinicalNoteEntry(BaseModel):
    """Append-only clinical or internal note (never overwrites prior entries)."""

    model_config = ConfigDict(extra="forbid")

    note_id: str = Field(default_factory=lambda: f"note-{uuid4().hex[:12]}")
    body: str = Field(min_length=1, max_length=8000)
    author_subject: str = Field(min_length=1, max_length=120)
    author_role: str = Field(min_length=1, max_length=40)
    # Display name at the time of writing (#68); None when only the e-mail is known.
    author_name: Optional[str] = Field(default=None, max_length=120)
    created_at: datetime = Field(default_factory=utcnow)
    kind: Literal["clinical", "internal"] = "clinical"


class InfoRequestCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    body: str = Field(min_length=1, max_length=4000)
    # Pet owners are not platform users (B2B); requests go to the vet or radiologist.
    to_role: Literal["vet", "expert"] = "vet"


class InfoRequestReply(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reply: str = Field(min_length=1, max_length=4000)


class SubmissionAttach(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["dicom", "document"]
    ingest_id: str = Field(min_length=1, max_length=80)
    label: Optional[str] = None


class CaseNoteCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    body: str = Field(min_length=1, max_length=8000)


class CaseDocumentAttach(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ingest_id: str = Field(min_length=1, max_length=80)


class PetRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pet_id: str = Field(default_factory=lambda: f"pet-{uuid4().hex[:12]}")
    owner_subject: str
    clinic_id: Optional[str] = None
    name: str = Field(min_length=1, max_length=120)
    species: Species
    breed: Optional[str] = None
    age_years: Optional[float] = Field(default=None, ge=0, le=80)
    sex: Optional[str] = None
    medical_history: Optional[str] = None
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)


class PetCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=120)
    species: Species
    breed: Optional[str] = None
    age_years: Optional[float] = Field(default=None, ge=0, le=80)
    sex: Optional[str] = None
    medical_history: Optional[str] = None


class PetUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    breed: Optional[str] = None
    age_years: Optional[float] = Field(default=None, ge=0, le=80)
    sex: Optional[str] = None
    medical_history: Optional[str] = None


class ImagingSubmission(BaseModel):
    """Owner imaging request — requires vet verification before clinical processing."""

    model_config = ConfigDict(extra="forbid")

    submission_id: str = Field(default_factory=lambda: f"sub-{uuid4().hex[:12]}")
    pet_id: str
    pet_owner_subject: str
    clinic_id: Optional[str] = None
    status: SubmissionStatus = "draft"
    chief_complaint: Optional[str] = None
    clinical_notes: Optional[str] = None
    dicom_ingest_id: Optional[str] = None
    document_ingest_id: Optional[str] = None
    vet_notes: Optional[str] = None
    missing_info_request: Optional[str] = None
    assigned_reviewer_id: Optional[str] = None
    linked_case_id: Optional[str] = None
    verified_by: Optional[str] = None
    verified_at: Optional[datetime] = None
    # Demo payment gate (authoritative status lives on DemoPayment; mirrored for UI)
    payment_id: Optional[str] = None
    payment_status: Optional[Literal["requires_confirmation", "approved", "failed"]] = None
    # Phase 18: multi-attach + structured info requests
    attachments: list[AttachmentRef] = Field(default_factory=list)
    info_requests: list[InfoRequest] = Field(default_factory=list)
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)
    # For tenancy helpers (alias pet owner as owner_subject)
    owner_subject: Optional[str] = None


class SubmissionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pet_id: str
    chief_complaint: Optional[str] = None
    clinical_notes: Optional[str] = None


class SubmissionUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    chief_complaint: Optional[str] = None
    clinical_notes: Optional[str] = None
    dicom_ingest_id: Optional[str] = None
    document_ingest_id: Optional[str] = None


class SubmissionVetAction(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["accept", "reject", "request_info"]
    vet_notes: Optional[str] = None
    missing_info_request: Optional[str] = None
    assigned_reviewer_id: Optional[str] = None
    run_analyze: bool = False


class ManagedUserPublic(BaseModel):
    """User as returned by the API: never carries a password or hash."""

    model_config = ConfigDict(extra="forbid")

    email: str
    role: ManagedRole
    clinic_id: Optional[str] = None
    display_name: Optional[str] = None
    active: bool = True
    # None for rows written before these fields existed.
    created_at: Optional[datetime] = None
    last_login_at: Optional[datetime] = None
    # Issue #41. Defaults to True so rows written before this field existed, demo seeds and
    # admin-created users count as verified; only self-registration stores False.
    email_verified: bool = True
    email_verified_at: Optional[datetime] = None
    # Issue #107: two-step sign-in (TOTP) is on for this account.
    mfa_enabled: bool = False
    # Still on the temporary password someone else set; must choose their own at sign-in.
    must_change_password: bool = False
    # Radiologist on leave up to and including this day: new cases are not assigned automatically.
    away_until: Optional[date] = None


class ManagedUser(ManagedUserPublic):
    """Stored user record. Not an API response model; use :meth:`to_public`."""

    # scrypt hash from app.auth.passwords. The only credential that is persisted.
    password_hash: Optional[str] = None
    # Incremented on password change; invalidates existing access and refresh tokens.
    token_version: int = 0
    updated_at: Optional[datetime] = None
    # Legacy plaintext from rows written before password hashing. Read only so
    # WorkflowService can migrate it to ``password_hash`` at startup; never written.
    password: Optional[str] = None
    # Issue #107 — TOTP. Secrets are Fernet-sealed (app/auth/mfa_crypto.py), backup codes
    # are scrypt hashes; none of these ever leave the backend.
    mfa_secret_sealed: Optional[str] = None
    mfa_pending_sealed: Optional[str] = None
    mfa_enabled_at: Optional[datetime] = None
    mfa_last_step: Optional[int] = None
    mfa_backup_hashes: list[str] = Field(default_factory=list)

    def to_public(self) -> ManagedUserPublic:
        return ManagedUserPublic.model_validate(
            self.model_dump(
                exclude={
                    "password",
                    "password_hash",
                    "token_version",
                    "updated_at",
                    "mfa_secret_sealed",
                    "mfa_pending_sealed",
                    "mfa_enabled_at",
                    "mfa_last_step",
                    "mfa_backup_hashes",
                }
            )
        )


class ManagedUserCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: str = Field(min_length=3, max_length=120)
    # Strength is enforced by app.auth.passwords.password_policy_error (specific message).
    password: str = Field(min_length=1, max_length=200)
    role: ManagedRole
    clinic_id: Optional[str] = None
    display_name: Optional[str] = None
    # The admin picked a temporary password: the user must replace it at first sign-in.
    must_change_password: bool = False


class ManagedUserUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Optional[ManagedRole] = None
    clinic_id: Optional[str] = None
    display_name: Optional[str] = None
    active: Optional[bool] = None
    password: Optional[str] = Field(default=None, min_length=1, max_length=200)
    # Admin can only mark an address verified (e.g. confirmed by phone); never un-verify.
    email_verified: Optional[Literal[True]] = None


ClinicStaffRole = Literal["vet", "expert"]


class ClinicStaffUpdate(BaseModel):
    """Clinic owner corrects a team member's name or switches vet <-> radiologist."""

    model_config = ConfigDict(extra="forbid")

    display_name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    role: Optional[ClinicStaffRole] = None
    # Last day of a radiologist's leave; an explicit null ends it.
    away_until: Optional[date] = None


class ClinicStaffCreate(BaseModel):
    """Clinic owner adds a vet or radiologist to their own clinic."""

    model_config = ConfigDict(extra="forbid")

    display_name: str = Field(min_length=2, max_length=120)
    email: str = Field(min_length=3, max_length=120)
    role: ClinicStaffRole
    # Initial password the owner passes on; strength checked like every other password.
    password: str = Field(min_length=1, max_length=200)


class ClinicStaffStats(BaseModel):
    model_config = ConfigDict(extra="forbid")

    clinic_id: str
    # As it appears on reports; None until the clinic owner enters it.
    clinic_name: Optional[str] = None
    case_count: int = 0
    awaiting_review: int = 0
    approved: int = 0
    pending_submissions: int = 0
    staff: list[ManagedUserPublic] = Field(default_factory=list)


class PetHistoryEntry(BaseModel):
    """One chronological medical/imaging event for a pet (derived from live records)."""

    model_config = ConfigDict(extra="forbid")

    at: datetime
    kind: str
    title: str
    detail: Optional[str] = None
    case_id: Optional[str] = None
    submission_id: Optional[str] = None
    dicom_ingest_id: Optional[str] = None
    report_available: bool = False
    link_path: Optional[str] = None


class PetMedicalHistory(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pet: PetRecord
    clinical_notes: Optional[str] = None
    timeline: list[PetHistoryEntry] = Field(default_factory=list)
