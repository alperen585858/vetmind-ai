"""Expert response SLA: urgent/STAT = 24h, others = 48h."""

from __future__ import annotations

from collections.abc import Callable
from contextlib import AbstractContextManager, nullcontext
from datetime import datetime, timedelta

from app.clock import utcnow as _now
from app.schemas.case import CaseRecord
from app.schemas.enums import CaseLifecycleStatus

URGENT_PRIORITIES = frozenset({"urgent", "stat"})
SLA_HOURS_URGENT = 24
SLA_HOURS_STANDARD = 48
# Notify assignee when remaining time is at or below this threshold.
WARN_WITHIN_HOURS = 6
# Worklist "little time left" tab: overdue or due within this many hours (SLA_ATTENTION_WITHIN_MS
# in the frontend).
ATTENTION_WITHIN_HOURS = 12

OPEN_REVIEW_STATUSES = frozenset(
    {
        CaseLifecycleStatus.AWAITING_REVIEW,
        CaseLifecycleStatus.MANUAL_REVIEW,
    }
)


# Set by the app container: picks a radiologist for an unassigned case that starts
# waiting for review (app.services.radiologist_assignment). None = manual only.
_auto_assigner: Callable[[CaseRecord], bool] | None = None


def auto_assign_batch() -> AbstractContextManager[object]:
    """Group many ``apply_review_sla`` calls (the SLA sweep) so the assigner reads its
    policy, radiologists and load once instead of once per case."""
    owner = getattr(_auto_assigner, "__self__", None)
    batch = getattr(owner, "batch", None)
    return batch() if callable(batch) else nullcontext()


def set_auto_assigner(fn: Callable[[CaseRecord], bool] | None) -> None:
    global _auto_assigner
    _auto_assigner = fn



def is_urgent_priority(priority: str | None) -> bool:
    return (priority or "normal") in URGENT_PRIORITIES


def sla_hours_for(priority: str | None) -> int:
    return SLA_HOURS_URGENT if is_urgent_priority(priority) else SLA_HOURS_STANDARD


def compute_review_due_at(since: datetime, priority: str | None) -> datetime:
    return since + timedelta(hours=sla_hours_for(priority))


def apply_review_sla(
    case: CaseRecord,
    *,
    now: datetime | None = None,
    restart: bool = False,
    auto_assign: bool = True,
) -> bool:
    """
    Ensure review_due_at is set while the case awaits expert response.
    Returns True when the case object was mutated. ``auto_assign=False`` keeps an
    unassigned case unassigned (someone just cleared the assignment by hand).
    """
    now = now or _now()
    changed = False

    if case.status not in OPEN_REVIEW_STATUSES:
        if case.review_due_at is not None:
            case.review_due_at = None
            changed = True
        return changed

    if restart or case.awaiting_review_since is None:
        case.awaiting_review_since = now
        changed = True

    if auto_assign and not case.assigned_reviewer_id and _auto_assigner is not None and _auto_assigner(case):
        changed = True

    due = compute_review_due_at(case.awaiting_review_since, case.priority)
    if case.review_due_at != due:
        case.review_due_at = due
        changed = True
    return changed


def clear_review_sla(case: CaseRecord) -> bool:
    """Clear open due clock after expert responds (approve/reject/revision)."""
    if case.review_due_at is None:
        return False
    case.review_due_at = None
    return True


def remaining_seconds(case: CaseRecord, *, now: datetime | None = None) -> float | None:
    if case.review_due_at is None:
        return None
    now = now or _now()
    return (case.review_due_at - now).total_seconds()
