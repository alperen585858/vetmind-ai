"""Clinic stats and admin user management.

Pet-owner pets / imaging submissions endpoints were removed in the B2B transition:
veterinarians open cases directly (``POST /api/v1/cases``).
"""

from __future__ import annotations

import time
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field

from app.api.deps import get_container
from app.auth.deps import AuthPrincipal, require_auth, require_capability
from app.auth.rbac import CAP_ADMIN, CAP_CLINIC_MANAGE, CAP_REVIEW, CAP_USERS_ADMIN
from app.auth.security import DEMO_USERS
from app.clock import clinic_time
from app.container import AppContainer
from app.http_errors import api_error
from app.schemas.workflow import (
    ClinicStaffCreate,
    ClinicStaffStats,
    ClinicStaffUpdate,
    ManagedUser,
    ManagedUserCreate,
    ManagedUserPublic,
    ManagedUserUpdate,
)
from app.security.audit import AuditOutcome
from app.services.billing import BillingStatement, PriceList
from app.services.case_columns import CaseQuery
from app.services.clinic_activity import PERIOD_DAYS, ClinicActivity, build_clinic_activity
from app.services.clinic_insights import ClinicInsights, build_clinic_insights
from app.services.clinic_names import MAX_LENGTH
from app.services.monthly_report import MonthlyReport, build_monthly_report, monthly_report_csv, parse_month
from app.services.peer_review import peer_stats_by_radiologist
from app.services.radiologist_assignment import on_leave

router = APIRouter(prefix="/api/v1", tags=["workflow"], dependencies=[Depends(require_auth)])


def _workflow(container: AppContainer = Depends(get_container)):
    return container.workflow


class PasswordResetLink(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: str
    link: str
    expires_in: int


@router.get("/clinic/stats", response_model=ClinicStaffStats)
def clinic_stats(
    principal: AuthPrincipal = Depends(require_capability(CAP_CLINIC_MANAGE)),
    service=Depends(_workflow),
    container: AppContainer = Depends(get_container),
) -> ClinicStaffStats:
    stats = service.clinic_stats(principal=principal)
    return stats.model_copy(update={"clinic_name": container.clinic_names.get(principal.clinic_id)})


class ClinicName(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Optional[str] = Field(default=None, max_length=MAX_LENGTH)


@router.put("/clinic/name", response_model=ClinicName)
def set_clinic_name(
    payload: ClinicName,
    principal: AuthPrincipal = Depends(require_capability(CAP_CLINIC_MANAGE)),
    service=Depends(_workflow),
    container: AppContainer = Depends(get_container),
) -> ClinicName:
    """Clinic owner names their own clinic; new cases and their reports carry the name."""
    clinic = service.owner_clinic(principal)  # vets hold the capability too; only the owner decides
    name = container.clinic_names.set(clinic, payload.name or "", updated_by=principal.subject)
    container.audit.record(
        event_type="clinic.name_update",
        actor=principal.subject,
        resource="/api/v1/clinic/name",
        outcome=AuditOutcome.SUCCESS,
        detail=f"clinic={clinic}",
    )
    return ClinicName(name=name)


class OwnLeave(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # Last day away; null: not on leave.
    away_until: Optional[date]


class OwnLeaveView(OwnLeave):
    # Shared demo accounts cannot change it.
    locked: bool = False


def _own_leave(user: ManagedUser) -> OwnLeaveView:
    return OwnLeaveView(
        away_until=user.away_until if on_leave(user.away_until) else None, locked=user.email in DEMO_USERS
    )


@router.get("/me/leave", response_model=OwnLeaveView)
def get_own_leave(
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)), service=Depends(_workflow)
) -> OwnLeaveView:
    return _own_leave(service.own_account(principal))


@router.put("/me/leave", response_model=OwnLeaveView)
def set_own_leave(
    payload: OwnLeave,
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
    service=Depends(_workflow),
    container: AppContainer = Depends(get_container),
) -> OwnLeaveView:
    """A radiologist enters or ends their own leave; automatic assignment skips them meanwhile."""
    user = service.set_own_leave(payload.away_until, principal=principal)
    container.audit.record(
        event_type="account.leave_update",
        actor=principal.subject,
        resource="/api/v1/me/leave",
        outcome=AuditOutcome.SUCCESS,
        detail=f"away_until={user.away_until}",
    )
    return _own_leave(user)


@router.post("/clinic/staff", response_model=ManagedUserPublic, status_code=status.HTTP_201_CREATED)
def add_clinic_staff(
    payload: ClinicStaffCreate,
    principal: AuthPrincipal = Depends(require_capability(CAP_CLINIC_MANAGE)),
    service=Depends(_workflow),
    container: AppContainer = Depends(get_container),
) -> ManagedUserPublic:
    """Clinic owner adds a vet or radiologist to their own clinic."""
    user = service.add_clinic_staff(payload, principal=principal)
    container.audit.record(
        event_type="clinic.staff_add",
        actor=principal.subject,
        resource="/api/v1/clinic/staff",
        outcome=AuditOutcome.SUCCESS,
        detail=f"email={user.email} role={user.role} clinic={user.clinic_id}",
    )
    return user


@router.patch("/clinic/staff/{email}", response_model=ManagedUserPublic)
def update_clinic_staff(
    email: str,
    payload: ClinicStaffUpdate,
    principal: AuthPrincipal = Depends(require_capability(CAP_CLINIC_MANAGE)),
    service=Depends(_workflow),
    container: AppContainer = Depends(get_container),
) -> ManagedUserPublic:
    """Clinic owner edits a team member's name or role (vet <-> radiologist)."""
    user = service.update_clinic_staff(email, payload, principal=principal)
    container.audit.record(
        event_type="clinic.staff_update",
        actor=principal.subject,
        resource=f"/api/v1/clinic/staff/{user.email}",
        outcome=AuditOutcome.SUCCESS,
        detail=f"email={user.email} role={user.role}",
    )
    return user


@router.post("/clinic/staff/{email}/reset-link", response_model=PasswordResetLink)
def clinic_staff_reset_link(
    email: str,
    principal: AuthPrincipal = Depends(require_capability(CAP_CLINIC_MANAGE)),
    service=Depends(_workflow),
    container: AppContainer = Depends(get_container),
) -> PasswordResetLink:
    """Clinic owner hands a team member a single-use password reset link (nothing is emailed)."""
    user = service.clinic_member(email, principal=principal)
    raw = container.password_resets.issue(user.email)
    container.audit.record(
        event_type="clinic.staff_reset_link",
        actor=principal.subject,
        resource=f"/api/v1/clinic/staff/{user.email}/reset-link",
        outcome=AuditOutcome.SUCCESS,
        detail=f"for={user.email}",
    )
    return PasswordResetLink(
        email=user.email,
        link=f"{container.settings.public_base_url}/sifre-sifirla?token={raw}",
        expires_in=container.password_resets.ttl_seconds,
    )


@router.get("/clinic/insights", response_model=ClinicInsights)
def clinic_insights(
    principal: AuthPrincipal = Depends(require_capability(CAP_CLINIC_MANAGE)),
    service=Depends(_workflow),
    container: AppContainer = Depends(get_container),
) -> ClinicInsights:
    """Weekly summary and radiologist performance for the owner's clinic.

    Week/month figures: cached for a minute per owner (``generated_at`` says when they were
    computed), so dashboard reloads do not recompute them over the clinic's history.
    """
    clinic = service.owner_clinic(principal)
    key = (clinic, principal.subject)
    cache = container.insights_cache
    hit = cache.get(key)
    if hit is not None and time.monotonic() - hit[0] < INSIGHTS_TTL_S:
        return hit[1]
    now = datetime.now(timezone.utc)
    since = (now - timedelta(days=90)).isoformat()
    result = build_clinic_insights(
        # Cold cache: only cases that can move the figures (last 90 days, open reviews and care
        # items, their follow-up studies), not the clinic's whole history (Initiative 1, D).
        container.cases.insight_cases(principal=principal, since=now - timedelta(days=INSIGHTS_WINDOW_DAYS)),
        clinic_id=clinic,
        display_name=service.staff_display_name,
        radiologists=service.clinic_radiologists(clinic),
        peer_stats=peer_stats_by_radiologist(
            container.repo.query_cases(CaseQuery(clinic_ids=frozenset({clinic}), peer_completed_after=since)), now=now
        ),
        now=now,
    )
    cache[key] = (time.monotonic(), result)
    return result


INSIGHTS_TTL_S = 60.0
# Longest window the insights look back over (follow-ups due in the last 90 days).
INSIGHTS_WINDOW_DAYS = 90


@router.get("/clinic/monthly-report", response_model=MonthlyReport)
def clinic_monthly_report(
    month: str = Query(pattern=r"^\d{4}-\d{2}$"),
    format: str = Query(default="json", pattern="^(json|csv)$"),
    principal: AuthPrincipal = Depends(require_capability(CAP_CLINIC_MANAGE)),
    service=Depends(_workflow),
    container: AppContainer = Depends(get_container),
):
    """One calendar month of the owner's clinic: counts and times only, no patient data."""
    clinic = service.owner_clinic(principal)
    try:
        first = parse_month(month)
    except ValueError:
        raise HTTPException(status_code=422, detail=api_error("invalid_month", "Use YYYY-MM.")) from None
    now = datetime.now(timezone.utc)
    if first > clinic_time(now).date():
        raise HTTPException(status_code=422, detail=api_error("future_month", "That month has not started yet."))
    report = build_monthly_report(
        container.repo.query_cases(CaseQuery(clinic_ids=frozenset({clinic}))), clinic_id=clinic, month=first, display_name=service.staff_display_name, now=now
    )
    if format == "csv":
        container.audit.record(
            event_type="clinic.monthly_report_export",
            actor=principal.subject,
            resource="/api/v1/clinic/monthly-report",
            outcome=AuditOutcome.SUCCESS,
            detail=f"month={report.month}",
            clinic_id=clinic,
        )
        return Response(
            content=monthly_report_csv(report),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="vetmind-kalite-{report.month}.csv"'},
        )
    return report


# --- billing statement (counts × admin price list; no money moves) -------------------------


def _billing_month(month: str) -> date:
    try:
        first = parse_month(month)
    except ValueError:
        raise HTTPException(status_code=422, detail=api_error("invalid_month", "Use YYYY-MM.")) from None
    if first > clinic_time().date():
        raise HTTPException(status_code=422, detail=api_error("future_month", "That month has not started yet."))
    return first


def _statement_response(
    clinic: str, month: str, format: str, principal: AuthPrincipal, container: AppContainer, resource: str
):
    from app.services.billing import PriceListStore, build_statement, statement_csv

    first = _billing_month(month)
    statement = build_statement(
        container.repo.query_cases(CaseQuery(clinic_ids=frozenset({clinic}))),
        clinic_id=clinic,
        month=first,
        prices=PriceListStore(container.app_settings).get(),
        now=datetime.now(timezone.utc),
        clinic_name=container.clinic_names.get(clinic),
    )
    if format != "csv":
        return statement
    container.audit.record(
        event_type="billing.statement_export",
        actor=principal.subject,
        resource=resource,
        outcome=AuditOutcome.SUCCESS,
        detail=f"month={statement.month}",
        clinic_id=clinic,
    )
    return Response(
        content=statement_csv(statement),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="vetmind-hesap-{clinic}-{statement.month}.csv"'},
    )


@router.get("/clinic/billing/statement", response_model=BillingStatement)
def clinic_billing_statement(
    month: str = Query(pattern=r"^\d{4}-\d{2}$"),
    format: str = Query(default="json", pattern="^(json|csv)$"),
    principal: AuthPrincipal = Depends(require_capability(CAP_CLINIC_MANAGE)),
    service=Depends(_workflow),
    container: AppContainer = Depends(get_container),
):
    """The owner's own clinic: what one month of approved reports comes to."""
    clinic = service.owner_clinic(principal)
    return _statement_response(clinic, month, format, principal, container, "/api/v1/clinic/billing/statement")


@router.get("/admin/billing/statement", response_model=BillingStatement)
def admin_billing_statement(
    clinic_id: str = Query(min_length=1, max_length=120),
    month: str = Query(pattern=r"^\d{4}-\d{2}$"),
    format: str = Query(default="json", pattern="^(json|csv)$"),
    principal: AuthPrincipal = Depends(require_capability(CAP_ADMIN)),
    container: AppContainer = Depends(get_container),
):
    """Admin: one clinic's statement for one month."""
    return _statement_response(clinic_id, month, format, principal, container, "/api/v1/admin/billing/statement")


@router.get("/admin/billing/prices", response_model=PriceList)
def get_billing_prices(
    _principal: AuthPrincipal = Depends(require_capability(CAP_ADMIN)),
    container: AppContainer = Depends(get_container),
) -> PriceList:
    from app.services.billing import PriceListStore

    return PriceListStore(container.app_settings).get()


@router.put("/admin/billing/prices", response_model=PriceList)
def set_billing_prices(
    payload: PriceList,
    principal: AuthPrincipal = Depends(require_capability(CAP_ADMIN)),
    container: AppContainer = Depends(get_container),
) -> PriceList:
    """Prices apply to every statement made from now on, also for past months."""
    from app.services.billing import PriceListStore

    saved = PriceListStore(container.app_settings).set(payload, updated_by=principal.subject)
    container.audit.record(
        event_type="billing.prices_update",
        actor=principal.subject,
        resource="/api/v1/admin/billing/prices",
        outcome=AuditOutcome.SUCCESS,
        detail=f"currency={saved.currency}",
    )
    return saved


@router.delete("/clinic/staff/{email}", response_model=ManagedUserPublic)
def remove_clinic_staff(
    email: str,
    principal: AuthPrincipal = Depends(require_capability(CAP_CLINIC_MANAGE)),
    service=Depends(_workflow),
    container: AppContainer = Depends(get_container),
) -> ManagedUserPublic:
    """Clinic owner removes a vet or radiologist: the account is deactivated, sessions end."""
    user = service.remove_clinic_staff(email, principal=principal)
    container.refresh_tokens.revoke_all_for(user.email)
    container.audit.record(
        event_type="clinic.staff_remove",
        actor=principal.subject,
        resource=f"/api/v1/clinic/staff/{user.email}",
        outcome=AuditOutcome.SUCCESS,
        detail=f"email={user.email} role={user.role} clinic={user.clinic_id}",
    )
    return user


@router.get("/admin/clinics/activity", response_model=list[ClinicActivity])
def clinics_activity(
    principal: AuthPrincipal = Depends(require_capability(CAP_ADMIN)),
    service=Depends(_workflow),
    container: AppContainer = Depends(get_container),
) -> list[ClinicActivity]:
    """Every clinic with its cases and report times of the last 30 days against the 30 before;
    clinics that fell silent first. Numbers only, no patient data."""
    owners: dict[str, str | None] = {}
    for user in service.list_users(principal=principal):
        if not user.active or not user.clinic_id:
            continue
        owners.setdefault(user.clinic_id, None)
        if user.role == "clinic_owner" and owners[user.clinic_id] is None:
            owners[user.clinic_id] = user.display_name or user.email
    now = datetime.now(timezone.utc)
    recent, last = container.cases.clinic_activity_cases(
        principal=principal, since=now - timedelta(days=2 * PERIOD_DAYS), clinic_ids=frozenset(owners)
    )
    rows = build_clinic_activity(recent, owners, last_case=last, now=now)
    return [r.model_copy(update={"name": container.clinic_names.get(r.clinic_id)}) for r in rows]


class ClinicSummary(BaseModel):
    """One clinic for the admin: name, members, whether its owner still waits for activation."""

    model_config = ConfigDict(extra="forbid")

    clinic_id: str
    name: Optional[str] = None
    members: int = 0
    active_members: int = 0
    pending_owner: Optional[str] = None  # email of a self-registered owner awaiting activation


@router.get("/admin/clinics", response_model=list[ClinicSummary])
def list_clinics(
    principal: AuthPrincipal = Depends(require_capability(CAP_ADMIN)),
    service=Depends(_workflow),
    container: AppContainer = Depends(get_container),
) -> list[ClinicSummary]:
    """Every clinic that has accounts, for picking one instead of typing its id. Pending clinic
    sign-ups first."""
    rows: dict[str, ClinicSummary] = {}
    for user in service.list_users(principal=principal):
        if not user.clinic_id:
            continue
        row = rows.setdefault(user.clinic_id, ClinicSummary(clinic_id=user.clinic_id))
        row.members += 1
        row.active_members += int(user.active)
        if user.role == "clinic_owner" and not user.active:
            row.pending_owner = user.email
    out = [r.model_copy(update={"name": container.clinic_names.get(r.clinic_id)}) for r in rows.values()]
    return sorted(out, key=lambda r: (r.pending_owner is None, (r.name or r.clinic_id).lower()))


@router.get("/admin/users", response_model=list[ManagedUserPublic])
def list_users(
    principal: AuthPrincipal = Depends(require_auth),
    service=Depends(_workflow),
) -> list[ManagedUserPublic]:
    if not (principal.can(CAP_USERS_ADMIN) or principal.can(CAP_CLINIC_MANAGE) or principal.can(CAP_ADMIN)):
        # clinic_owner can list staff via clinic:manage
        if not principal.can(CAP_CLINIC_MANAGE):
            raise HTTPException(status_code=403, detail="Not allowed.")
    return service.list_users(principal=principal)


@router.post("/admin/users", response_model=ManagedUserPublic, status_code=status.HTTP_201_CREATED)
def create_user(
    payload: ManagedUserCreate,
    principal: AuthPrincipal = Depends(require_capability(CAP_ADMIN)),
    service=Depends(_workflow),
) -> ManagedUserPublic:
    return service.create_user(payload, principal=principal)


def _forbid_takeover_of_other_admin(principal: AuthPrincipal, target: str, container: AppContainer) -> None:
    """An admin signed in with a JWT may not take over another admin's sign-in (password,
    reset link, 2FA reset): one stolen admin session must not unlock every admin account.
    Operators can still do it with the API key."""
    if principal.via != "jwt" or target == principal.subject:
        return
    entry = (container.auth.users or {}).get(target)
    if entry is not None and entry.role == "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=api_error(
                "admin_credentials_protected",
                "Another administrator's sign-in can only be reset by that administrator or with the API key.",
            ),
        )


@router.patch("/admin/users/{email}", response_model=ManagedUserPublic)
def update_user(
    email: str,
    payload: ManagedUserUpdate,
    principal: AuthPrincipal = Depends(require_capability(CAP_ADMIN)),
    service=Depends(_workflow),
    container: AppContainer = Depends(get_container),
) -> ManagedUserPublic:
    if payload.model_dump(exclude_unset=True).get("password"):
        _forbid_takeover_of_other_admin(principal, email.strip().lower(), container)
    return service.update_user(email, payload, principal=principal)


class MfaPolicy(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # Roles that must use two-step sign-in. Demo accounts (*@demo.local) are always exempt.
    required_roles: list[str]
    # "admin" = saved from the UI; "env" = VETMIND_MFA_REQUIRED_ROLES; "default" = none.
    source: str = "default"
    available_roles: list[str] = Field(default_factory=list)


class MfaPolicyUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    required_roles: list[str] = Field(default_factory=list, max_length=8)


def _policy_out(container: AppContainer) -> MfaPolicy:
    from app.auth.mfa import POLICY_ROLES

    return MfaPolicy(
        required_roles=list(container.mfa.required_roles),
        source=container.mfa.policy_source,
        available_roles=list(POLICY_ROLES),
    )


@router.get("/admin/mfa-policy", response_model=MfaPolicy)
def get_mfa_policy(
    principal: AuthPrincipal = Depends(require_capability(CAP_ADMIN)),
    container: AppContainer = Depends(get_container),
) -> MfaPolicy:
    return _policy_out(container)


@router.put("/admin/mfa-policy", response_model=MfaPolicy)
def update_mfa_policy(
    payload: MfaPolicyUpdate,
    principal: AuthPrincipal = Depends(require_capability(CAP_ADMIN)),
    container: AppContainer = Depends(get_container),
) -> MfaPolicy:
    """Issue #107: admin chooses which roles must use 2FA (demo accounts stay exempt)."""
    if principal.role not in {"admin", "demo", "service"} and principal.via != "disabled":
        raise HTTPException(status_code=403, detail="Admin only.")
    before = list(container.mfa.required_roles)
    after = list(container.mfa.set_required_roles(payload.required_roles, actor=principal.subject))
    container.audit.record(
        event_type="admin.mfa_policy_update",
        actor=principal.subject,
        resource="/api/v1/admin/mfa-policy",
        outcome=AuditOutcome.SUCCESS,
        detail=f"{','.join(before) or '-'} -> {','.join(after) or '-'}",
    )
    return _policy_out(container)


@router.post("/admin/users/{email}/mfa-reset", response_model=ManagedUserPublic)
def reset_user_mfa(
    email: str,
    principal: AuthPrincipal = Depends(require_capability(CAP_ADMIN)),
    container: AppContainer = Depends(get_container),
) -> ManagedUserPublic:
    """Issue #107: the user lost their phone. Turns their 2FA off and ends their sessions;
    they set it up again after signing in with the password."""
    if principal.role not in {"admin", "demo", "service"} and principal.via != "disabled":
        raise HTTPException(status_code=403, detail="Admin only.")
    target = email.strip().lower()
    _forbid_takeover_of_other_admin(principal, target, container)
    user = container.mfa.admin_reset(target)
    container.refresh_tokens.revoke_all_for(target)
    container.audit.record(
        event_type="admin.mfa_reset",
        actor=principal.subject,
        resource=f"/api/v1/admin/users/{target}/mfa-reset",
        outcome=AuditOutcome.SUCCESS,
        detail=f"for={target}",
    )
    return user.to_public()


@router.post("/admin/users/{email}/reset-link", response_model=PasswordResetLink)
def create_password_reset_link(
    email: str,
    principal: AuthPrincipal = Depends(require_capability(CAP_ADMIN)),
    container: AppContainer = Depends(get_container),
) -> PasswordResetLink:
    """Admin hands a user a single-use reset link (e.g. over the phone or chat).

    Same token rules as the emailed link: 30 min by default, one use, newer links void
    older ones. Nothing is emailed; the admin passes the link on.
    """
    if principal.role not in {"admin", "demo", "service"} and principal.via != "disabled":
        raise HTTPException(status_code=403, detail="Admin only.")
    target = email.strip().lower()
    if not container.auth.users or target not in container.auth.users:
        # Unknown or inactive: activate the account first.
        raise HTTPException(status_code=404, detail="No active account with this email.")
    _forbid_takeover_of_other_admin(principal, target, container)
    raw = container.password_resets.issue(target)
    container.audit.record(
        event_type="admin.password_reset_link",
        actor=principal.subject,
        resource=f"/api/v1/admin/users/{target}/reset-link",
        outcome=AuditOutcome.SUCCESS,
        detail=f"for={target}",
    )
    return PasswordResetLink(
        email=target,
        link=f"{container.settings.public_base_url}/sifre-sifirla?token={raw}",
        expires_in=container.password_resets.ttl_seconds,
    )
