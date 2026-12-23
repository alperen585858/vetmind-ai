"""Queryable case columns, the list projection and the case query model (Initiative 1).

The case JSON payload stays the source of truth. ``case_columns`` derives the indexed SQL
columns from it on every save (migrations 0007/0008), and ``CaseQuery`` describes a filtered,
ordered, paged read that every repository implements the same way: SQL for SQLite/Postgres,
``case_matches`` / ``apply_query`` for the in-memory store and as the reference in tests.

``summary_projection`` is the list row stored next to the payload (phase B): lists, worklists
and dashboards read it instead of parsing the full ~20 KB case document.

Tenant scoping: ``scope_for_principal`` turns ``tenancy.can_access_owned`` into a query
filter so other clinics' rows are never loaded. Callers keep ``can_access_owned`` as the
authoritative second gate.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from typing import Any, Iterable, Literal, Optional

from app.auth.principal import AuthPrincipal
from app.auth.tenancy import principal_is_global
from app.schemas.case import CaseRecord, CaseSummary
from app.services.report_versioning import first_approver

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
    # 0008
    "modality",
    "priority",
    "priority_rank",
    "search_text",
    "hidden_for",
    "summary",
    "summary_version",
    "peer_completed_at",
    # 0012
    "activity_at",
    # 0013
    "species",
    # 0014
    "anatomical_region",
    # 0015
    "model_conflict",
    # 0016
    "report_delivered",
    # 0017
    "questions",
)

# Bump when ``summary_projection`` changes shape: older rows are rebuilt from the payload.
# 2: ``first_approved_by`` (#415).
# 3: ``_model_conflicts`` for rows stored before migration 0015.
SUMMARY_VERSION = 3
# Fields of CaseSummary that depend on who is asking; computed per request.
PER_REQUEST_FIELDS = frozenset({"assigned_reviewer_name", "submitted_by_name", "unread_messages", "model_conflicts"})
PRIORITY_RANK = {"stat": 0, "urgent": 1, "high": 2, "normal": 3}
# ``worklist``: priority, then the latest arrival first. Within one priority every case has
# the same SLA window, so a later due time = a later arrival (#368).
# ``worklist_due``: priority, then the least time left first (cases without a due time last).
ORDERS = ("created_desc", "created_asc", "priority", "due", "updated_desc", "worklist", "worklist_due")
# Index columns a count may be grouped by (``count_by_column``).
GroupColumn = Literal["modality", "anatomical_region", "species"]
GROUP_COLUMNS: frozenset[str] = frozenset({"modality", "anatomical_region", "species"})
# Orders read newest first (descending sort keys).
DESC_ORDERS = frozenset({"created_desc", "updated_desc"})


def _lower(value: object) -> Optional[str]:
    text = str(value).strip().lower() if value else ""
    return text or None


def _status(case: CaseRecord) -> Optional[str]:
    st = case.status
    return getattr(st, "value", st) if st is not None else None


def priority_rank(priority: Optional[str]) -> int:
    return PRIORITY_RANK.get(priority or "normal", 9)


# Species names the search box matches in either language (as the case list shows them).
SPECIES_SEARCH_LABELS = {
    "canine": "köpek dog",
    "feline": "kedi cat",
    "other": "diğer other",
}


def display_case_no(case_id: str) -> str:
    """The case number the screens show: ``case-abc`` -> ``VM-ABC``."""
    return ("VM-" + case_id[5:] if case_id.startswith("case-") else case_id).upper()


def search_text(
    case_id: str,
    patient_name: str,
    breed: Optional[str],
    referring_clinic: Optional[str],
    clinic_id: Optional[str],
    *,
    species: Optional[str] = None,
    modality: Optional[str] = None,
    anatomical_region: Optional[str] = None,
) -> str:
    """What the list and worklist search boxes match (substring, case-insensitive).

    Keep in step with migration 0014, which rebuilds the stored column.
    """
    parts = [
        case_id,
        display_case_no(case_id),
        patient_name,
        breed or "",
        referring_clinic or "",
        clinic_id or "",
        species or "",
        SPECIES_SEARCH_LABELS.get(species or "", ""),
        modality or "",
        anatomical_region or "",
    ]
    return " ".join(p for p in parts if p).lower()


def care_open(case: CaseRecord) -> bool:
    """Approved case whose critical result is unconfirmed or whose follow-up is still pending
    (not dismissed, and no later study recorded as fulfilling it)."""
    if _status(case) != "approved":
        return False
    cf = case.critical_finding
    if cf is not None and cf.acknowledged_at is None:
        return True
    plan = case.follow_up
    return plan is not None and plan.dismissed_at is None and plan.done_by_case_id is None


def questions_state(case: CaseRecord) -> Optional[str]:
    """"open": a question between vet and radiologist waits for an answer; "done": all were
    answered or closed; None: nobody asked anything. Keep in step with migration 0017."""
    if not case.info_requests:
        return None
    return "open" if any(q.status == "OPEN" for q in case.info_requests) else "done"


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def activity_at(case: CaseRecord) -> str:
    """Latest date the clinic insights look at (Initiative 1, D): created, report approved,
    critical result flagged, follow-up due. A case whose activity is older than the insight
    windows and that is neither under review nor care-open cannot change them, so the cold
    insights query skips it. Keep in step with migration 0012."""
    times = [_utc(case.created_at)]
    if case.report_available_at is not None:
        times.append(_utc(case.report_available_at))
    if case.critical_finding is not None:
        times.append(_utc(case.critical_finding.flagged_at))
    if case.follow_up is not None:
        due = case.follow_up.due_date
        times.append(datetime(due.year, due.month, due.day, tzinfo=timezone.utc))
    return max(times).isoformat()


def model_conflicts(case: CaseRecord) -> Optional[int]:
    """Findings the models of the latest analysis disagree on; None = not worked out yet."""
    if not case.latest_job_id:
        return 0
    mark = case.model_conflicts
    return mark.findings if mark is not None and mark.job_id == case.latest_job_id else None


def _model_conflict_flag(case: CaseRecord) -> Optional[str]:
    n = model_conflicts(case)
    return None if n is None else ("1" if n else "0")


def summary_projection(c: CaseRecord) -> dict[str, Any]:
    """The list row of ``c`` without per-request fields, plus message read state (JSON-safe)."""
    row = CaseSummary(
        case_id=c.case_id,
        patient_name=c.patient_name,
        species=c.species,
        breed=c.breed,
        patient_age_years=c.patient_age_years,
        modality=c.modality,
        anatomical_region=c.anatomical_region,
        status=c.status,
        priority=getattr(c, "priority", None) or "normal",
        assigned_reviewer_id=c.assigned_reviewer_id,
        awaiting_review_since=c.awaiting_review_since,
        review_due_at=c.review_due_at,
        first_report_since=c.first_report_since,
        scenario=c.scenario,
        created_at=c.created_at,
        latest_job_id=c.latest_job_id,
        classification_confirmed=c.classification_confirmed,
        study_instance_uid=c.study.study_instance_uid
        or (c.dicom_study.study_instance_uid if c.dicom_study else None),
        series_count=c.study.series_count
        if c.study.series_count is not None
        else (c.dicom_study.series_count if c.dicom_study else None),
        instance_count=c.study.instance_count
        if c.study.instance_count is not None
        else (c.dicom_study.instance_count if c.dicom_study else None),
        owner_subject=c.owner_subject,
        clinic_id=c.clinic_id,
        referring_clinic=c.referring_clinic,
        complaint=c.clinical_history_structured.complaint if c.clinical_history_structured else None,
        report_available_at=c.report_available_at,
        report_delivered_at=c.report_delivered_at,
        report_viewed_at=c.report_viewed_at,
        pet_id=c.pet_id,
        patient_id=c.patient_id,
        pet_owner_subject=c.pet_owner_subject,
        owner_contact_name=c.owner_contact_name,
        owner_contact_email=c.owner_contact_email,
        owner_email_consent=bool(c.owner_email_consent),
        owner_email_delivery_status=c.owner_email_delivery_status,
        vet_email_delivery_status=c.vet_email_delivery_status,
        submission_id=c.submission_id,
        vet_verified=bool(c.vet_verified),
        current_report_version=c.current_report_version
        or (c.draft_report.version if c.draft_report is not None else None),
        report_version_count=len(c.report_versions or []) or (1 if c.draft_report is not None else 0),
        critical_finding=c.critical_finding,
        follow_up=c.follow_up,
    )
    out = row.model_dump(mode="json", exclude=set(PER_REQUEST_FIELDS))
    out["first_approved_by"] = first_approver(c)  # excluded from every dump, so added by hand
    out["_msgs"] = [[m.author_id, list(m.read_by)] for m in c.messages]
    out["_hidden_for"] = list(c.hidden_for)
    out["_model_conflicts"] = model_conflicts(c)
    # Rule of that count (#401); rows stored before this key are rule 1, like their marks.
    out["_model_conflict_rule"] = c.model_conflicts.rule if c.model_conflicts is not None else None
    return out


def summary_from_projection(projection: dict[str, Any], **per_request: Any) -> CaseSummary:
    """CaseSummary from a stored projection; per-request fields default to empty."""
    row = {k: v for k, v in projection.items() if not k.startswith("_")}
    row.update(per_request)
    return CaseSummary.model_validate(row)


def unread_in_projection(projection: dict[str, Any], subject: str) -> int:
    return sum(1 for author, read_by in projection.get("_msgs") or [] if subject not in read_by and author != subject)


def case_columns(case: CaseRecord) -> dict[str, Any]:
    """Index columns for ``case`` (keep in step with migrations 0007/0008)."""
    pr = case.peer_review
    priority = getattr(case, "priority", None) or "normal"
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
        "modality": getattr(case.modality, "value", case.modality),
        "priority": priority,
        "priority_rank": priority_rank(priority),
        "search_text": search_text(
            case.case_id,
            case.patient_name,
            case.breed,
            case.referring_clinic,
            case.clinic_id,
            species=getattr(case.species, "value", case.species),
            modality=getattr(case.modality, "value", case.modality),
            anatomical_region=getattr(case.anatomical_region, "value", case.anatomical_region),
        ),
        "hidden_for": ("|" + "|".join(case.hidden_for) + "|") if case.hidden_for else None,
        "summary": json.dumps(summary_projection(case), separators=(",", ":")),
        "summary_version": SUMMARY_VERSION,
        "peer_completed_at": pr.completed_at.isoformat() if pr is not None and pr.completed_at else None,
        "activity_at": activity_at(case),
        "species": getattr(case.species, "value", case.species),
        "anatomical_region": getattr(case.anatomical_region, "value", case.anatomical_region),
        "model_conflict": _model_conflict_flag(case),
        "report_delivered": "1" if case.report_delivered_at else None,
        "questions": questions_state(case),
    }


def _has_unread(case: CaseRecord, subject: str) -> bool:
    return any(m.author_id != subject and subject not in m.read_by for m in case.messages)


def message_rows(case: CaseRecord) -> list[tuple[str, str, str, str]]:
    """Rows of the ``case_messages`` side table (0008), used for unread counters in SQL."""
    return [(case.case_id, m.message_id, m.author_id, "|" + "|".join(m.read_by) + "|") for m in case.messages]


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
    exclude_statuses: Optional[frozenset[str]] = None
    assigned_reviewer: Optional[str] = None  # compared lowercased
    unassigned: Optional[bool] = None  # True: no reviewer assigned
    peer_reviewer_open: Optional[str] = None  # compared lowercased
    has_open_peer_review: Optional[bool] = None
    peer_completed_after: Optional[str] = None  # ISO-8601 UTC; finished second reads since then
    patient_id: Optional[str] = None
    patient_ids: Optional[frozenset[str]] = None
    has_patient_id: Optional[bool] = None
    created_after: Optional[str] = None  # ISO-8601 UTC; created_at >= this (inclusive)
    active_after: Optional[str] = None  # ISO-8601 UTC; activity_at >= this (see activity_at)
    # (patient_id, ISO-8601 UTC) pairs: cases of that patient created at or after that time.
    patients_since: Optional[tuple[tuple[str, str], ...]] = None
    owner_subject: Optional[str] = None
    has_review_due: Optional[bool] = None
    due_before: Optional[str] = None  # ISO-8601 UTC; review_due_at <= this (not null)
    species: Optional[frozenset[str]] = None
    care_open: Optional[bool] = None
    report_delivered: Optional[bool] = None  # True: the approved report reached the clinic
    questions: Optional[str] = None  # "open" or "done", see questions_state
    # Cases with a message this subject neither wrote nor read (unread_for), or without one.
    unread_for: Optional[str] = None
    no_unread_for: Optional[str] = None
    model_conflict: bool = False  # True: only cases whose models disagree
    model_conflict_unknown: bool = False  # True: only cases where that is not worked out yet
    modalities: Optional[frozenset[str]] = None
    priorities: Optional[frozenset[str]] = None
    search: Optional[str] = None  # substring of search_text (case-insensitive)
    not_hidden_for: Optional[str] = None  # exclude cases this (lowercased) subject hid
    order: str = "created_desc"  # see ORDERS
    limit: Optional[int] = None
    offset: int = 0
    # Extra internal knobs (not user input).
    case_ids: Optional[frozenset[str]] = field(default=None)

    def __post_init__(self) -> None:
        if self.order not in ORDERS:
            raise ValueError(f"unknown order {self.order!r}")

    def unpaged(self) -> "CaseQuery":
        return replace(self, limit=None, offset=0)


def scope_for_principal(principal: Optional[AuthPrincipal], *, isolation: bool) -> Optional[TenantScope]:
    """SQL-side equivalent of ``can_access_owned``: exactly the same rows."""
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
    checks = (
        query.scope is None or _scope_matches(query.scope, case),
        query.clinic_ids is None or case.clinic_id in query.clinic_ids,
        query.statuses is None or cols["status"] in query.statuses,
        query.exclude_statuses is None or cols["status"] not in query.exclude_statuses,
        query.assigned_reviewer is None or cols["assigned_reviewer"] == _lower(query.assigned_reviewer),
        query.unassigned is None or (cols["assigned_reviewer"] is None) == query.unassigned,
        query.peer_reviewer_open is None or cols["peer_reviewer_open"] == _lower(query.peer_reviewer_open),
        query.has_open_peer_review is None or (cols["peer_reviewer_open"] is not None) == query.has_open_peer_review,
        query.peer_completed_after is None
        or (cols["peer_completed_at"] is not None and cols["peer_completed_at"] >= query.peer_completed_after),
        query.patient_id is None or case.patient_id == query.patient_id,
        query.patient_ids is None or case.patient_id in query.patient_ids,
        query.has_patient_id is None or (case.patient_id is not None) == query.has_patient_id,
        query.created_after is None or case.created_at.isoformat() >= query.created_after,
        query.active_after is None or cols["activity_at"] >= query.active_after,
        query.patients_since is None
        or any(case.patient_id == pid and case.created_at.isoformat() >= ts for pid, ts in query.patients_since),
        query.owner_subject is None or case.owner_subject == query.owner_subject,
        query.has_review_due is None or (case.review_due_at is not None) == query.has_review_due,
        query.due_before is None or (cols["review_due_at"] is not None and cols["review_due_at"] <= query.due_before),
        query.species is None or cols["species"] in query.species,
        query.care_open is None or care_open(case) == query.care_open,
        query.report_delivered is None or (cols["report_delivered"] is not None) == query.report_delivered,
        query.questions is None or cols["questions"] == query.questions,
        query.unread_for is None or _has_unread(case, query.unread_for),
        query.no_unread_for is None or not _has_unread(case, query.no_unread_for),
        not query.model_conflict or cols["model_conflict"] == "1",
        not query.model_conflict_unknown or cols["model_conflict"] is None,
        query.modalities is None or cols["modality"] in query.modalities,
        query.priorities is None or cols["priority"] in query.priorities,
        not query.search or query.search.lower() in cols["search_text"],
        query.not_hidden_for is None or query.not_hidden_for not in case.hidden_for,
        query.case_ids is None or case.case_id in query.case_ids,
    )
    return all(checks)


class _Desc:
    """Sorts its value in reverse inside an otherwise ascending key."""

    __slots__ = ("value",)

    def __init__(self, value: Any) -> None:
        self.value = value

    def __lt__(self, other: "_Desc") -> bool:
        return bool(self.value > other.value)

    def __eq__(self, other: object) -> bool:
        return isinstance(other, _Desc) and self.value == other.value


def sort_key(order: str, case: CaseRecord) -> tuple:
    if order in ("worklist", "worklist_due"):
        rank = priority_rank(getattr(case, "priority", None))
        due_iso = case.review_due_at.isoformat() if case.review_due_at else None
        return _worklist_key(order, rank, due_iso, case.created_at.isoformat(), case.case_id)
    if order == "priority":
        return (priority_rank(getattr(case, "priority", None)), case.created_at, case.case_id)
    if order == "due":
        due = case.review_due_at
        return (due is None, due or case.created_at, case.created_at, case.case_id)
    if order == "updated_desc":
        return (case.updated_at, case.case_id)
    return (case.created_at, case.case_id)


def apply_query(query: CaseQuery, cases: Iterable[CaseRecord]) -> list[CaseRecord]:
    rows = [c for c in cases if case_matches(query, c)]
    rows.sort(key=lambda c: sort_key(query.order, c), reverse=query.order in DESC_ORDERS)
    rows = rows[query.offset :]
    return rows if query.limit is None else rows[: query.limit]


def _worklist_key(order: str, rank: int, due: Optional[str], created: str, case_id: str) -> tuple:
    if order == "worklist":
        return (rank, due is None, _Desc(due or ""), _Desc(created), _Desc(case_id))
    return (rank, due is None, due or "", created, case_id)


def order_by(order: str, prefix: str = "") -> str:
    p = prefix
    if order == "worklist":
        return (
            f"{p}priority_rank ASC, ({p}review_due_at IS NULL) ASC, {p}review_due_at DESC, "
            f"{p}created_at DESC, {p}case_id DESC"
        )
    if order == "worklist_due":
        return (
            f"{p}priority_rank ASC, ({p}review_due_at IS NULL) ASC, {p}review_due_at ASC, "
            f"{p}created_at ASC, {p}case_id ASC"
        )
    if order == "created_asc":
        return f"{p}created_at ASC, {p}case_id ASC"
    if order == "priority":
        return f"{p}priority_rank ASC, {p}created_at ASC, {p}case_id ASC"
    if order == "due":
        return f"({p}review_due_at IS NULL) ASC, {p}review_due_at ASC, {p}created_at ASC, {p}case_id ASC"
    if order == "updated_desc":
        return f"{p}updated_at DESC, {p}case_id DESC"
    return f"{p}created_at DESC, {p}case_id DESC"


def _scope_terms(scope: TenantScope) -> list[tuple[str, str]]:
    return [
        (column, value)
        for column, value in (
            ("clinic_id", scope.clinic_id),
            ("owner_subject", scope.subject),
            ("pet_owner_subject", scope.pet_owner),
        )
        if value is not None
    ]


def sql_where_parts(query: CaseQuery) -> list[tuple[str, list[object]]]:
    """``query`` as disjoint WHERE clauses, one per tenant-scope term (their union = the query).

    "My clinic OR my own cases" cannot use the (clinic_id, created_at) index for ordering;
    each term alone can, so a page is read as a few index-ordered, LIMITed reads and merged.
    Term *i* excludes rows of terms before it (NULL-safe), so no row is returned twice.
    """
    terms = _scope_terms(query.scope) if query.scope is not None else []
    if len(terms) <= 1:
        return [sql_where(query)]
    rest, rest_args = sql_where(replace(query, scope=None))
    out: list[tuple[str, list[object]]] = []
    for i, (column, value) in enumerate(terms):
        clause = [f"{column} = ?"]
        args: list[object] = [value]
        for prev_col, prev_val in terms[:i]:
            clause.append(f"({prev_col} IS NULL OR {prev_col} <> ?)")
            args.append(prev_val)
        out.append((" AND ".join([*clause, rest]), [*args, *rest_args]))
    return out


def row_sort_key(order: str, row: Any) -> tuple:
    """Python mirror of ``order_by`` over selected columns (merging per-term reads)."""
    if order in ("worklist", "worklist_due"):
        rank = row["priority_rank"] if row["priority_rank"] is not None else 9
        return _worklist_key(order, rank, row["review_due_at"], row["created_at"], row["case_id"])
    if order == "priority":
        return (row["priority_rank"] if row["priority_rank"] is not None else 9, row["created_at"], row["case_id"])
    if order == "due":
        due = row["review_due_at"]
        return (due is None, due or "", row["created_at"], row["case_id"])
    if order == "updated_desc":
        return (row["updated_at"], row["case_id"])
    return (row["created_at"], row["case_id"])


def like_escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def sql_where(query: CaseQuery, prefix: str = "") -> tuple[str, list[object]]:
    """``WHERE`` clause (without the keyword) and parameters for ``query``; '1=1' when empty.

    ``prefix`` qualifies column names (``"cases."``) when the query is joined.
    """
    p = prefix
    parts: list[str] = []
    args: list[object] = []

    def _in(column: str, values: Iterable[str]) -> None:
        vals = sorted(values)
        if not vals:
            parts.append("1=0")
            return
        parts.append(f"{p}{column} IN ({', '.join('?' for _ in vals)})")
        args.extend(vals)

    def _eq(column: str, value: object) -> None:
        parts.append(f"{p}{column} = ?")
        args.append(value)

    def _null(column: str, is_null: bool) -> None:
        parts.append(f"{p}{column} IS NULL" if is_null else f"{p}{column} IS NOT NULL")

    if query.scope is not None:
        ors: list[str] = []
        for column, value in (
            ("clinic_id", query.scope.clinic_id),
            ("owner_subject", query.scope.subject),
            ("pet_owner_subject", query.scope.pet_owner),
        ):
            if value is not None:
                ors.append(f"{p}{column} = ?")
                args.append(value)
        parts.append(f"({' OR '.join(ors)})" if ors else "1=0")
    if query.clinic_ids is not None:
        _in("clinic_id", query.clinic_ids)
    if query.statuses is not None:
        _in("status", query.statuses)
    for st in sorted(query.exclude_statuses or ()):
        parts.append(f"{p}status <> ?")
        args.append(st)
    if query.assigned_reviewer is not None:
        _eq("assigned_reviewer", _lower(query.assigned_reviewer))
    if query.unassigned is not None:
        _null("assigned_reviewer", query.unassigned)
    if query.peer_reviewer_open is not None:
        _eq("peer_reviewer_open", _lower(query.peer_reviewer_open))
    if query.has_open_peer_review is not None:
        _null("peer_reviewer_open", not query.has_open_peer_review)
    if query.peer_completed_after is not None:
        parts.append(f"{p}peer_completed_at >= ?")
        args.append(query.peer_completed_after)
    if query.patient_id is not None:
        _eq("patient_id", query.patient_id)
    if query.patient_ids is not None:
        _in("patient_id", query.patient_ids)
    if query.has_patient_id is not None:
        _null("patient_id", not query.has_patient_id)
    if query.created_after is not None:
        parts.append(f"{p}created_at >= ?")
        args.append(query.created_after)
    if query.active_after is not None:
        parts.append(f"{p}activity_at >= ?")
        args.append(query.active_after)
    if query.patients_since is not None:
        if not query.patients_since:
            parts.append("1=0")
        else:
            parts.append(
                "(" + " OR ".join(f"({p}patient_id = ? AND {p}created_at >= ?)" for _ in query.patients_since) + ")"
            )
            for pid, ts in sorted(query.patients_since):
                args.extend((pid, ts))
    if query.owner_subject is not None:
        _eq("owner_subject", query.owner_subject)
    if query.has_review_due is not None:
        _null("review_due_at", not query.has_review_due)
    if query.due_before is not None:
        parts.append(f"{p}review_due_at <= ?")
        args.append(query.due_before)
    if query.species is not None:
        _in("species", query.species)
    if query.model_conflict:
        _eq("model_conflict", "1")
    if query.model_conflict_unknown:
        _null("model_conflict", True)
    if query.care_open is not None:
        _null("care_open", not query.care_open)
    if query.report_delivered is not None:
        _null("report_delivered", not query.report_delivered)
    if query.questions is not None:
        _eq("questions", query.questions)
    for subject, wanted in ((query.unread_for, True), (query.no_unread_for, False)):
        if subject is None:
            continue
        # Same rule as count_unread_messages; ``cases.`` because case_messages has a case_id too.
        exists = (
            "EXISTS (SELECT 1 FROM case_messages um WHERE um.case_id = "
            f"{p or 'cases.'}case_id AND um.author_id <> ? AND um.read_by NOT LIKE ? ESCAPE '\\')"
        )
        parts.append(exists if wanted else f"NOT {exists}")
        args.extend((subject, f"%|{like_escape(subject)}|%"))
    if query.modalities is not None:
        _in("modality", query.modalities)
    if query.priorities is not None:
        _in("priority", query.priorities)
    if query.search:
        parts.append(f"{p}search_text LIKE ? ESCAPE '\\'")
        args.append(f"%{like_escape(query.search.lower())}%")
    if query.not_hidden_for is not None:
        parts.append(f"({p}hidden_for IS NULL OR {p}hidden_for NOT LIKE ? ESCAPE '\\')")
        args.append(f"%|{like_escape(query.not_hidden_for)}|%")
    if query.case_ids is not None:
        _in("case_id", query.case_ids)
    return (" AND ".join(parts) or "1=1"), args
