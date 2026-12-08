"""Peer review ("ikinci okuma"): radiologist quality control on approved reports.

A clinic sets what share of its approved reports a second radiologist re-reads. The pick is
deterministic per report version (hash), so it is fair, auditable and testable. The clinic
manager or the approving radiologist can also ask for a second read of any approved report.

The second radiologist scores agreement:

* ``agree``  — no difference
* ``minor``  — a difference without clinical consequence (original radiologist is told)
* ``major``  — a clinically important difference (clinic manager and original radiologist
  are told at once)

Peer review is internal QA: the approved report is never changed by it (a correction goes
through the normal revision flow) and the referring vet never sees it
(``app.auth.visibility``).
"""

from __future__ import annotations

import hashlib
import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Literal, Optional

from fastapi import HTTPException, status
from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.auth.principal import AuthPrincipal
from app.auth.tenancy import can_access_owned
from app.http_errors import api_error
from app.schemas.case import CaseRecord, PeerReview, PeerReviewScore
from app.schemas.enums import AnatomicalRegion, CaseLifecycleStatus, Modality, Species
from app.services.activity import append_activity
from app.services.case_columns import CaseQuery

SETTINGS_PREFIX = "peer_review:"
RATE_CHOICES = (0, 5, 10, 20, 50, 100)

_log = logging.getLogger(__name__)


def _now() -> datetime:
    return datetime.now(timezone.utc)


class PeerReviewPolicy(BaseModel):
    model_config = ConfigDict(extra="forbid")

    rate_percent: int = Field(default=0, ge=0, le=100)

    @model_validator(mode="after")
    def _known_rate(self) -> "PeerReviewPolicy":
        if self.rate_percent not in RATE_CHOICES:
            raise ValueError(f"rate_percent must be one of {RATE_CHOICES}")
        return self


class PeerReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reviewer_id: Optional[str] = Field(default=None, max_length=120)


class PeerReviewSubmit(BaseModel):
    model_config = ConfigDict(extra="forbid")

    score: PeerReviewScore
    comment: Optional[str] = Field(default=None, max_length=1000)

    @model_validator(mode="after")
    def _explain_differences(self) -> "PeerReviewSubmit":
        text = " ".join((self.comment or "").split())
        if self.score != "agree" and len(text) < 5:
            raise ValueError("A difference needs a short explanation.")
        self.comment = text or None
        return self


class PeerReviewItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    case_id: str
    patient_name: str
    species: Species
    modality: Modality
    anatomical_region: AnatomicalRegion
    report_version: int
    original_reviewer_id: Optional[str] = None
    source: Literal["sampled", "requested"]
    assigned_at: datetime


class PeerReviewResult(PeerReviewItem):
    """A finished second read, for the clinic manager's drill-down."""

    reviewer_id: str
    score: PeerReviewScore
    comment: Optional[str] = None
    completed_at: datetime


def sampled(case_id: str, version: int, rate_percent: int) -> bool:
    """Deterministic pick: the same report version is always in or out of the sample."""
    if rate_percent <= 0:
        return False
    if rate_percent >= 100:
        return True
    digest = hashlib.sha256(f"{case_id}:v{version}".encode()).hexdigest()
    return int(digest[:8], 16) % 100 < rate_percent


def approver_of(case: CaseRecord) -> Optional[str]:
    for v in reversed(case.report_versions or []):
        who = getattr(v, "reviewed_by", None)
        if who:
            return str(who).strip().lower()
    return (case.assigned_reviewer_id or "").strip().lower() or None


class PeerReviewService:
    def __init__(
        self,
        settings_store: Any,
        repo: Any,
        assigner: Any,
        *,
        notifications: Any = None,
        clinic_owners: Any = None,
        tenant_isolation: bool = True,
    ) -> None:
        self._settings = settings_store
        self._repo = repo
        self._assigner = assigner
        self._notifications = notifications
        # Callable clinic_id -> list of clinic owner subjects.
        self._clinic_owners: Callable[[Optional[str]], list[str]] = clinic_owners or (lambda _clinic: [])
        self._isolation = tenant_isolation

    # ----------------------------------------------------------------- policy
    def policy(self, clinic_id: str) -> PeerReviewPolicy:
        raw = self._settings.get(SETTINGS_PREFIX + clinic_id)
        if not raw:
            return PeerReviewPolicy()
        try:
            return PeerReviewPolicy.model_validate(raw)
        except ValueError:
            _log.warning("Stored peer review policy for a clinic is invalid; ignoring it.")
            return PeerReviewPolicy()

    def save_policy(self, clinic_id: str, policy: PeerReviewPolicy, *, actor: str) -> PeerReviewPolicy:
        self._settings.set(SETTINGS_PREFIX + clinic_id, policy.model_dump(mode="json"), updated_by=actor)
        return policy

    # ------------------------------------------------------------- assignment
    def _open_load(self) -> dict[str, int]:
        load: dict[str, int] = {}
        for c in self._repo.query_cases(CaseQuery(has_open_peer_review=True)):
            pr = c.peer_review
            if pr is not None and pr.completed_at is None:
                load[pr.reviewer_id] = load.get(pr.reviewer_id, 0) + 1
        return load

    def _pick_reviewer(self, case: CaseRecord, original: Optional[str]) -> Optional[str]:
        others = [r for r in self._assigner.clinic_peers(case) if r.lower() != (original or "")]
        if not others:
            return None
        load = self._open_load()
        return sorted(others, key=lambda r: (load.get(r, 0), r))[0]

    def _assign(
        self, case: CaseRecord, reviewer: str, *, source: str, requested_by: Optional[str] = None
    ) -> CaseRecord:
        version = case.current_report_version or (case.draft_report.version if case.draft_report else 1)
        original = approver_of(case)
        case.peer_review = PeerReview(
            reviewer_id=reviewer,
            report_version=int(version),
            original_reviewer_id=original,
            source=source,  # type: ignore[arg-type]
            requested_by=requested_by,
        )
        append_activity(case, kind="peer_review_assigned", actor_subject=requested_by or "system", detail=reviewer)
        saved = self._repo.save_case(case)
        self._notify(
            recipient_subject=reviewer,
            kind="peer_review_assigned",
            title="İkinci okuma isteği",
            body=f"{saved.patient_name}: onaylı raporu kalite kontrolü için okuyun.",
            link_path=f"/vakalar/{saved.case_id}",
            dedupe_key=f"peer_review_assigned:{saved.case_id}:v{version}:{reviewer}",
            case_id=saved.case_id,
            clinic_id=saved.clinic_id,
        )
        return saved

    def on_approved(self, case: CaseRecord) -> CaseRecord:
        """After an approval: put the report into the clinic's sample (or not)."""
        if case.status != CaseLifecycleStatus.APPROVED or not case.clinic_id:
            return case
        if case.peer_review is not None and case.peer_review.completed_at is None:
            return case
        version = int(case.current_report_version or 1)
        if case.peer_review is not None and case.peer_review.report_version == version:
            return case
        rate = self.policy(case.clinic_id).rate_percent
        if not sampled(case.case_id, version, rate):
            return case
        reviewer = self._pick_reviewer(case, approver_of(case))
        if reviewer is None:
            return case  # a one-radiologist clinic has nobody to ask
        return self._assign(case, reviewer, source="sampled")

    def request(self, case: CaseRecord, payload: PeerReviewRequest, *, principal: AuthPrincipal) -> CaseRecord:
        if principal.via != "disabled" and principal.role not in {"clinic_owner", "expert", "admin"}:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=api_error("peer_review_not_allowed", "İkinci okumayı klinik yöneticisi veya radyolog isteyebilir."),
            )
        if case.status != CaseLifecycleStatus.APPROVED:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error("peer_review_needs_approved", "İkinci okuma yalnız onaylı raporda istenebilir."),
            )
        if case.peer_review is not None and case.peer_review.completed_at is None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error("peer_review_open", "Bu rapor zaten ikinci okumada."),
            )
        original = approver_of(case)
        wanted = (payload.reviewer_id or "").strip().lower()
        if wanted:
            if wanted == original or wanted not in {r.lower() for r in self._assigner.clinic_peers(case)}:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=api_error("peer_reviewer_not_allowed", "Bu radyolog bu raporu ikinci kez okuyamaz."),
                )
            reviewer: Optional[str] = wanted
        else:
            reviewer = self._pick_reviewer(case, original)
        if reviewer is None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error("no_peer_reviewer", "Klinikte raporu ikinci kez okuyacak başka radyolog yok."),
            )
        return self._assign(case, reviewer, source="requested", requested_by=principal.subject)

    # ----------------------------------------------------------------- review
    def queue(self, *, principal: AuthPrincipal) -> list[PeerReviewItem]:
        me = principal.subject.strip().lower()
        items: list[PeerReviewItem] = []
        for c in self._repo.query_cases(CaseQuery(peer_reviewer_open=me)):
            pr = c.peer_review
            if pr is None or pr.completed_at is not None or pr.reviewer_id.lower() != me:
                continue
            if not can_access_owned(principal, c, isolation=self._isolation):
                continue
            items.append(
                PeerReviewItem(
                    case_id=c.case_id,
                    patient_name=c.patient_name,
                    species=c.species,
                    modality=c.modality,
                    anatomical_region=c.anatomical_region,
                    report_version=pr.report_version,
                    original_reviewer_id=pr.original_reviewer_id,
                    source=pr.source,
                    assigned_at=pr.assigned_at,
                )
            )
        items.sort(key=lambda i: i.assigned_at)
        return items

    def results(
        self, clinic_id: str, *, radiologist: Optional[str] = None, days: int = 90, differences_only: bool = True
    ) -> list[PeerReviewResult]:
        """Finished second reads in one clinic (newest first), optionally for one original radiologist."""
        since = datetime.now(timezone.utc) - timedelta(days=days)
        who = (radiologist or "").strip().lower()
        out: list[PeerReviewResult] = []
        query = CaseQuery(clinic_ids=frozenset({clinic_id}), peer_completed_after=since.isoformat())
        for c in self._repo.query_cases(query):
            pr = c.peer_review
            if c.clinic_id != clinic_id or pr is None or pr.completed_at is None or pr.score is None:
                continue
            if pr.completed_at < since or (differences_only and pr.score == "agree"):
                continue
            if who and (pr.original_reviewer_id or "").lower() != who:
                continue
            out.append(
                PeerReviewResult(
                    case_id=c.case_id,
                    patient_name=c.patient_name,
                    species=c.species,
                    modality=c.modality,
                    anatomical_region=c.anatomical_region,
                    report_version=pr.report_version,
                    original_reviewer_id=pr.original_reviewer_id,
                    source=pr.source,
                    assigned_at=pr.assigned_at,
                    reviewer_id=pr.reviewer_id,
                    score=pr.score,
                    comment=pr.comment,
                    completed_at=pr.completed_at,
                )
            )
        out.sort(key=lambda r: r.completed_at, reverse=True)
        return out[:200]

    def submit(self, case: CaseRecord, payload: PeerReviewSubmit, *, principal: AuthPrincipal) -> CaseRecord:
        pr = case.peer_review
        if pr is None or (principal.via != "disabled" and pr.reviewer_id.lower() != principal.subject.lower()):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=api_error("not_peer_reviewer", "Bu ikinci okuma size atanmadı."),
            )
        if pr.completed_at is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error("peer_review_done", "Bu ikinci okuma tamamlandı."),
            )
        case.peer_review = pr.model_copy(
            update={"score": payload.score, "comment": payload.comment, "completed_at": _now()}
        )
        append_activity(case, kind="peer_review_completed", actor_subject=principal.subject, detail=payload.score)
        saved = self._repo.save_case(case)
        if payload.score != "agree":
            recipients = {pr.original_reviewer_id} if pr.original_reviewer_id else set()
            if payload.score == "major":
                recipients |= set(self._clinic_owners(saved.clinic_id))
            title = "İkinci okumada önemli farklılık" if payload.score == "major" else "İkinci okumada küçük farklılık"
            for who in sorted(r for r in recipients if r and r != principal.subject):
                self._notify(
                    recipient_subject=who,
                    kind="peer_review_result",
                    title=title,
                    body=f"{saved.patient_name}: {payload.comment or ''}"[:300],
                    link_path=f"/vakalar/{saved.case_id}",
                    dedupe_key=f"peer_review_result:{saved.case_id}:v{pr.report_version}:{who}",
                    case_id=saved.case_id,
                    clinic_id=saved.clinic_id,
                )
        return saved

    def _notify(self, **kwargs: Any) -> None:
        if self._notifications is not None:
            self._notifications.notify(**kwargs)


class PeerStats(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reviewed_90d: int = 0
    minor_90d: int = 0
    major_90d: int = 0


def peer_stats_by_radiologist(cases: list[Any], *, now: datetime) -> dict[str, PeerStats]:
    """Completed second reads in the last 90 days, keyed by the original radiologist."""
    out: dict[str, PeerStats] = {}
    since = now - timedelta(days=90)
    for c in cases:
        pr = getattr(c, "peer_review", None)
        if pr is None or pr.completed_at is None or pr.completed_at < since or not pr.original_reviewer_id:
            continue
        row = out.setdefault(pr.original_reviewer_id.lower(), PeerStats())
        row.reviewed_90d += 1
        row.minor_90d += pr.score == "minor"
        row.major_90d += pr.score == "major"
    return out
