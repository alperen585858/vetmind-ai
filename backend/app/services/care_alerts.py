"""Critical-result communication and follow-up imaging recall.

Two things a radiologist can attach to an approved report:

* **Critical finding** — an urgent result. The referring vet gets an immediate notice and the
  case shows a red banner until someone at the clinic confirms they read it. Unconfirmed after
  ``CRITICAL_ESCALATE_AFTER`` the clinic owners are told as well.
* **Follow-up plan** — "kontrol çekimi N hafta sonra". The clinic sees open follow-ups (due
  soon / overdue) and the vet is reminded on the due date. A follow-up counts as done as soon as
  a newer study is sent for the same animal; the vet can also close it ("gerek yok").
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any, Iterable, Literal, Optional, Sequence

from fastapi import HTTPException, status
from pydantic import BaseModel, ConfigDict, Field

from app.auth.principal import AuthPrincipal
from app.clock import utcnow as _now
from app.dicom.study_date import parse_study_date
from app.http_errors import api_error
from app.schemas.case import (
    CaseOutcome,
    CaseOutcomeUpdate,
    CaseRecord,
    CaseSummary,
    CriticalFinding,
    FollowUpPlan,
    ReviewFeedback,
)
from app.schemas.enums import AnatomicalRegion, CaseLifecycleStatus, Modality, Species
from app.services.activity import append_activity
from app.services.case_columns import CaseQuery
from app.services.case_recipients import submitting_vet
from app.services.peer_review import approver_of
from app.services.report_email import deliver_critical_withdrawn_email

_log = logging.getLogger(__name__)

CRITICAL_ESCALATE_AFTER = timedelta(hours=1)
DUE_SOON_DAYS = 7
# Roles at the referring clinic who may confirm a critical result.
ACK_ROLES = frozenset({"vet", "clinic_owner", "admin", "demo"})
# Only a specialist says a result is urgent, so only a specialist takes that back.
WITHDRAW_ROLES = frozenset({"expert", "demo"})
# Only the referring clinic knows how a case ended (surgery, pathology, course): not the
# platform admin, not the radiologist who would grade their own report.
OUTCOME_ROLES = frozenset({"vet", "clinic_owner", "demo"})

_OUTCOME_LINES = {
    "matches": "klinik sonucun raporla uyumlu olduğunu bildirdi.",
    "partly": "klinik sonucun raporla kısmen uyumlu olduğunu bildirdi.",
    "differs": "klinik sonucun rapordan farklı olduğunu bildirdi.",
    "unclear": "klinik sonucu bildirdi.",
}

FollowUpState = Literal["overdue", "due_soon", "scheduled"]



def _clean(text: Optional[str]) -> str:
    return " ".join((text or "").split())


def apply_approval_care(
    case: CaseRecord, feedback: ReviewFeedback, *, report_version: int, now: datetime
) -> None:
    """Copy the approval's critical flag / follow-up recommendation onto the case.

    A later approval without a flag leaves an earlier one in place: a revised report does not
    make an already-communicated urgent result disappear.
    """
    note = _clean(feedback.critical_note)
    if note:
        if case.critical_finding is not None:
            case.earlier_critical_findings.append(case.critical_finding)
        case.critical_finding = CriticalFinding(
            note=note[:500],
            flagged_by=feedback.reviewer_id,
            flagged_at=now,
            report_version=report_version,
        )
        append_activity(case, kind="critical_finding", actor_subject=feedback.reviewer_id, detail=note[:280])
    if feedback.follow_up_weeks:
        weeks = int(feedback.follow_up_weeks)
        reason = _clean(feedback.follow_up_reason)[:300] or None
        case.follow_up = FollowUpPlan(
            due_date=(now + timedelta(weeks=weeks)).date(),
            weeks=weeks,
            reason=reason,
            set_by=feedback.reviewer_id,
            set_at=now,
        )
        append_activity(
            case,
            kind="follow_up_planned",
            actor_subject=feedback.reviewer_id,
            detail=f"{weeks} hafta" + (f" · {reason}" if reason else ""),
        )


def urgent_note_for(case: CaseRecord, version: int) -> CriticalFinding | None:
    """The urgent flag that stood when this report version was approved. A later version without a flag
    of its own still carries it: an addendum does not make an urgent result disappear. A withdrawn flag
    stays on the reports that were approved with it and is on none after that."""
    flags = [*case.earlier_critical_findings, *([case.critical_finding] if case.critical_finding else [])]
    known = [cf for cf in flags if cf.report_version is not None and cf.report_version <= version]
    last = max(known, key=lambda cf: cf.report_version or 0, default=None)
    if last is not None and last.withdrawn_at is not None and version > (last.withdrawn_after_version or 0):
        return None
    return last


def critical_recipients(case: CaseRecord) -> list[str]:
    """Who hears about an urgent result first: the vet who sent the study."""
    return submitting_vet(case)


def critical_open(case: CaseRecord | CaseSummary) -> bool:
    return case.critical_finding is not None and case.critical_finding.acknowledged_at is None


def _patient_key(case: CaseRecord | CaseSummary) -> tuple[str, ...]:
    if case.patient_id:
        return ("id", case.patient_id)
    species = case.species.value if hasattr(case.species, "value") else str(case.species)
    return ("name", case.clinic_id or "", _clean(case.patient_name).casefold(), species)


@dataclass(frozen=True)
class _Later:
    case_id: str
    created_at: datetime
    region: str
    study_day: date | None = None


def _summaries(repo: Any, query: CaseQuery) -> list[CaseSummary]:
    from app.services.case_columns import summary_from_projection

    return [summary_from_projection(p) for p in repo.query_summaries(query)]


def _later_candidates(
    repo: Any, scope: Any, open_items: Sequence[CaseRecord | CaseSummary]
) -> list[CaseRecord]:
    """Read only possible newer cases of patients with open plans.

    The summary projection does not contain the raw DICOM StudyDate. Use complete records
    for these bounded, indexed queries, so older existing studies need no projection backfill.
    """
    plans = [c for c in open_items if c.follow_up is not None]
    if not plans:
        return []
    out: list[CaseRecord] = []
    linked = [c for c in plans if c.patient_id]
    if linked:
        ids = frozenset(c.patient_id for c in linked if c.patient_id)
        since = min(c.follow_up.set_at for c in linked if c.follow_up is not None)
        out += repo.query_cases(CaseQuery(scope=scope, patient_ids=ids, created_after=since.isoformat()))
    by_name = [c for c in plans if not c.patient_id]
    if by_name:
        since = min(c.follow_up.set_at for c in by_name if c.follow_up is not None)
        out += repo.query_cases(CaseQuery(scope=scope, has_patient_id=False, created_after=since.isoformat()))
    return out


# A draft that was never sent (or a cancelled one) is not a control study (#293).
_NOT_A_STUDY = frozenset(
    {
        CaseLifecycleStatus.CREATED.value,
        CaseLifecycleStatus.AWAITING_CLASSIFICATION_CONFIRMATION.value,
        CaseLifecycleStatus.CANCELLED.value,
    }
)


def _value(v: object) -> str:
    return str(v.value) if hasattr(v, "value") else str(v)


def later_study_index(cases: Iterable[CaseRecord | CaseSummary]) -> dict[tuple[str, ...], list[_Later]]:
    index: dict[tuple[str, ...], list[_Later]] = {}
    for c in cases:
        if _value(c.status) in _NOT_A_STUDY or getattr(c, "cancelled_at", None) is not None:
            continue
        raw = c.dicom_study.study_date if isinstance(c, CaseRecord) and c.dicom_study else None
        index.setdefault(_patient_key(c), []).append(
            _Later(c.case_id, c.created_at, _value(c.anatomical_region), parse_study_date(raw))
        )
    return index


def follow_up_done_by(case: CaseRecord | CaseSummary, index: dict[tuple[str, ...], list[_Later]]) -> Optional[str]:
    """Case id of the newer study that fulfils this follow-up, if any: a study of the same
    animal and body region, sent after the plan was set. Drafts and other regions do not count."""
    plan = case.follow_up
    if plan is None:
        return None
    if plan.done_by_case_id:
        return plan.done_by_case_id
    region = _value(case.anatomical_region)
    for later in index.get(_patient_key(case), []):
        if later.case_id == case.case_id or later.created_at <= plan.set_at or later.region != region:
            continue
        # A valid acquisition day before the recommendation cannot be its control study.
        # DA has no time: same-day and unknown/invalid dates retain the sent-time rule.
        if later.study_day is not None and later.study_day < plan.set_at.date():
            continue
        return later.case_id
    return None


def reopen_follow_ups_done_by(repo: Any, gone: CaseRecord) -> int:
    """``gone`` was deleted: a plan it was recorded as fulfilling is open again (back in
    care_open), so the next sweep looks for another control study or reminds the vet.
    Never raises: the delete itself has already happened."""
    from app.services.case_errors import ConcurrentCaseUpdate

    try:
        if gone.patient_id:
            query = CaseQuery(patient_ids=frozenset({gone.patient_id}))
        else:
            query = CaseQuery(has_patient_id=False, clinic_ids=frozenset({gone.clinic_id}) if gone.clinic_id else None)
        ids = [c.case_id for c in repo.query_cases(query) if c.follow_up and c.follow_up.done_by_case_id == gone.case_id]
    except Exception:  # noqa: BLE001
        _log.warning("could not look up follow-up plans after a case delete", exc_info=True)
        return 0
    reopened = 0
    for case_id in ids:
        for _attempt in range(5):  # re-read on a concurrent save, like mutate_case
            try:
                c = repo.get_case(case_id)
                plan = c.follow_up if c is not None else None
                if plan is None or plan.done_by_case_id != gone.case_id:
                    break
                c.follow_up = plan.model_copy(update={"done_by_case_id": None, "done_at": None})
                repo.save_case(c)
                reopened += 1
                break
            except ConcurrentCaseUpdate:
                continue
            except Exception:  # noqa: BLE001
                _log.warning("could not reopen a follow-up plan after a case delete", exc_info=True)
                break
    return reopened


def follow_up_state(plan: FollowUpPlan, today: date) -> FollowUpState:
    if plan.due_date <= today:
        return "overdue"
    if (plan.due_date - today).days <= DUE_SOON_DAYS:
        return "due_soon"
    return "scheduled"


class CriticalItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    case_id: str
    patient_name: str
    species: Species
    modality: Modality
    anatomical_region: AnatomicalRegion
    note: str
    flagged_by: str
    flagged_at: datetime


class FollowUpItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    case_id: str
    patient_name: str
    patient_id: Optional[str] = None
    species: Species
    modality: Modality
    anatomical_region: AnatomicalRegion
    due_date: date
    weeks: int
    reason: Optional[str] = None
    set_by: str
    state: FollowUpState
    days_left: int


class CareOverview(BaseModel):
    """Everything on the referring side's "to do" list: urgent results and due follow-ups."""

    model_config = ConfigDict(extra="forbid")

    critical: list[CriticalItem] = Field(default_factory=list)
    follow_ups: list[FollowUpItem] = Field(default_factory=list)


class FollowUpDismiss(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: Optional[str] = Field(default=None, max_length=300)


class CriticalWithdraw(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(min_length=10, max_length=300)


class CareAlertsMixin:
    """Mixed into CaseService (needs ``_repo``, ``get_case``, ``_notify``, ``_emit_audit``)."""

    def care_overview(self, *, principal: AuthPrincipal | None = None, today: date | None = None) -> CareOverview:
        from app.auth.tenancy import can_access_owned

        today = today or _now().date()
        from app.services.case_columns import scope_for_principal

        isolation = self._tenant_isolation  # type: ignore[attr-defined]
        scope = scope_for_principal(principal, isolation=isolation)
        # Only open items are loaded (indexed care_open), then the later studies of just those
        # patients — not the clinic's whole history.
        visible = [
            s
            for s in _summaries(self._repo, CaseQuery(scope=scope, care_open=True))  # type: ignore[attr-defined]
            if principal is None or can_access_owned(principal, s, isolation=isolation)
        ]
        index = later_study_index(_later_candidates(self._repo, scope, visible))  # type: ignore[attr-defined]
        out = CareOverview()
        for c in visible:
            if c.status != CaseLifecycleStatus.APPROVED:
                continue
            if critical_open(c):
                cf = c.critical_finding
                assert cf is not None
                out.critical.append(
                    CriticalItem(
                        case_id=c.case_id,
                        patient_name=c.patient_name,
                        species=c.species,
                        modality=c.modality,
                        anatomical_region=c.anatomical_region,
                        note=cf.note,
                        flagged_by=cf.flagged_by,
                        flagged_at=cf.flagged_at,
                    )
                )
            plan = c.follow_up
            if plan is None or plan.dismissed_at is not None or follow_up_done_by(c, index):
                continue
            out.follow_ups.append(
                FollowUpItem(
                    case_id=c.case_id,
                    patient_name=c.patient_name,
                    patient_id=c.patient_id,
                    species=c.species,
                    modality=c.modality,
                    anatomical_region=c.anatomical_region,
                    due_date=plan.due_date,
                    weeks=plan.weeks,
                    reason=plan.reason,
                    set_by=plan.set_by,
                    state=follow_up_state(plan, today),
                    days_left=(plan.due_date - today).days,
                )
            )
        out.critical.sort(key=lambda i: i.flagged_at)
        out.follow_ups.sort(key=lambda i: i.due_date)
        return out

    def _require_referring_side(self, principal: AuthPrincipal) -> None:
        if principal.via != "disabled" and principal.role not in ACK_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=api_error("care_not_allowed", "Bu işlemi gönderen klinik yapabilir."),
            )

    def acknowledge_critical(self, case_id: str, *, principal: AuthPrincipal) -> CaseRecord:
        case = self.get_case(case_id, principal=principal)  # type: ignore[attr-defined]
        self._require_referring_side(principal)
        cf = case.critical_finding
        if cf is None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error("no_critical_finding", "Bu vakada kritik bulgu işareti yok."),
            )
        if cf.acknowledged_at is not None:
            return case  # idempotent: a second click changes nothing
        now = _now()
        case.critical_finding = cf.model_copy(update={"acknowledged_by": principal.subject, "acknowledged_at": now})
        append_activity(case, kind="critical_acknowledged", actor_subject=principal.subject)
        case.updated_at = now
        saved = self._repo.save_case(case)  # type: ignore[attr-defined]
        self._emit_audit("case.critical_ack", principal=principal, resource=case.case_id)  # type: ignore[attr-defined]
        if cf.flagged_by and cf.flagged_by != principal.subject:
            self._notify(  # type: ignore[attr-defined]
                recipient_subject=cf.flagged_by,
                kind="critical_acknowledged",
                title="Kritik bulgu okundu",
                body=f"{saved.patient_name}: klinik kritik bulguyu okudu.",
                link_path=f"/vakalar/{saved.case_id}/calisma",
                dedupe_key=f"critical_ack:{saved.case_id}:{cf.flagged_at.isoformat()}",
                case_id=saved.case_id,
                clinic_id=saved.clinic_id,
            )
        return saved

    def withdraw_critical(self, case_id: str, payload: CriticalWithdraw, *, principal: AuthPrincipal) -> CaseRecord:
        """A specialist takes back an urgent flag given by mistake. The case stops warning at once and
        everyone who was told hears it; approved reports keep the note and say it was withdrawn."""
        if principal.via != "disabled" and principal.role not in WITHDRAW_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=api_error("critical_withdraw_not_allowed", "Acil işaretini yalnız uzman geri çekebilir."),
            )
        reason = _clean(payload.reason)
        if len(reason) < 10:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=api_error("critical_withdraw_reason", "Gerekçe en az 10 karakter olmalı."),
            )
        now = _now()

        def apply(case: CaseRecord) -> CriticalFinding:
            cf = case.critical_finding
            if cf is None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=api_error("no_critical_finding", "Bu vakada kritik bulgu işareti yok."),
                )
            approved = [v.version for v in case.report_versions if v.immutable]
            case.earlier_critical_findings.append(
                cf.model_copy(
                    update={
                        "withdrawn_by": principal.subject,
                        "withdrawn_at": now,
                        "withdrawn_reason": reason,
                        "withdrawn_after_version": max([cf.report_version or 0, *approved]),
                    }
                )
            )
            case.critical_finding = None
            append_activity(case, kind="critical_withdrawn", actor_subject=principal.subject, detail=reason)
            case.updated_at = now
            return cf

        saved, cf = self.mutate_case(case_id, apply, principal=principal)  # type: ignore[attr-defined]
        self._emit_audit("case.critical_withdraw", principal=principal, resource=case_id)  # type: ignore[attr-defined]
        told = set(critical_recipients(saved))
        # The owners were warned if the flag stood unread that long, also when it was read later.
        if (cf.acknowledged_at or now) - cf.flagged_at >= CRITICAL_ESCALATE_AFTER:
            told.update(self._clinic_owner_subjects(saved.clinic_id))  # type: ignore[attr-defined]
        if cf.acknowledged_by:
            told.add(cf.acknowledged_by)
        for recipient in sorted(told - {principal.subject}):
            self._notify(  # type: ignore[attr-defined]
                recipient_subject=recipient,
                kind="critical_withdrawn",
                title=f"Acil işareti geri çekildi: {saved.patient_name}",
                body=f"Uzmanın gerekçesi: {reason}",
                link_path=f"/vakalar/{saved.case_id}",
                dedupe_key=f"critical_withdrawn:{saved.case_id}:{cf.flagged_at.isoformat()}:{recipient}",
                case_id=saved.case_id,
                clinic_id=saved.clinic_id,
            )
        # The flag went out by email as well; the withdrawal takes the same way (link only).
        deliver_critical_withdrawn_email(
            saved,
            mailer=self._mailer,  # type: ignore[attr-defined]
            smtp_configured=bool(self._smtp_configured),  # type: ignore[attr-defined]
            public_base_url=str(self._public_base_url),  # type: ignore[attr-defined]
        )
        return saved

    def dismiss_follow_up(
        self, case_id: str, payload: FollowUpDismiss, *, principal: AuthPrincipal
    ) -> CaseRecord:
        case = self.get_case(case_id, principal=principal)  # type: ignore[attr-defined]
        self._require_referring_side(principal)
        plan = case.follow_up
        if plan is None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error("no_follow_up", "Bu vakada kontrol önerisi yok."),
            )
        if plan.dismissed_at is not None:
            return case
        now = _now()
        reason = _clean(payload.reason)[:300] or None
        case.follow_up = plan.model_copy(
            update={"dismissed_by": principal.subject, "dismissed_at": now, "dismiss_reason": reason}
        )
        append_activity(case, kind="follow_up_dismissed", actor_subject=principal.subject, detail=reason)
        case.updated_at = now
        saved = self._repo.save_case(case)  # type: ignore[attr-defined]
        self._emit_audit("case.follow_up_dismiss", principal=principal, resource=case.case_id)  # type: ignore[attr-defined]
        return saved

    def record_outcome(
        self, case_id: str, payload: CaseOutcomeUpdate, *, principal: AuthPrincipal
    ) -> CaseRecord:
        """Saved again, it replaces the earlier one: a pathology result may follow the surgery."""
        case = self.get_case(case_id, principal=principal)  # type: ignore[attr-defined]
        if principal.via != "disabled" and principal.role not in OUTCOME_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=api_error("care_not_allowed", "Bu işlemi gönderen klinik yapabilir."),
            )
        if case.status is not CaseLifecycleStatus.APPROVED:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error("report_not_approved", "Sonuç, onaylı bir rapor için girilebilir."),
            )
        now = _now()
        case.outcome = CaseOutcome(
            **payload.model_dump(),
            recorded_by=principal.subject,
            recorded_at=now,
            report_version=case.current_report_version,
        )
        append_activity(case, kind="outcome_recorded", actor_subject=principal.subject)
        case.updated_at = now
        saved = self._repo.save_case(case)  # type: ignore[attr-defined]
        self._emit_audit("case.outcome_record", principal=principal, resource=case.case_id)  # type: ignore[attr-defined]
        reader = approver_of(saved)
        if reader and reader != principal.subject:
            self._notify(  # type: ignore[attr-defined]
                recipient_subject=reader,
                kind="case_outcome",
                title="Vakanızın sonucu geldi",
                body=f"{saved.patient_name}: {_OUTCOME_LINES[payload.match]}",
                link_path=f"/vakalar/{saved.case_id}",
                dedupe_key=f"case_outcome:{saved.case_id}:{now.isoformat()}",
                case_id=saved.case_id,
                clinic_id=saved.clinic_id,
            )
        return saved

    def reopen_follow_up(self, case_id: str, *, principal: AuthPrincipal) -> CaseRecord:
        """Take back a closed follow-up. The specialist's due date stays, so it is listed (and
        reminded, unless that date was reminded already) as if it had never been closed."""
        case = self.get_case(case_id, principal=principal)  # type: ignore[attr-defined]
        self._require_referring_side(principal)
        plan = case.follow_up
        if plan is None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error("no_follow_up", "Bu vakada kontrol önerisi yok."),
            )
        if plan.dismissed_at is None:
            return case
        case.follow_up = plan.model_copy(
            update={"dismissed_by": None, "dismissed_at": None, "dismiss_reason": None}
        )
        append_activity(case, kind="follow_up_reopened", actor_subject=principal.subject)
        case.updated_at = _now()
        saved = self._repo.save_case(case)  # type: ignore[attr-defined]
        self._emit_audit("case.follow_up_reopen", principal=principal, resource=case.case_id)  # type: ignore[attr-defined]
        return saved

    def _emit_care_reminders(self, now: datetime) -> int:
        """Run with the SLA sweep: due follow-ups and unconfirmed critical results.

        Loads only approved cases with open care items, and for the "was the control study
        done?" check only the cases of those clinics: never the whole database.
        """
        emitted = 0
        today = now.date()
        repo = self._repo  # type: ignore[attr-defined]
        cases = repo.query_cases(CaseQuery(care_open=True))
        if not cases:
            return 0
        index: dict[tuple[str, ...], list[_Later]] | None = None
        for c in cases:
            if c.status != CaseLifecycleStatus.APPROVED:
                continue
            cf = c.critical_finding
            if cf is not None and cf.acknowledged_at is None and now - cf.flagged_at >= CRITICAL_ESCALATE_AFTER:
                for owner in self._clinic_owner_subjects(c.clinic_id):  # type: ignore[attr-defined]
                    self._notify(  # type: ignore[attr-defined]
                        recipient_subject=owner,
                        kind="critical_unacknowledged",
                        title=f"Kritik bulgu okunmadı: {c.patient_name}",
                        body=f"Radyoloğun acil bulgusu 1 saattir onay bekliyor. {cf.note[:200]}",
                        link_path=f"/vakalar/{c.case_id}",
                        dedupe_key=f"critical_unack:{c.case_id}:{cf.flagged_at.isoformat()}:{owner}",
                        case_id=c.case_id,
                        clinic_id=c.clinic_id,
                    )
                    emitted += 1
            plan = c.follow_up
            if plan is None or plan.dismissed_at is not None:
                continue
            if index is None:
                # Only the cases of the patients with an open plan, never the whole database.
                index = later_study_index(_later_candidates(repo, None, cases))
            done = follow_up_done_by(c, index)
            if done:
                self._record_follow_up_done(c.case_id, done, now)
                continue
            if plan.due_date > today:
                continue
            for recipient in submitting_vet(c):
                self._notify(  # type: ignore[attr-defined]
                    recipient_subject=recipient,
                    kind="follow_up_due",
                    title=f"Kontrol çekimi zamanı: {c.patient_name}",
                    body=(
                        f"Radyolog {plan.weeks} hafta sonra kontrol önerdi"
                        + (f" ({plan.reason})" if plan.reason else "")
                        + "."
                    ),
                    link_path=f"/vakalar/{c.case_id}",
                    dedupe_key=f"follow_up_due:{c.case_id}:{plan.due_date.isoformat()}",
                    case_id=c.case_id,
                    clinic_id=c.clinic_id,
                )
                emitted += 1
        return emitted

    def _record_follow_up_done(self, case_id: str, done_by: str, now: datetime) -> None:
        """Write the fulfilling study onto the plan, so the case leaves the care_open column."""
        from app.services.case_lifecycle import NO_CHANGE

        def apply(case: CaseRecord) -> object:
            plan = case.follow_up
            if plan is None or plan.dismissed_at is not None or plan.done_by_case_id:
                return NO_CHANGE
            case.follow_up = plan.model_copy(update={"done_by_case_id": done_by, "done_at": now})
            return None

        try:
            self.mutate_case(case_id, apply)  # type: ignore[attr-defined]
        except Exception:  # noqa: BLE001 - the next sweep tries again; reminders must go on
            _log.warning("care sweep: could not record a fulfilled follow-up", exc_info=True)


class CareQuality(BaseModel):
    """How reliably the clinic closes the loop on urgent results and follow-ups."""

    model_config = ConfigDict(extra="forbid")

    critical_30d: int = 0
    critical_open: int = 0
    # Median minutes from the radiologist's flag to the clinic's confirmation (last 30 days).
    critical_ack_median_minutes: Optional[float] = None
    follow_ups_open: int = 0
    follow_ups_overdue: int = 0
    # Follow-ups that fell due in the last 90 days: share done with a new study.
    follow_ups_due_90d: int = 0
    follow_ups_done_90d: int = 0
    follow_ups_dismissed_90d: int = 0


def build_care_quality(cases: list[CaseRecord | CaseSummary], *, now: datetime) -> CareQuality:
    today = now.date()
    index = later_study_index(cases)
    out = CareQuality()
    ack_minutes: list[float] = []
    for c in cases:
        if c.status != CaseLifecycleStatus.APPROVED:
            continue
        cf = c.critical_finding
        if cf is not None:
            if cf.acknowledged_at is None:
                out.critical_open += 1
            if now - cf.flagged_at <= timedelta(days=30):
                out.critical_30d += 1
                if cf.acknowledged_at is not None:
                    ack_minutes.append(max(0.0, (cf.acknowledged_at - cf.flagged_at).total_seconds() / 60))
        plan = c.follow_up
        if plan is None:
            continue
        done = follow_up_done_by(c, index) is not None
        if plan.dismissed_at is None and not done:
            out.follow_ups_open += 1
            out.follow_ups_overdue += plan.due_date <= today
        if today - timedelta(days=90) <= plan.due_date <= today:
            out.follow_ups_due_90d += 1
            if done:
                out.follow_ups_done_90d += 1
            elif plan.dismissed_at is not None:
                out.follow_ups_dismissed_90d += 1
    if ack_minutes:
        ack_minutes.sort()
        mid = len(ack_minutes) // 2
        median = ack_minutes[mid] if len(ack_minutes) % 2 else (ack_minutes[mid - 1] + ack_minutes[mid]) / 2
        out.critical_ack_median_minutes = round(median, 1)
    return out
