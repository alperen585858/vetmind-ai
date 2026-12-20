"""Case lists, worklist and the clinic dashboard (part of CaseService)."""

from __future__ import annotations

import logging
from collections.abc import Iterable
from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from typing import TYPE_CHECKING, Iterator

from app.auth.principal import AuthPrincipal
from app.auth.rbac import CAP_REVIEW
from app.auth.tenancy import can_access_owned
from app.clock import utcnow
from app.review_sla import ATTENTION_WITHIN_HOURS, OPEN_REVIEW_STATUSES
from app.schemas.case import (
    CaseRecord,
    CaseSummary,
    ClinicDashboardStats,
)
from app.schemas.enums import (
    CaseLifecycleStatus,
)
from app.services.case_columns import CaseQuery, scope_for_principal, summary_from_projection, unread_in_projection

_log = logging.getLogger(__name__)

# The trend chart's "with the radiologist" line.
_IN_REVIEW = frozenset({CaseLifecycleStatus.AWAITING_REVIEW.value, CaseLifecycleStatus.REVISION_REQUESTED.value})
# The worklist's "Acil" tab: STAT and urgent cases.
_URGENT_PRIORITIES = frozenset({"stat", "urgent"})


def _attention_cutoff() -> str:
    """Due times at or before this need attention: overdue or within ATTENTION_WITHIN_HOURS."""
    return (utcnow() + timedelta(hours=ATTENTION_WITHIN_HOURS)).isoformat()


# Rows per read when every matching case is streamed (CSV export).
_EXPORT_PAGE = 500


@dataclass(frozen=True)
class CaseListFilter:
    """Case list filters (#343). Filters are ANDed; values within one filter are ORed.

    ``overdue`` = still awaiting a report (not approved, rejected or cancelled) and the review
    due time has passed, the same rule as the list's "Gecikmiş" card.
    """

    statuses: frozenset[str] | None = None
    exclude_statuses: frozenset[str] | None = None
    overdue: bool = False
    modalities: frozenset[str] | None = None
    species: frozenset[str] | None = None
    priorities: frozenset[str] | None = None
    assigned_to: str | None = None  # reviewer e-mail, or "unassigned"
    submitted_by: str | None = None  # owner_subject of the sending vet
    q: str | None = None

    def query_filters(self) -> dict[str, object]:
        out: dict[str, object] = {}
        excluded = set(self.exclude_statuses or ())
        if self.overdue:
            excluded |= _FINISHED
            out["due_before"] = utcnow().isoformat()
        if excluded:
            out["exclude_statuses"] = frozenset(excluded)
        if self.modalities:
            out["modalities"] = self.modalities
        if self.species:
            out["species"] = self.species
        if self.priorities:
            out["priorities"] = self.priorities
        assigned = (self.assigned_to or "").strip()
        if assigned == "unassigned":
            out["unassigned"] = True
        elif assigned:
            out["assigned_reviewer"] = assigned
        sender = (self.submitted_by or "").strip()
        if sender:
            out["owner_subject"] = sender
        search = (self.q or "").strip().lower()
        if search:
            out["search"] = search
        return out


# Patients per follow-up candidate query (two SQL parameters each).
_PATIENT_BATCH = 200


if TYPE_CHECKING:
    from app.services.case_host import CaseHostMembers as _MixinBase
else:
    _MixinBase = object


class CaseListingMixin(_MixinBase):
    """Read-side listing for CaseService."""

    def _reviewer_name(self, subject: str | None, cache: dict[str, str | None] | None = None) -> str | None:
        """Display name of the assigned expert (#77); cached per listing call."""
        if not subject:
            return None
        if cache is not None and subject in cache:
            return cache[subject]
        name = self.collaboration._note_author_name(subject)
        if cache is not None:
            cache[subject] = name
        return name

    # ------------------------------------------------------------------ queries
    def _visible_query(
        self, principal: AuthPrincipal | None, statuses: frozenset[str] | None = None, **filters: object
    ) -> CaseQuery:
        """Rows ``principal`` may list: tenant scope, pet-owner rule and "hide from my list"."""
        if principal is not None and principal.role == "owner" and principal.via == "jwt":
            # Pet owners only see finalized (approved) cases linked to them.
            approved = frozenset({CaseLifecycleStatus.APPROVED.value})
            statuses = approved if statuses is None else statuses & approved
        return CaseQuery(
            scope=scope_for_principal(principal, isolation=self._tenant_isolation),  # type: ignore[attr-defined]
            statuses=statuses,
            not_hidden_for=principal.subject.strip().lower() if principal is not None else None,
            **filters,  # type: ignore[arg-type]
        )

    def _summaries(self, query: CaseQuery, principal: AuthPrincipal | None) -> list[CaseSummary]:
        """List rows from the stored projection (no full case documents are parsed)."""
        isolation = self._tenant_isolation  # type: ignore[attr-defined]
        names: dict[str, str | None] = {}
        subject = principal.subject if principal is not None and principal.via != "disabled" else None
        # Same readers as the Models tab.
        sees_models = principal is not None and principal.can(CAP_REVIEW)
        out: list[CaseSummary] = []
        for proj in self._repo.query_summaries(query):  # type: ignore[attr-defined]
            # The SQL scope already matches can_access_owned; keep it as the authoritative gate.
            if principal is not None and not can_access_owned(
                principal, SimpleNamespace(**_owner_fields(proj)), isolation=isolation
            ):
                _log.warning("case %s matched the SQL scope but failed the tenancy check", proj.get("case_id"))
                continue
            out.append(
                summary_from_projection(
                    proj,
                    assigned_reviewer_name=self._reviewer_name(proj.get("assigned_reviewer_id"), names),
                    submitted_by_name=self._reviewer_name(proj.get("owner_subject"), names),
                    unread_messages=unread_in_projection(proj, subject) if subject else 0,
                    model_conflicts=proj.get("_model_conflicts") if sees_models else None,
                )
            )
        return out

    def list_cases(self, *, principal: AuthPrincipal | None = None) -> list[CaseSummary]:
        return self.page_cases(principal=principal)[0]

    def clinic_activity_cases(
        self, *, principal: AuthPrincipal | None, since: datetime, clinic_ids: frozenset[str]
    ) -> tuple[list[CaseSummary], dict[str, datetime]]:
        """(cases active since ``since``, the latest case of each listed clinic that has none).

        Same scope as the caller's list; hiding a case from one's own list does not change counts."""
        base = replace(self._visible_query(principal), not_hidden_for=None)
        recent = self._summaries(replace(base, active_after=since.isoformat()), principal)
        last: dict[str, datetime] = {}
        for cid in sorted(clinic_ids - {c.clinic_id for c in recent if c.clinic_id}):
            for row in self._summaries(replace(base, clinic_ids=frozenset({cid}), limit=1), principal):
                at = row.created_at
                last[cid] = at if at.tzinfo else at.replace(tzinfo=timezone.utc)
        return recent, last

    def insight_cases(self, *, principal: AuthPrincipal | None, since: datetime) -> list[CaseRecord | CaseSummary]:
        """The visible cases clinic insights can be affected by (Initiative 1, D).

        Active since ``since`` (created, approved, flagged or follow-up due), under review, or
        care-open, plus the later studies of their follow-ups. Insights built from these equal
        insights built from every visible case as long as ``since`` covers their longest
        window (90 days), but an old clinic history is not read.
        """
        base = self._visible_query(principal)
        open_review = frozenset(s.value for s in OPEN_REVIEW_STATUSES)
        queries = [
            replace(base, active_after=since.isoformat()),
            replace(base, statuses=open_review if base.statuses is None else base.statuses & open_review),
            replace(base, care_open=True),
        ]
        found: dict[str, CaseRecord | CaseSummary] = {}
        for query in queries:
            for row in self._summaries(query, principal):
                found.setdefault(row.case_id, row)
        # A control study is sent after its plan was set (care_alerts.follow_up_done_by), so only
        # studies newer than the oldest plan that can still change a figure are read.
        first_day = since.date()
        plans = [
            c
            for c in found.values()
            if c.follow_up is not None and (c.follow_up.dismissed_at is None or c.follow_up.due_date >= first_day)
        ]
        later: list[CaseQuery] = []
        # Per patient: from that patient's oldest such plan on (not the clinic's oldest plan).
        oldest: dict[str, datetime] = {}
        for c in plans:
            if c.patient_id and c.follow_up is not None:
                at = c.follow_up.set_at
                oldest[c.patient_id] = min(at, oldest.get(c.patient_id, at))
        pairs = sorted((pid, at.isoformat()) for pid, at in oldest.items())
        for i in range(0, len(pairs), _PATIENT_BATCH):
            later.append(replace(base, patients_since=tuple(pairs[i : i + _PATIENT_BATCH])))
        unnamed = [c.follow_up.set_at for c in plans if not c.patient_id and c.follow_up is not None]
        if unnamed:
            later.append(replace(base, has_patient_id=False, created_after=min(unnamed).isoformat()))
        # A summary omits the DICOM acquisition day. Read complete records only for the
        # bounded follow-up candidate queries, preserving the same tenant access check.
        isolation = self._tenant_isolation  # type: ignore[attr-defined]
        for query in later:
            for case in self._repo.query_cases(query):  # type: ignore[attr-defined]
                if principal is None or can_access_owned(principal, case, isolation=isolation):
                    found[case.case_id] = case
        return list(found.values())

    def page_cases(
        self,
        *,
        principal: AuthPrincipal | None = None,
        limit: int | None = None,
        offset: int = 0,
        sort: str = "created_desc",
        q: str | None = None,
        filters: CaseListFilter | None = None,
    ) -> tuple[list[CaseSummary], int]:
        """Visible cases, newest first by default; ``(rows, total)`` (total counted in SQL).

        ``q`` searches every visible case in SQL (case id, patient, breed, clinic), not only
        the pages a client has loaded (#306)."""
        query = replace(self._list_query(principal, filters, q), order=sort, limit=limit, offset=offset)
        rows = self._summaries(query, principal)
        total = len(rows) if limit is None and not offset else self._repo.count_cases(query)  # type: ignore[attr-defined]
        return rows, total

    def _list_query(
        self, principal: AuthPrincipal | None, filters: CaseListFilter | None, q: str | None = None
    ) -> CaseQuery:
        f = filters or CaseListFilter()
        if q is not None and not f.q:
            f = replace(f, q=q)
        return self._visible_query(principal, f.statuses or None, **f.query_filters())

    def iter_case_rows(
        self, *, principal: AuthPrincipal | None, filters: CaseListFilter | None = None, sort: str = "created_desc"
    ) -> Iterator[CaseSummary]:
        """Every matching visible case, read one page at a time (CSV export, #343)."""
        query = replace(self._list_query(principal, filters), order=sort)
        offset = 0
        while True:
            page = self._summaries(replace(query, limit=_EXPORT_PAGE, offset=offset), principal)
            yield from page
            if len(page) < _EXPORT_PAGE:
                return
            offset += _EXPORT_PAGE

    def export_case_rows(
        self, *, principal: AuthPrincipal | None, filters: CaseListFilter | None = None, sort: str = "created_desc"
    ) -> Iterator[CaseSummary]:
        """Rows of the CSV export; the export itself is audited (patient and owner names leave)."""
        self._emit_audit("cases.exported", principal=principal, resource="cases", detail="csv")  # type: ignore[attr-defined]
        return self.iter_case_rows(principal=principal, filters=filters, sort=sort)

    def case_list_counts(self, *, principal: AuthPrincipal | None) -> dict[str, object]:
        """Card counters of the case list over every visible case, counted in SQL (#343).

        ``all`` leaves cancelled drafts out, ``in_progress`` = awaiting a report, ``failed`` =
        analysis failed or rejected. ``experts``: assigned radiologists with their case count.
        """
        base = self._visible_query(principal)
        by_status: dict[str, int] = {}
        for (st, _pr), n in self._repo.count_by_status_priority(base).items():  # type: ignore[attr-defined]
            by_status[st] = by_status.get(st, 0) + n
        total = sum(by_status.values())
        cancelled = by_status.get(CaseLifecycleStatus.CANCELLED.value, 0)
        finished = sum(by_status.get(s, 0) for s in _FINISHED)
        overdue = self._repo.count_cases(self._list_query(principal, CaseListFilter(overdue=True)))  # type: ignore[attr-defined]
        names: dict[str, str | None] = {}
        experts = [
            {"id": rid, "name": self._reviewer_name(rid, names), "count": n}
            for rid, n in sorted(self._repo.count_by_reviewer(base).items())  # type: ignore[attr-defined]
        ]
        return {
            "all": total - cancelled,
            "in_progress": total - finished,
            "overdue": overdue,
            "approved": by_status.get(CaseLifecycleStatus.APPROVED.value, 0),
            "failed": by_status.get(CaseLifecycleStatus.FAILED.value, 0)
            + by_status.get(CaseLifecycleStatus.REJECTED.value, 0),
            "cancelled": cancelled,
            "by_status": by_status,
            "experts": experts,
        }

    def _worklist_query(
        self,
        principal: AuthPrincipal | None,
        *,
        status: str | Iterable[str] | None = None,
        modality: str | None = None,
        priority: str | Iterable[str] | None = None,
        assigned_to: str | None = None,
        q: str | None = None,
        sla: bool = False,
        model_conflict: bool = False,
    ) -> CaseQuery:
        wanted_status = [status] if isinstance(status, str) else list(status or ())
        status_set = frozenset(s.strip().lower() for s in wanted_status if s and s.strip())
        modality_u = (modality or "").strip().upper()
        wanted = [priority] if isinstance(priority, str) else list(priority or ())
        priorities = frozenset(p.strip().lower() for p in wanted if p and p.strip())
        assigned = (assigned_to or "").strip()
        search = (q or "").strip().lower()
        filters: dict[str, object] = {}
        # Cancelled drafts never belong on a worklist unless asked for explicitly.
        statuses = status_set or None
        if not status_set:
            filters["exclude_statuses"] = _CANCELLED
        if modality_u:
            filters["modalities"] = frozenset({modality_u})
        if priorities:
            filters["priorities"] = priorities
        if sla:
            filters["due_before"] = _attention_cutoff()
        if assigned == "unassigned":
            filters["unassigned"] = True
        elif assigned:
            filters["assigned_reviewer"] = assigned
        if search:
            filters["search"] = search
        if model_conflict:
            filters["model_conflict"] = True
        return self._visible_query(principal, statuses, **filters)

    def list_worklist(
        self,
        *,
        principal: AuthPrincipal | None = None,
        status: str | Iterable[str] | None = None,
        modality: str | None = None,
        priority: str | None = None,
        assigned_to: str | None = None,
        q: str | None = None,
    ) -> list[CaseSummary]:
        """Radiologist worklist: tenant-filtered summaries with optional filters."""
        return self.page_worklist(
            principal=principal, status=status, modality=modality, priority=priority, assigned_to=assigned_to, q=q
        )[0]

    def page_worklist(
        self,
        *,
        principal: AuthPrincipal | None = None,
        status: str | Iterable[str] | None = None,
        modality: str | None = None,
        priority: str | Iterable[str] | None = None,
        assigned_to: str | None = None,
        q: str | None = None,
        limit: int | None = None,
        offset: int = 0,
        sort: str = "priority",
        sla: bool = False,
        model_conflict: bool = False,
    ) -> tuple[list[CaseSummary], int]:
        """Worklist page, STAT > urgent > high > normal then oldest first by default.

        ``sla``: only cases overdue or due within ``ATTENTION_WITHIN_HOURS``.
        """
        self.sweep_sla_if_due()  # type: ignore[attr-defined]
        base = self._worklist_query(
            principal, status=status, modality=modality, priority=priority, assigned_to=assigned_to, q=q, sla=sla,
            model_conflict=model_conflict,
        )
        query = replace(base, order=sort, limit=limit, offset=offset)
        rows = self._summaries(query, principal)
        total = len(rows) if limit is None and not offset else self._repo.count_cases(query)  # type: ignore[attr-defined]
        return rows, total

    def worklist_counts(
        self,
        *,
        principal: AuthPrincipal | None,
        status: str | Iterable[str] | None = None,
        modality: str | None = None,
        q: str | None = None,
        model_conflict: bool = False,
    ) -> dict[str, object]:
        """Worklist tab counters, counted in SQL (#368).

        ``all`` / ``urgent`` / ``sla`` / ``mine`` / ``model_conflicts`` follow the search, modality
        and "models disagree" filters, as the tabs do; ``by_modality`` and ``by_region`` describe the whole queue of ``status``.
        """
        self.sweep_sla_if_due()  # type: ignore[attr-defined]
        base = self._worklist_query(principal, status=status, modality=modality, q=q, model_conflict=model_conflict)
        queue = self._worklist_query(principal, status=status)
        me = (principal.subject or "").strip() if principal is not None else ""
        count = self._repo.count_cases
        by_region: dict[str, int] = {}
        for region, n in self._repo.count_by_column(queue, "anatomical_region").items():
            key = (region or "OTHER").upper()
            by_region[key] = by_region.get(key, 0) + n
        return {
            "all": count(base),
            "urgent": count(replace(base, priorities=_URGENT_PRIORITIES)),
            "sla": count(replace(base, due_before=_attention_cutoff())),
            "mine": count(replace(base, assigned_reviewer=me)) if me else 0,
            "model_conflicts": count(replace(base, model_conflict=True))
            if principal is not None and principal.can(CAP_REVIEW)
            else None,
            "by_modality": {
                (m or "").upper(): n for m, n in self._repo.count_by_column(queue, "modality").items() if m
            },
            "by_region": by_region,
        }

    def case_trend(
        self, *, principal: AuthPrincipal | None, days: int = 7, utc_offset_minutes: int = 0
    ) -> list[dict[str, object]]:
        """Cases created per local day over the last ``days`` days, with their current state (#368).

        Days follow the viewer's calendar (``utc_offset_minutes``); only the window's rows are read.
        """
        offset = timedelta(minutes=utc_offset_minutes)
        today = (utcnow() + offset).date()
        first = today - timedelta(days=days - 1)
        start_utc = datetime(first.year, first.month, first.day, tzinfo=timezone.utc) - offset
        query = replace(self._visible_query(principal), created_after=start_utc.isoformat())
        out = {
            (first + timedelta(days=i)).isoformat(): {"created": 0, "approved": 0, "in_review": 0} for i in range(days)
        }
        for created_at, status in self._repo.created_status_rows(query):
            local = (datetime.fromisoformat(created_at) + offset).date().isoformat()
            row = out.get(local)
            if row is None:
                continue
            row["created"] += 1
            if status == CaseLifecycleStatus.APPROVED.value:
                row["approved"] += 1
            elif status in _IN_REVIEW:
                row["in_review"] += 1
        return [{"day": day, **row} for day, row in out.items()]

    def vet_overview(
        self,
        *,
        principal: AuthPrincipal | None,
        todo_limit: int = 4,
        recent_limit: int = 5,
        weeks: int = 8,
        utc_offset_minutes: int = 0,
    ) -> dict[str, object]:
        """The vet dashboard over every visible case (#368): where the cases are, what needs the
        vet, cases sent per week, species and the newest cases. Counted in SQL; only the listed
        cases are read as list rows, all with the same visible query (clinic scope)."""
        base = self._visible_query(principal)
        live = replace(base, exclude_statuses=_CANCELLED)
        by_status: dict[str, int] = {}
        for (st, _pr), n in self._repo.count_by_status_priority(live).items():  # type: ignore[attr-defined]
            by_status[st] = by_status.get(st, 0) + n
        approved = by_status.get(CaseLifecycleStatus.APPROVED.value, 0)
        shared = self._repo.count_cases(  # type: ignore[attr-defined]
            replace(base, statuses=frozenset({CaseLifecycleStatus.APPROVED.value}), report_delivered=True)
        )
        pipeline = {
            "preparing": sum(by_status.get(s, 0) for s in _PREPARING),
            "review": sum(by_status.get(s, 0) for s in _IN_REVIEW_ALL),
            "ready": approved - shared,
            "shared": shared,
        }

        species = {"dog": 0, "cat": 0, "other": 0}
        for value, n in self._repo.count_by_column(live, "species").items():  # type: ignore[attr-defined]
            species[_SPECIES_KEYS.get(value or "", "other")] += n

        # What needs the vet, most pressing first; a case is listed once (first matching kind).
        subject = principal.subject if principal is not None and principal.via != "disabled" else None
        kinds: list[tuple[str, CaseQuery | None]] = [
            ("failed", replace(base, statuses=frozenset({CaseLifecycleStatus.FAILED.value}))),
            ("messages", replace(base, unread_for=subject, exclude_statuses=frozenset(
                {CaseLifecycleStatus.FAILED.value, CaseLifecycleStatus.CANCELLED.value}
            )) if subject else None),
            ("report", replace(
                base, statuses=frozenset({CaseLifecycleStatus.APPROVED.value}), report_delivered=False, no_unread_for=subject
            )),
            ("draft", replace(base, statuses=_DRAFT, no_unread_for=subject)),
        ]
        todo_counts: dict[str, int] = {}
        todos: list[dict[str, object]] = []
        for kind, query in kinds:
            n = self._repo.count_cases(query) if query is not None else 0  # type: ignore[attr-defined]
            todo_counts[kind] = n
            room = todo_limit - len(todos)
            if n and room > 0 and query is not None:
                listed = self._summaries(replace(query, order="created_desc", limit=room), principal)
                todos.extend({"kind": kind, "case": c} for c in listed)

        # Sent and not back yet, least time left first (a failed analysis is a to-do instead).
        waiting = _IN_REVIEW_ALL | frozenset({CaseLifecycleStatus.ANALYZING.value})
        on_the_way = (
            self._summaries(replace(base, statuses=waiting, order="due", limit=todo_limit), principal) if todo_limit else []
        )

        # Cases sent per week (Monday first, viewer's calendar), oldest week first.
        offset = timedelta(minutes=utc_offset_minutes)
        today = (utcnow() + offset).date()
        monday = today - timedelta(days=today.weekday())
        first = monday - timedelta(weeks=weeks - 1)
        start_utc = datetime(first.year, first.month, first.day, tzinfo=timezone.utc) - offset
        per_week = [0] * weeks
        for created_at, _status in self._repo.created_status_rows(  # type: ignore[attr-defined]
            replace(live, created_after=start_utc.isoformat())
        ):
            idx = ((datetime.fromisoformat(created_at) + offset).date() - first).days // 7
            if 0 <= idx < weeks:
                per_week[idx] += 1

        return {
            "pipeline": pipeline,
            "species": species,
            "todo_counts": todo_counts,
            "todo_total": sum(todo_counts.values()),
            "todos": todos,
            "on_the_way": on_the_way,
            "weeks": [
                {"start": (first + timedelta(weeks=i)).isoformat(), "count": n} for i, n in enumerate(per_week)
            ],
            "recent": self._summaries(replace(live, order="created_desc", limit=recent_limit), principal)
            if recent_limit
            else [],
        }

    def team_workload(self, *, principal: AuthPrincipal | None, per_person: int = 4) -> dict[str, object]:
        """Who carries which cases (#368): per radiologist and per sending vet, over every visible case.

        Counts come from light rows (no payloads); each person's first ``per_person`` cases are
        read with the same visible query, so the clinic scope holds for both.
        """
        now = utcnow().isoformat()
        soon = _attention_cutoff()
        cancelled = frozenset({CaseLifecycleStatus.CANCELLED.value})
        base = self._visible_query(principal, exclude_statuses=cancelled)

        def counts() -> dict[str, int]:
            return {"total": 0, "open": 0, "overdue": 0, "due_soon": 0, "approved": 0}

        reviewers: dict[str, dict[str, int]] = {}
        senders: dict[str, dict[str, int]] = {}
        # One vet may be stored as 'Vet@x' and 'vet@x': counted once, listed from every spelling.
        spellings: dict[str, set[str]] = {}
        unassigned_open = overdue_all = 0
        for reviewer, sender, status, due in self._repo.workload_rows(base):  # type: ignore[attr-defined]
            is_open = status not in _FINISHED
            late = is_open and due is not None and due < now
            touched = [reviewers.setdefault(reviewer, counts())] if reviewer else []
            if sender:
                key = sender.strip().lower()
                spellings.setdefault(key, set()).add(sender)
                touched.append(senders.setdefault(key, counts()))
            if late:
                overdue_all += 1
            if not reviewer and is_open:
                unassigned_open += 1
            for row in touched:
                row["total"] += 1
                if status == CaseLifecycleStatus.APPROVED.value:
                    row["approved"] += 1
                if is_open:
                    row["open"] += 1
                    if late:
                        row["overdue"] += 1
                    elif due is not None and due <= soon:
                        row["due_soon"] += 1

        def first(**filters: object) -> list[CaseSummary]:
            return self._summaries(replace(base, limit=per_person, **filters), principal)  # type: ignore[arg-type]

        def sent_by(subjects: set[str]) -> list[CaseSummary]:
            rows = [c for subject in sorted(subjects) for c in first(owner_subject=subject, order="created_desc")]
            rows.sort(key=lambda c: (c.created_at, c.case_id), reverse=True)
            return rows[:per_person]

        open_only = {"exclude_statuses": _FINISHED}
        names: dict[str, str | None] = {}
        return {
            "reviewers": [
                {
                    "id": rid,
                    "name": self._reviewer_name(rid, names),
                    **c,
                    "open_cases": first(assigned_reviewer=rid, order="due", **open_only) if c["open"] else [],
                }
                for rid, c in sorted(reviewers.items())
            ],
            "senders": [
                {"email": email, **c, "recent": sent_by(spellings[email])}
                for email, c in sorted(senders.items())
            ],
            "unassigned_open": unassigned_open,
            "unassigned_cases": first(unassigned=True, order="due", **open_only) if unassigned_open else [],
            "overdue": overdue_all,
        }

    def clinic_dashboard(
        self,
        *,
        principal: AuthPrincipal | None = None,
        q: str | None = None,
        status: str | None = None,
    ) -> ClinicDashboardStats:
        """Clinic board counters over the same rows as the worklist, counted in SQL."""
        self.sweep_sla_if_due()  # type: ignore[attr-defined]
        query = self._worklist_query(principal, status=status, q=q)
        counts = self._repo.count_by_status_priority(query)  # type: ignore[attr-defined]
        terminal = {CaseLifecycleStatus.APPROVED.value, CaseLifecycleStatus.REJECTED.value}
        subject = principal.subject if principal is not None and principal.via != "disabled" else None
        return ClinicDashboardStats(
            active_cases=sum(n for (st, _p), n in counts.items() if st not in terminal),
            awaiting_review=sum(n for (st, _p), n in counts.items() if st == CaseLifecycleStatus.AWAITING_REVIEW.value),
            urgent_cases=sum(n for (_st, pr), n in counts.items() if pr in {"urgent", "stat"}),
            completed_reports=sum(n for (st, _p), n in counts.items() if st == CaseLifecycleStatus.APPROVED.value),
            unread_messages=self._repo.count_unread_messages(query, subject) if subject else 0,  # type: ignore[attr-defined]
        )


_CANCELLED = frozenset({CaseLifecycleStatus.CANCELLED.value})
# Vet dashboard stages (the screen's pipelineStage): draft + AI analysis = "preparing".
_DRAFT = frozenset(
    {CaseLifecycleStatus.CREATED.value, CaseLifecycleStatus.AWAITING_CLASSIFICATION_CONFIRMATION.value}
)
_PREPARING = _DRAFT | frozenset({CaseLifecycleStatus.ANALYZING.value, CaseLifecycleStatus.FAILED.value})
_IN_REVIEW_ALL = frozenset(
    {
        CaseLifecycleStatus.AWAITING_REVIEW.value,
        CaseLifecycleStatus.REVISION_REQUESTED.value,
        CaseLifecycleStatus.MANUAL_REVIEW.value,
    }
)
_SPECIES_KEYS = {"canine": "dog", "feline": "cat"}
# A report is no longer awaited (the list's isAwaitingReport is false).
_FINISHED = frozenset(
    {CaseLifecycleStatus.APPROVED.value, CaseLifecycleStatus.REJECTED.value, CaseLifecycleStatus.CANCELLED.value}
)


def _owner_fields(proj: dict) -> dict:
    return {
        "clinic_id": proj.get("clinic_id"),
        "owner_subject": proj.get("owner_subject"),
        "pet_owner_subject": proj.get("pet_owner_subject"),
    }
