"""Case lists, worklist and the clinic dashboard (part of CaseService)."""

from __future__ import annotations

import logging
from dataclasses import replace
from datetime import datetime
from types import SimpleNamespace

from app.auth.principal import AuthPrincipal
from app.auth.tenancy import can_access_owned
from app.review_sla import OPEN_REVIEW_STATUSES
from app.schemas.case import (
    CaseSummary,
    ClinicDashboardStats,
)
from app.schemas.enums import (
    CaseLifecycleStatus,
)
from app.services.case_columns import CaseQuery, scope_for_principal, summary_from_projection, unread_in_projection

_log = logging.getLogger(__name__)
# Patients per follow-up candidate query (two SQL parameters each).
_PATIENT_BATCH = 200


class CaseListingMixin:
    """Read-side listing for CaseService."""

    def _reviewer_name(self, subject: str | None, cache: dict[str, str | None] | None = None) -> str | None:
        """Display name of the assigned expert (#77); cached per listing call."""
        if not subject:
            return None
        if cache is not None and subject in cache:
            return cache[subject]
        name = self._note_author_name(subject)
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
        out: list[CaseSummary] = []
        for proj in self._repo.query_summaries(query):  # type: ignore[attr-defined]
            # The SQL scope already matches can_access_owned; keep it as the authoritative gate.
            if principal is not None and not can_access_owned(principal, SimpleNamespace(**_owner_fields(proj)), isolation=isolation):
                _log.warning("case %s matched the SQL scope but failed the tenancy check", proj.get("case_id"))
                continue
            out.append(
                summary_from_projection(
                    proj,
                    assigned_reviewer_name=self._reviewer_name(proj.get("assigned_reviewer_id"), names),
                    submitted_by_name=self._reviewer_name(proj.get("owner_subject"), names),
                    unread_messages=unread_in_projection(proj, subject) if subject else 0,
                )
            )
        return out

    def list_cases(self, *, principal: AuthPrincipal | None = None) -> list[CaseSummary]:
        return self.page_cases(principal=principal)[0]

    def insight_cases(self, *, principal: AuthPrincipal | None, since: datetime) -> list[CaseSummary]:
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
        found: dict[str, CaseSummary] = {}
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
        for query in later:
            for row in self._summaries(query, principal):
                found.setdefault(row.case_id, row)
        return list(found.values())

    def page_cases(
        self,
        *,
        principal: AuthPrincipal | None = None,
        limit: int | None = None,
        offset: int = 0,
        sort: str = "created_desc",
        q: str | None = None,
    ) -> tuple[list[CaseSummary], int]:
        """Visible cases, newest first by default; ``(rows, total)`` (total counted in SQL).

        ``q`` searches every visible case in SQL (case id, patient, breed, clinic), not only
        the pages a client has loaded (#306)."""
        search = (q or "").strip().lower()
        base = self._visible_query(principal, search=search) if search else self._visible_query(principal)
        query = replace(base, order=sort, limit=limit, offset=offset)
        rows = self._summaries(query, principal)
        total = len(rows) if limit is None and not offset else self._repo.count_cases(query)  # type: ignore[attr-defined]
        return rows, total

    def _worklist_query(
        self,
        principal: AuthPrincipal | None,
        *,
        status: str | None = None,
        modality: str | None = None,
        priority: str | None = None,
        assigned_to: str | None = None,
        q: str | None = None,
    ) -> CaseQuery:
        status_l = (status or "").strip().lower()
        modality_u = (modality or "").strip().upper()
        priority_l = (priority or "").strip().lower()
        assigned = (assigned_to or "").strip()
        search = (q or "").strip().lower()
        filters: dict[str, object] = {}
        # Cancelled drafts never belong on a worklist unless asked for explicitly.
        statuses = frozenset({status_l}) if status_l else None
        if not status_l:
            filters["exclude_statuses"] = _CANCELLED
        if modality_u:
            filters["modalities"] = frozenset({modality_u})
        if priority_l:
            filters["priorities"] = frozenset({priority_l})
        if assigned == "unassigned":
            filters["unassigned"] = True
        elif assigned:
            filters["assigned_reviewer"] = assigned
        if search:
            filters["search"] = search
        return self._visible_query(principal, statuses, **filters)

    def list_worklist(
        self,
        *,
        principal: AuthPrincipal | None = None,
        status: str | None = None,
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
        status: str | None = None,
        modality: str | None = None,
        priority: str | None = None,
        assigned_to: str | None = None,
        q: str | None = None,
        limit: int | None = None,
        offset: int = 0,
        sort: str = "priority",
    ) -> tuple[list[CaseSummary], int]:
        """Worklist page, STAT > urgent > high > normal then oldest first by default."""
        self.sweep_sla_if_due()  # type: ignore[attr-defined]
        base = self._worklist_query(
            principal, status=status, modality=modality, priority=priority, assigned_to=assigned_to, q=q
        )
        query = replace(base, order=sort, limit=limit, offset=offset)
        rows = self._summaries(query, principal)
        total = len(rows) if limit is None and not offset else self._repo.count_cases(query)  # type: ignore[attr-defined]
        return rows, total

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


def _owner_fields(proj: dict) -> dict:
    return {
        "clinic_id": proj.get("clinic_id"),
        "owner_subject": proj.get("owner_subject"),
        "pet_owner_subject": proj.get("pet_owner_subject"),
    }
