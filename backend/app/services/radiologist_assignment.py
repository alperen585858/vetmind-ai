"""Automatic radiologist assignment.

When a case starts waiting for a radiologist and nobody is assigned yet, the system
admin's rules pick one:

1. Rules are checked top to bottom; the first rule whose conditions all match wins
   (empty condition = any). Conditions: clinic, modality, anatomical region, urgent only.
2. No rule matches → if ``balance_rest`` is on, the radiologist with the fewest open
   cases gets it.

Only active radiologists who can see the case are candidates: with tenant isolation a
radiologist sees their own clinic's cases only, so a rule naming someone from another
clinic is skipped. Manual assignment always stays possible and is never overwritten.
A radiologist on leave gets no case automatically; their rules are skipped, and when everyone is
away the case waits unassigned in the queue. Cases they already have stay with them.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import date
from typing import Any, Optional
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field

from app.auth.principal import AuthPrincipal
from app.auth.tenancy import can_access_owned
from app.clock import utcnow
from app.review_sla import OPEN_REVIEW_STATUSES, is_urgent_priority, sla_hours_for
from app.schemas.case import CaseRecord
from app.services.activity import append_activity
from app.services.app_settings_store import AppSettingsStore
from app.services.case_columns import CaseQuery
from app.services.repository import CaseRepository
from app.services.workflow_store import WorkflowStore

SETTINGS_KEY = "radiologist_assignment"
AUTO_ACTOR = "system:auto-assign"

_log = logging.getLogger(__name__)


class AssignmentRule(BaseModel):
    model_config = ConfigDict(extra="forbid")

    rule_id: str = Field(default_factory=lambda: uuid4().hex[:10])
    reviewer_id: str
    clinic_id: Optional[str] = None
    modality: Optional[str] = None
    anatomical_region: Optional[str] = None
    urgent_only: bool = False


class AssignmentPolicy(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool = False
    balance_rest: bool = True
    rules: list[AssignmentRule] = Field(default_factory=list, max_length=200)


def on_leave(away_until: date | None) -> bool:
    """``away_until`` is the last day away."""
    return away_until is not None and utcnow().date() <= away_until


def _enum_value(value: object) -> Optional[str]:
    if value is None:
        return None
    return str(getattr(value, "value", value))


def rule_matches(rule: AssignmentRule, case: CaseRecord) -> bool:
    if rule.clinic_id and rule.clinic_id != case.clinic_id:
        return False
    if rule.modality and rule.modality != _enum_value(case.modality):
        return False
    if rule.anatomical_region and rule.anatomical_region != _enum_value(case.anatomical_region):
        return False
    if rule.urgent_only and not is_urgent_priority(case.priority):
        return False
    return True


_ASSIGNMENT_KINDS = frozenset({"radiologist_assigned", "radiologist_reassigned", "radiologist_unassigned"})


def _assigned_by_hand(case: CaseRecord) -> bool:
    """Someone assigned or cleared the radiologist themselves: their choice stands."""
    return any(e.kind in _ASSIGNMENT_KINDS and e.actor_subject != AUTO_ACTOR for e in case.activity)


class RadiologistAssigner:
    def __init__(
        self,
        settings_store: AppSettingsStore,
        users: WorkflowStore,
        repo: CaseRepository,
        *,
        tenant_isolation: bool,
        notifications: Any = None,
    ) -> None:
        self._settings = settings_store
        self._users = users
        self._repo = repo
        self._isolation = tenant_isolation
        self._notifications = notifications
        # Per-thread cache while a sweep assigns many cases (see ``batch``).
        self._local = threading.local()

    # ------------------------------------------------------------------- batch
    @contextmanager
    def batch(self) -> Iterator[None]:
        """Assign many cases with one read of the policy, the radiologists and their load.

        The SLA sweep calls ``auto_assign`` once per unassigned open case; without this each
        call re-read every open case and every user. Inside the block the load counts the
        assignments made so far, so balancing gives the same answer as one-by-one.
        """
        outer = getattr(self._local, "cache", None)
        if outer is None:
            self._local.cache = {}
        try:
            yield
        finally:
            if outer is None:
                self._local.cache = None

    def _cached(self, key: str, compute):  # type: ignore[no-untyped-def]
        cache = getattr(self._local, "cache", None)
        if cache is None:
            return compute()
        if key not in cache:
            cache[key] = compute()
        return cache[key]

    # ------------------------------------------------------------------ policy
    def policy(self) -> AssignmentPolicy:
        return self._cached("policy", self._read_policy)

    def _read_policy(self) -> AssignmentPolicy:
        raw = self._settings.get(SETTINGS_KEY)
        if not raw:
            return AssignmentPolicy()
        try:
            return AssignmentPolicy.model_validate(raw)
        except ValueError:
            _log.warning("Stored radiologist assignment policy is invalid; ignoring it.")
            return AssignmentPolicy()

    def save_policy(self, policy: AssignmentPolicy, *, actor: str) -> AssignmentPolicy:
        known = {u.email for u in self._radiologists()}
        unknown = sorted({r.reviewer_id for r in policy.rules} - known)
        if unknown:
            raise ValueError(f"Unknown or inactive radiologist: {', '.join(unknown)}")
        self._settings.set(SETTINGS_KEY, policy.model_dump(mode="json"), updated_by=actor)
        return policy

    # -------------------------------------------------------------- candidates
    def _radiologists(self) -> list:
        return self._cached(
            "radiologists", lambda: [u for u in self._users.list_users() if u.role == "expert" and u.active]
        )

    def _on_leave(self) -> set[str]:
        return {u.email for u in self._radiologists() if on_leave(u.away_until)}

    def candidates(self, case: CaseRecord) -> list[str]:
        """Radiologists allowed to see this case."""
        # Same rule as opening the case (tenancy.can_access_owned): a case with no clinic
        # is admin-only under isolation, so nobody is offered it rather than someone who
        # would be notified and then get "case not found".
        return [
            u.email
            for u in self._radiologists()
            if can_access_owned(
                AuthPrincipal(subject=u.email, role=u.role, via="jwt", clinic_id=u.clinic_id),
                case,
                isolation=self._isolation,
            )
        ]

    def clinic_peers(self, case: CaseRecord) -> list[str]:
        """Radiologists of the case's own clinic who may open it (for second reads)."""
        if not case.clinic_id:
            return []
        same = {u.email for u in self._radiologists() if u.clinic_id == case.clinic_id}
        return [r for r in self.candidates(case) if r in same]

    def _open_load(self) -> dict[str, int]:
        return self._cached("load", self._count_open_load)

    def _count_open_load(self) -> dict[str, int]:
        """Open reviews per radiologist (lowercased e-mail), counted in the store."""
        statuses = frozenset(getattr(st, "value", st) for st in OPEN_REVIEW_STATUSES)
        return self._repo.count_by_reviewer(CaseQuery(statuses=statuses))

    def choose(self, case: CaseRecord, policy: Optional[AssignmentPolicy] = None) -> tuple[Optional[str], str]:
        """(radiologist, reason) for this case, or (None, reason) when no rule applies."""
        policy = policy or self.policy()
        if not policy.enabled:
            return None, "disabled"
        allowed = set(self.candidates(case)) - self._on_leave()
        for index, rule in enumerate(policy.rules, start=1):
            if rule.reviewer_id in allowed and rule_matches(rule, case):
                return rule.reviewer_id, f"rule {index}"
        if policy.balance_rest and allowed:
            load = self._open_load()
            pick = min(sorted(allowed), key=lambda email: load.get(email.lower(), 0))
            return pick, "least loaded"
        return None, "no match"

    # ------------------------------------------------------------------ hook
    def auto_assign(self, case: CaseRecord) -> bool:
        """Called when a case is waiting for review. Mutates ``case``; True when assigned."""
        if case.assigned_reviewer_id or case.status not in OPEN_REVIEW_STATUSES:
            return False
        if _assigned_by_hand(case):
            return False
        try:
            reviewer, reason = self.choose(case)
        except Exception:  # never block the analysis pipeline on assignment
            _log.exception("Automatic radiologist assignment failed for %s", case.case_id)
            return False
        if not reviewer:
            return False
        case.assigned_reviewer_id = reviewer
        cache = getattr(self._local, "cache", None)
        if cache is not None and "load" in cache:
            cache["load"][reviewer] = cache["load"].get(reviewer, 0) + 1  # the next pick sees it
        append_activity(case, kind="radiologist_assigned", actor_subject=AUTO_ACTOR, detail=f"{reviewer} ({reason})")
        self._notify_assignee(case)
        return True

    def _notify_assignee(self, case: CaseRecord) -> None:
        """Same message a manual assignment sends (CaseLifecycleMixin.update_assignment)."""
        if self._notifications is None or not case.assigned_reviewer_id:
            return
        urgent = is_urgent_priority(case.priority)
        title = "STAT atama" if case.priority == "stat" else ("Acil atama" if urgent else "Radyolog ataması")
        try:
            self._notifications.notify(
                recipient_subject=case.assigned_reviewer_id,
                kind="urgent_assignment" if urgent else "radiologist_assigned",
                title=title,
                body=f"{case.patient_name} · {case.case_id} · yanıt süresi {sla_hours_for(case.priority)} saat",
                link_path=f"/vakalar/{case.case_id}/calisma",
                # Same key as a manual assignment, so the radiologist is told once.
                dedupe_key=f"radiologist_assigned:{case.case_id}:{case.assigned_reviewer_id}",
                case_id=case.case_id,
                clinic_id=case.clinic_id,
            )
        except Exception:  # a notification failure must not undo the assignment
            _log.exception("Could not notify %s about auto-assigned case %s", case.assigned_reviewer_id, case.case_id)
