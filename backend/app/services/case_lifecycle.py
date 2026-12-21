"""Assignment, review SLA warnings, load / cancel / hide / delete (part of CaseService)."""

from __future__ import annotations

import logging
import random
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable, TypeVar

from fastapi import HTTPException, status

from app.auth.principal import AuthPrincipal
from app.auth.rbac import CAP_CASE_WRITE
from app.auth.tenancy import assert_case_access
from app.clock import utcnow as _now
from app.http_errors import api_error
from app.review_sla import (
    OPEN_REVIEW_STATUSES,
    apply_review_sla,
    auto_assign_batch,
    clear_review_sla,
    remaining_seconds,
    sla_hours_for,
    warn_within_hours,
)
from app.schemas.case import (
    CaseAssignmentUpdate,
    CaseRecord,
)
from app.schemas.enums import (
    CaseLifecycleStatus,
)
from app.services.activity import append_activity
from app.services.care_alerts import reopen_follow_ups_done_by
from app.services.case_columns import CaseQuery
from app.services.case_erasure import erase_case_ingests
from app.services.case_errors import ConcurrentCaseUpdate, retry_on_conflict
from app.services.case_ids import canonicalize_case_id

if TYPE_CHECKING:
    from app.services.repository import CaseRepository

_log = logging.getLogger(__name__)


T = TypeVar("T")


class _NoChange:
    def __repr__(self) -> str:
        return "NO_CHANGE"


# Returned by a ``mutate_case`` callback when there is nothing to save.
NO_CHANGE: object = _NoChange()


if TYPE_CHECKING:
    from app.services.case_host import CaseHostMembers as _MixinBase
else:
    _MixinBase = object


class CaseLifecycleMixin(_MixinBase):
    """Lifecycle operations for CaseService."""

    # Provided by CaseService; declared here so the type checker sees them.
    _repo: CaseRepository
    _emit_audit: Callable[..., None]

    def update_assignment(
        self,
        case_id: str,
        payload: CaseAssignmentUpdate,
        *,
        principal: AuthPrincipal | None = None,
        activity_kind: str = "radiologist_assigned",
        activity_detail: str | None = None,
    ) -> CaseRecord:
        """``activity_kind`` / ``activity_detail`` name the timeline entry for a new radiologist
        (``/reassign`` logs one ``radiologist_reassigned`` entry with its reason, not two)."""
        case = self.get_case(case_id, principal=principal)
        prev_assignee = case.assigned_reviewer_id
        prev_priority = case.priority
        if payload.assigned_reviewer_id is not None:
            text = payload.assigned_reviewer_id.strip()
            case.assigned_reviewer_id = text or None
        if payload.priority is not None:
            case.priority = payload.priority
        actor = principal.subject if principal else "system"
        if case.assigned_reviewer_id and case.assigned_reviewer_id != prev_assignee:
            append_activity(
                case,
                kind=activity_kind,
                actor_subject=actor,
                detail=activity_detail or case.assigned_reviewer_id,
            )
        # Clearing the radiologist by hand must stick: automatic assignment leaves the case alone.
        cleared = prev_assignee is not None and not case.assigned_reviewer_id
        if cleared:
            append_activity(case, kind="radiologist_unassigned", actor_subject=actor, detail=prev_assignee)
        if case.status in OPEN_REVIEW_STATUSES or prev_priority != case.priority:
            apply_review_sla(case, auto_assign=not cleared)
        case.updated_at = _now()
        saved = self._repo.save_case(case)
        self._emit_audit("case.assign", principal=principal, resource=case_id)
        if saved.assigned_reviewer_id and saved.assigned_reviewer_id != prev_assignee:
            urgent = saved.priority in {"urgent", "stat"}
            hours = sla_hours_for(saved.priority)
            due_hint = (
                f" · yanıt süresi {hours} saat"
                if saved.review_due_at
                else ""
            )
            self._notify(
                recipient_subject=saved.assigned_reviewer_id,
                kind="urgent_assignment" if urgent else "radiologist_assigned",
                title="STAT atama" if saved.priority == "stat" else ("Acil atama" if urgent else "Radyolog ataması"),
                body=f"{saved.patient_name} · {saved.case_id}{due_hint}",
                link_path=f"/vakalar/{saved.case_id}/calisma",
                dedupe_key=f"radiologist_assigned:{saved.case_id}:{saved.assigned_reviewer_id}",
                case_id=saved.case_id,
                clinic_id=saved.clinic_id,
            )
        return saved

    def remind_reviewer(self, case_id: str, *, principal: AuthPrincipal, note: str | None = None) -> datetime:
        """Clinic owner nudges the radiologist assigned to an open case (at most once an hour)."""
        if principal.role != "clinic_owner":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=api_error("clinic_owner_only", "Only a clinic owner can send reminders."),
            )
        case = self.get_case(case_id, principal=principal)
        if case.status not in OPEN_REVIEW_STATUSES:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error("case_not_awaiting_report", "This case is not waiting for a report."),
            )
        reviewer = case.assigned_reviewer_id
        if not reviewer:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error("no_reviewer_assigned", "No radiologist is assigned to this case yet."),
            )
        now = _now()
        text = " ".join((note or "").split())[:280]
        body = f"{case.patient_name} · {case.case_id}: klinik yöneticisi raporu bekliyor."
        if text:
            body += f" Not: {text}"
        nsvc = getattr(self, "_notifications", None)
        sent = (
            nsvc.notify(
                recipient_subject=reviewer,
                kind="review_reminder",
                title="Rapor hatırlatması",
                body=body,
                link_path=f"/vakalar/{case.case_id}/calisma",
                dedupe_key=f"review_reminder:{case.case_id}:{now:%Y%m%d%H}",
                case_id=case.case_id,
                clinic_id=case.clinic_id,
            )
            if nsvc is not None
            else None
        )
        if sent is None:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=api_error("reminder_recent", "A reminder for this case was sent within the last hour."),
            )
        append_activity(case, kind="review_reminder", actor_subject=principal.subject, detail=reviewer)
        self._repo.save_case(case)
        self._emit_audit("case.review_reminder", principal=principal, resource=case.case_id)
        return now

    def _clinic_owner_subjects(self, clinic_id: str | None) -> list[str]:
        users = getattr(self, "_auth_users", None) or {}
        if not clinic_id:
            return []
        return sorted(
            email
            for email, rec in users.items()
            if getattr(rec, "role", None) == "clinic_owner" and getattr(rec, "clinic_id", None) == clinic_id
        )

    def _notify_clinic_owners_overdue(self, case, *, hours: float, overdue_s: float) -> int:
        """The clinic manager hears about a late report too, not only the radiologist."""
        owners = self._clinic_owner_subjects(case.clinic_id)
        overdue_h = max(1, int(overdue_s // 3600))
        reviewer = case.assigned_reviewer_id or "atanmamış"
        for owner in owners:
            self._notify(
                recipient_subject=owner,
                kind="sla_overdue",
                title="Rapor gecikti",
                body=(
                    f"{case.patient_name}: {hours} saatlik rapor süresi ~{overdue_h} sa aşıldı "
                    f"(radyolog: {reviewer})."
                ),
                link_path=f"/vakalar/{case.case_id}",
                dedupe_key=f"sla_overdue_owner:{case.case_id}:{owner}",
                case_id=case.case_id,
                clinic_id=case.clinic_id,
            )
        return len(owners)

    sla_sweep_interval_s: float = 60.0
    # Set while app.workers.scheduler runs the sweep; requests then never pay for it.
    sla_sweep_in_background: bool = False
    # Shared with the other workers (app.storage.leases); None = this process decides alone.
    leases: Any = None
    _sla_swept_at: float | None = None
    _sla_sweep_lock = threading.Lock()

    def _save_if_unchanged(self, case: CaseRecord) -> bool:
        """Background bookkeeping write: if a user changed the case meanwhile, skip it (the
        next sweep re-reads it) instead of failing or overwriting their change."""
        try:
            self._repo.save_case(case)
            return True
        except ConcurrentCaseUpdate:
            _log.info("sweep: %s changed meanwhile; skipped", case.case_id)
            return False

    def sweep_sla_if_due(self, *, background: bool = False) -> int:
        """Run the SLA sweep at most once per ``sla_sweep_interval_s`` (across all workers).

        Request paths call this as a fallback; it does nothing while the background scheduler
        runs. The sweep is idempotent (notifications are de-duplicated), so a second run after
        a crash or a lost lease only repeats harmless work.
        """
        if self.sla_sweep_in_background and not background:
            return 0
        mono = time.monotonic()
        with self._sla_sweep_lock:
            last = self._sla_swept_at
            if last is not None and mono - last < self.sla_sweep_interval_s:
                return 0
            self._sla_swept_at = mono
        if self.leases is not None and not self.leases.try_claim("sla_sweep", self.sla_sweep_interval_s):
            return 0  # another worker ran it within the interval
        return self.backfill_and_emit_sla_warnings()

    def backfill_and_emit_sla_warnings(self) -> int:
        """Backfill missing review_due_at and notify assignees when time is low/overdue."""
        # One read of the assignment policy, radiologists and load for the whole sweep (#272).
        with auto_assign_batch():
            return self._sweep_sla()

    def _sweep_sla(self) -> int:
        emitted = 0
        now = _now()
        # Only cases the sweep can act on: open reviews, plus closed ones that still carry a due
        # date to clear. Not the whole database.
        open_ids = {getattr(st, "value", st) for st in OPEN_REVIEW_STATUSES}
        repo = self._repo
        cases = repo.query_cases(CaseQuery(statuses=frozenset(open_ids)))
        seen = {c.case_id for c in cases}
        cases += [c for c in repo.query_cases(CaseQuery(has_review_due=True)) if c.case_id not in seen]
        for case in cases:
            if case.status not in OPEN_REVIEW_STATUSES:
                if clear_review_sla(case):
                    case.updated_at = now
                    self._save_if_unchanged(case)
                continue

            if apply_review_sla(case):
                case.updated_at = now
                if not self._save_if_unchanged(case):
                    continue

            rem = remaining_seconds(case, now=now)
            if rem is None:
                continue
            hours = sla_hours_for(case.priority)
            if rem <= 0:
                emitted += self._notify_clinic_owners_overdue(case, hours=hours, overdue_s=abs(rem))
            recipient = case.assigned_reviewer_id
            if not recipient:
                continue
            link = f"/vakalar/{case.case_id}/calisma"
            if rem <= 0:
                overdue_h = max(1, int(abs(rem) // 3600))
                self._notify(
                    recipient_subject=recipient,
                    kind="sla_overdue",
                    title="Yanıt süresi doldu",
                    body=(
                        f"{case.patient_name}: {hours} saatlik uzman yanıt süresi aşıldı "
                        f"(~{overdue_h} sa gecikme). Acil yanıt bekleniyor."
                    ),
                    link_path=link,
                    dedupe_key=f"sla_overdue:{case.case_id}",
                    case_id=case.case_id,
                    clinic_id=case.clinic_id,
                )
                emitted += 1
            elif rem <= warn_within_hours(case.priority) * 3600:
                left_h = max(1, int(rem // 3600))
                left_m = max(1, int(rem // 60))
                left_label = f"{left_h} saat" if rem >= 3600 else f"{left_m} dk"
                self._notify(
                    recipient_subject=recipient,
                    kind="sla_warning",
                    title="Yanıt süresi azalıyor",
                    body=(
                        f"{case.patient_name}: uzman yanıtına {left_label} kaldı "
                        f"({hours}s SLA · {case.priority})."
                    ),
                    link_path=link,
                    dedupe_key=f"sla_warning:{case.case_id}:{case.review_due_at.isoformat() if case.review_due_at else 'x'}",
                    case_id=case.case_id,
                    clinic_id=case.clinic_id,
                )
                emitted += 1
        care = getattr(self, "_emit_care_reminders", None)
        if care is not None:
            emitted += care(now)
        return emitted

    def get_case(self, case_id: str, *, principal: AuthPrincipal | None = None) -> CaseRecord:
        return self._get_case(case_id, principal=principal, audit=True)

    def mutate_case(
        self,
        case_id: str,
        apply: Callable[[CaseRecord], T],
        *,
        principal: AuthPrincipal | None = None,
        attempts: int = 8,
    ) -> tuple[CaseRecord, T]:
        """Read the case, ``apply`` a change, save it; if someone else saved the case in
        between, read it again and re-apply (the store refuses outdated writes).

        ``apply`` must only change the case (side effects go after this call); it is re-run
        on a retry. Returning ``NO_CHANGE`` skips the save. Access is checked on every read.
        """
        for attempt in range(attempts):
            case = self._get_case(case_id, principal=principal, audit=attempt == 0)
            result = apply(case)
            if result is NO_CHANGE:
                return case, result
            try:
                return self._repo.save_case(case), result
            except ConcurrentCaseUpdate:
                if attempt == attempts - 1:
                    _log.warning("mutate_case: %s still contended after %d attempts", case_id, attempts)
                    raise
                time.sleep(random.uniform(0, 0.004 * 2**attempt))
        raise AssertionError("unreachable")

    retry_on_conflict = staticmethod(retry_on_conflict)

    def _get_case(self, case_id: str, *, principal: AuthPrincipal | None, audit: bool) -> CaseRecord:
        case_id = canonicalize_case_id(case_id)
        case = self._repo.get_case(case_id)
        if case is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Case not found.")
        if principal is not None:
            assert_case_access(principal, case, isolation=self._tenant_isolation)
            if (
                principal.role == "owner"
                and principal.via == "jwt"
                and case.status != CaseLifecycleStatus.APPROVED
            ):
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Case not found.")
            if audit:
                self._emit_audit("case.read", principal=principal, resource=case_id)
            # Radiologist-only fields are filtered on the response (app.auth.visibility),
            # never here: services save what get_case returns.
        return case

    # Drafts that have not reached a radiologist yet (#78).
    CANCELLABLE_STATUSES = frozenset(
        {
            CaseLifecycleStatus.CREATED,
            CaseLifecycleStatus.AWAITING_CLASSIFICATION_CONFIRMATION,
            CaseLifecycleStatus.FAILED,
        }
    )

    def _load_for_change(self, case_id: str, principal: AuthPrincipal) -> CaseRecord:
        case_id = canonicalize_case_id(case_id)
        case = self._repo.get_case(case_id)
        if case is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Case not found.")
        assert_case_access(principal, case, isolation=self._tenant_isolation)
        return case

    # Sent and waiting for the specialist: the clinic may still withdraw it (a duplicate, the
    # wrong patient) while no specialist has saved or started the draft.
    WITHDRAWABLE_STATUSES = frozenset({CaseLifecycleStatus.AWAITING_REVIEW, CaseLifecycleStatus.MANUAL_REVIEW})

    @staticmethod
    def review_started(case: CaseRecord) -> bool:
        """A specialist has acted on the case. New cases carry ``review_started_at`` (set by every
        specialist report action). Cases from before it show it in what a specialist leaves
        behind: a review entry, an evidence or manual-start history entry, a second version, or a
        draft that was edited (the AI draft is
        created with equal times), started by hand, given verdicts, figures or a reviewer."""
        if case.review_started_at is not None or case.review_history:
            return True
        # Evidence review and a manual start leave history entries (case_evidence, init_manual_report).
        if any(a.kind.startswith("evidence_") or a.kind == "manual_report_init" for a in case.activity):
            return True
        # More than one version: a regeneration or a revision happened (safe side: refuse).
        if len(case.report_versions or []) > 1:
            return True
        draft = case.draft_report
        if draft is None:
            return False
        return (
            draft.updated_at > draft.created_at
            or draft.revision_notes == "manual-init"
            or bool(draft.warning_verdicts)
            or bool(draft.figure_specs)
            or draft.reviewed_by is not None
        )

    @classmethod
    def is_withdrawable(cls, case: CaseRecord) -> bool:
        draft = case.draft_report
        return (
            case.status in cls.WITHDRAWABLE_STATUSES
            and not cls.review_started(case)
            and not (draft is not None and draft.immutable)
        )

    @classmethod
    def is_cancellable(cls, case: CaseRecord) -> bool:
        if cls.is_withdrawable(case):
            return True
        if case.status not in cls.CANCELLABLE_STATUSES:
            return False
        # A failed case a radiologist already picked up is in their hands.
        return not case.assigned_reviewer_id and case.draft_report is None

    def cancel_case(self, case_id: str, reason: str, *, principal: AuthPrincipal) -> CaseRecord:
        """Mark a case as cancelled (kept, audited): a draft, or a sent case no specialist has
        started (``is_withdrawable``). The assigned specialist is told it left their list."""
        case = self._load_for_change(case_id, principal)
        if not (principal.can(CAP_CASE_WRITE) or principal.role == "admin"):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=api_error("case_cancel_forbidden", "Only the clinic can cancel a case."),
            )
        if case.status == CaseLifecycleStatus.CANCELLED:
            return case
        if not self.is_cancellable(case):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error(
                    "case_not_cancellable",
                    "Only drafts and sent cases no specialist has started can be cancelled.",
                ),
            )
        clean = " ".join(reason.split())
        with self._lock:
            latest = self._repo.get_case(case.case_id) or case
            if not self.is_cancellable(latest):  # the specialist started meanwhile
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=api_error(
                        "case_not_cancellable",
                        "Only drafts and sent cases no specialist has started can be cancelled.",
                    ),
                )
            withdrawn = latest.status in self.WITHDRAWABLE_STATUSES
            latest.status = CaseLifecycleStatus.CANCELLED
            latest.cancelled_at = _now()
            latest.cancelled_by = principal.subject
            latest.cancel_reason = clean
            latest.updated_at = latest.cancelled_at
            append_activity(latest, kind="case_cancelled", actor_subject=principal.subject, detail=clean)
            saved = self._repo.save_case(latest)
        self._emit_audit("case.cancel", principal=principal, resource=saved.case_id, detail=clean)
        reviewer = saved.assigned_reviewer_id
        if withdrawn and reviewer and reviewer != principal.subject:
            self._notify(
                recipient_subject=reviewer,
                kind="case_withdrawn",
                title="Vaka klinik tarafından geri çekildi",
                body="Bu vaka artık listenizde değil.",
                link_path=f"/vakalar/{saved.case_id}",
                dedupe_key=f"case_withdrawn:{saved.case_id}:{reviewer}",
                case_id=saved.case_id,
                clinic_id=saved.clinic_id,
            )
        return saved

    def hide_case(self, case_id: str, *, principal: AuthPrincipal) -> None:
        """"Listemden gizle": remove the case from this user's own lists; the record is kept."""
        case = self._load_for_change(case_id, principal)
        subject = principal.subject.strip().lower()
        with self._lock:
            latest = self._repo.get_case(case.case_id) or case
            if subject not in latest.hidden_for:
                latest.hidden_for = [*latest.hidden_for, subject]
                latest.updated_at = _now()
                self._repo.save_case(latest)
        self._emit_audit("case.hide", principal=principal, resource=case.case_id)

    def delete_case(self, case_id: str, *, principal: AuthPrincipal, reason: str | None = None) -> None:
        """Permanent delete — administrators only, with a reason (e.g. a KVKK erasure request)."""
        case = self._load_for_change(case_id, principal)
        if principal.role not in {"admin", "service"}:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=api_error(
                    "case_delete_admin_only",
                    "Only an administrator can permanently delete a case. Cancel the draft instead.",
                ),
            )
        clean = " ".join((reason or "").split())
        if len(clean) < 3:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=api_error("case_delete_reason_required", "A reason is required for permanent deletion."),
            )
        case_id = case.case_id
        # Uploaded bytes and ingestion records first: once the case row is gone nothing
        # points at them any more, and retention keeps linked ingests forever (#339).
        erased = erase_case_ingests(self._repo, getattr(self, "_quarantine", None), case)
        self._repo.delete_case(case_id)
        reopen_follow_ups_done_by(self._repo, case)
        tokens = getattr(self, "_report_view_tokens", None)
        if tokens is not None:
            tokens.revoke_case(case_id)  # type: ignore[attr-defined]
        notifications = getattr(self, "_notifications", None)
        if notifications is not None and hasattr(notifications, "delete_for_case"):
            notifications.delete_for_case(case_id)
        quarantine = getattr(self, "_quarantine", None)
        if quarantine is not None:
            # Cached VLM answers hold the case's findings in plain text: they go with the case.
            from app.models.vlm_result_cache import VlmBatchResultCache

            try:
                VlmBatchResultCache(Path(quarantine.root) / "_vlm_batch_cache").delete_case(case_id)
            except Exception:  # noqa: BLE001 — leftover files must not block the delete
                _log.warning("delete_case: VLM cache not removed", exc_info=True)
        store = self._evidence_store
        if store is not None and hasattr(store, "delete_case_artifacts"):
            try:
                store.delete_case_artifacts(case_id)  # type: ignore[union-attr]
            except Exception:  # noqa: BLE001 — leftover files must not block the delete
                _log.warning("delete_case: ignored error", exc_info=True)
        self._emit_audit("case.delete", principal=principal, resource=case_id, detail=clean)
        # Ids only: which upload folders went, and any that must be removed by hand.
        self._emit_audit("case.delete_files", principal=principal, resource=case_id, detail=erased.summary())
