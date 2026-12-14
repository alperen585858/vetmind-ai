"""Case lists, worklist and the clinic dashboard (part of CaseService)."""

from __future__ import annotations

import logging
from dataclasses import replace
from types import SimpleNamespace

from app.auth.principal import AuthPrincipal
from app.auth.tenancy import can_access_owned
from app.schemas.case import (
    CaseSummary,
    ClinicDashboardStats,
)
from app.schemas.enums import (
    CaseLifecycleStatus,
)
from app.services.case_columns import CaseQuery, scope_for_principal, summary_from_projection, unread_in_projection

_log = logging.getLogger(__name__)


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
