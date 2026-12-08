"""Queryable case columns and the case query model (Initiative 1, phase A).

The case JSON payload stays the source of truth. ``case_columns`` derives the indexed SQL
columns from it on every save (see migration 0007), and ``CaseQuery`` describes a filtered,
ordered, paged read that every repository implements the same way: SQL for SQLite/Postgres,
``case_matches`` for the in-memory store.

Tenant scoping: ``scope_for_principal`` turns ``tenancy.can_access_owned`` into a query
filter so other clinics' rows are never loaded. It may return a slight superset; callers keep
``can_access_owned`` as the authoritative second gate.
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from typing import Iterable, Optional

from app.auth.principal import AuthPrincipal
from app.auth.tenancy import principal_is_global
from app.schemas.case import CaseRecord

COLUMN_NAMES = (
    "clinic_id",
    "owner_subject",
    "pet_owner_subject",
    "status",
    "assigned_reviewer",
    "peer_reviewer_open",
    "patient_id",
    "review_due_at",
    "updated_at",
    "care_open",
)


def _lower(value: object) -> Optional[str]:
    text = str(value).strip().lower() if value else ""
    return text or None


def _status(case: CaseRecord) -> Optional[str]:
    st = case.status
    return getattr(st, "value", st) if st is not None else None


def care_open(case: CaseRecord) -> bool:
    """Approved case whose critical result is unconfirmed or whose follow-up is still pending."""
    if _status(case) != "approved":
        return False
    cf = case.critical_finding
    if cf is not None and cf.acknowledged_at is None:
        return True
    plan = case.follow_up
    return plan is not None and plan.dismissed_at is None


def case_columns(case: CaseRecord) -> dict[str, Optional[str]]:
    """Index columns for ``case`` (keep in step with migration 0007)."""
    pr = case.peer_review
    return {
        "clinic_id": case.clinic_id,
        "owner_subject": case.owner_subject,
        "pet_owner_subject": case.pet_owner_subject,
        "status": _status(case),
        "assigned_reviewer": _lower(case.assigned_reviewer_id),
        "peer_reviewer_open": _lower(pr.reviewer_id) if pr is not None and pr.completed_at is None else None,
        "patient_id": case.patient_id,
        "review_due_at": case.review_due_at.isoformat() if case.review_due_at else None,
        "updated_at": case.updated_at.isoformat() if case.updated_at else None,
        "care_open": "1" if care_open(case) else None,
    }


@dataclass(frozen=True)
class TenantScope:
    """Rows a principal may see: any match counts (OR). ``None`` = unrestricted."""

    clinic_id: Optional[str] = None
    subject: Optional[str] = None  # owner_subject match
    pet_owner: Optional[str] = None  # pet_owner_subject match (pet owners only)


@dataclass(frozen=True)
class CaseQuery:
    """Filters are ANDed; within one filter the listed values are ORed."""

    scope: Optional[TenantScope] = None
    clinic_ids: Optional[frozenset[str]] = None
    statuses: Optional[frozenset[str]] = None
    assigned_reviewer: Optional[str] = None  # compared lowercased
    peer_reviewer_open: Optional[str] = None  # compared lowercased
    has_open_peer_review: Optional[bool] = None
    patient_id: Optional[str] = None
    owner_subject: Optional[str] = None
    has_review_due: Optional[bool] = None
    care_open: Optional[bool] = None
    order: str = "created_desc"  # created_desc | created_asc
    limit: Optional[int] = None
    offset: int = 0
    # Extra internal knobs (not user input).
    case_ids: Optional[frozenset[str]] = field(default=None)

    def unpaged(self) -> "CaseQuery":
        return replace(self, limit=None, offset=0)


def scope_for_principal(principal: Optional[AuthPrincipal], *, isolation: bool) -> Optional[TenantScope]:
    """SQL-side equivalent of ``can_access_owned`` (a superset is fine; never a subset)."""
    if principal is None:
        return None
    if principal.role == "owner" and principal.via == "jwt":
        return TenantScope(subject=principal.subject, pet_owner=principal.subject)
    if not isolation or principal_is_global(principal):
        return None
    # A principal without a clinic still sees its own cases (owner_subject match).
    return TenantScope(clinic_id=principal.clinic_id, subject=principal.subject)


def _scope_matches(scope: TenantScope, case: CaseRecord) -> bool:
    if scope.clinic_id is not None and case.clinic_id == scope.clinic_id:
        return True
    if scope.subject is not None and case.owner_subject == scope.subject:
        return True
    if scope.pet_owner is not None and case.pet_owner_subject == scope.pet_owner:
        return True
    return False


def case_matches(query: CaseQuery, case: CaseRecord) -> bool:
    """Reference semantics of ``CaseQuery`` (in-memory repository and tests)."""
    cols = case_columns(case)
    if query.scope is not None and not _scope_matches(query.scope, case):
        return False
    if query.clinic_ids is not None and case.clinic_id not in query.clinic_ids:
        return False
    if query.statuses is not None and cols["status"] not in query.statuses:
        return False
    if query.assigned_reviewer is not None and cols["assigned_reviewer"] != _lower(query.assigned_reviewer):
        return False
    if query.peer_reviewer_open is not None and cols["peer_reviewer_open"] != _lower(query.peer_reviewer_open):
        return False
    if query.has_open_peer_review is not None and (cols["peer_reviewer_open"] is not None) != query.has_open_peer_review:
        return False
    if query.patient_id is not None and case.patient_id != query.patient_id:
        return False
    if query.owner_subject is not None and case.owner_subject != query.owner_subject:
        return False
    if query.has_review_due is not None and (case.review_due_at is not None) != query.has_review_due:
        return False
    if query.care_open is not None and care_open(case) != query.care_open:
        return False
    if query.case_ids is not None and case.case_id not in query.case_ids:
        return False
    return True


def apply_query(query: CaseQuery, cases: Iterable[CaseRecord]) -> list[CaseRecord]:
    rows = [c for c in cases if case_matches(query, c)]
    rows.sort(key=lambda c: (c.created_at, c.case_id), reverse=query.order != "created_asc")
    rows = rows[query.offset :]
    return rows if query.limit is None else rows[: query.limit]


def sql_where(query: CaseQuery) -> tuple[str, list[object]]:
    """``WHERE`` clause (without the keyword) and parameters for ``query``; '1=1' when empty."""
    parts: list[str] = []
    args: list[object] = []

    def _in(column: str, values: Iterable[str]) -> None:
        vals = sorted(values)
        if not vals:
            parts.append("1=0")
            return
        parts.append(f"{column} IN ({', '.join('?' for _ in vals)})")
        args.extend(vals)

    if query.scope is not None:
        ors: list[str] = []
        if query.scope.clinic_id is not None:
            ors.append("clinic_id = ?")
            args.append(query.scope.clinic_id)
        if query.scope.subject is not None:
            ors.append("owner_subject = ?")
            args.append(query.scope.subject)
        if query.scope.pet_owner is not None:
            ors.append("pet_owner_subject = ?")
            args.append(query.scope.pet_owner)
        parts.append(f"({' OR '.join(ors)})" if ors else "1=0")
    if query.clinic_ids is not None:
        _in("clinic_id", query.clinic_ids)
    if query.statuses is not None:
        _in("status", query.statuses)
    if query.assigned_reviewer is not None:
        parts.append("assigned_reviewer = ?")
        args.append(_lower(query.assigned_reviewer))
    if query.peer_reviewer_open is not None:
        parts.append("peer_reviewer_open = ?")
        args.append(_lower(query.peer_reviewer_open))
    if query.has_open_peer_review is not None:
        parts.append("peer_reviewer_open IS NOT NULL" if query.has_open_peer_review else "peer_reviewer_open IS NULL")
    if query.patient_id is not None:
        parts.append("patient_id = ?")
        args.append(query.patient_id)
    if query.owner_subject is not None:
        parts.append("owner_subject = ?")
        args.append(query.owner_subject)
    if query.has_review_due is not None:
        parts.append("review_due_at IS NOT NULL" if query.has_review_due else "review_due_at IS NULL")
    if query.care_open is not None:
        parts.append("care_open IS NOT NULL" if query.care_open else "care_open IS NULL")
    if query.case_ids is not None:
        _in("case_id", query.case_ids)
    return (" AND ".join(parts) or "1=1"), args
