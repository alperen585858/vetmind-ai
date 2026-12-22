"""Expert response SLA per priority. Defaults: urgent/STAT = 24h, others = 48h; set per
priority with VETMIND_SLA_HOURS (e.g. ``stat=4,urgent=12,high=24,normal=48``)."""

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
DEFAULT_SLA_HOURS: dict[str, float] = {
    "stat": SLA_HOURS_URGENT,
    "urgent": SLA_HOURS_URGENT,
    "high": SLA_HOURS_STANDARD,
    "normal": SLA_HOURS_STANDARD,
}
# Notify assignee when remaining time is at or below this threshold (a quarter of a shorter
# window: a 4-hour STAT is not "running out" from its first minute).
WARN_WITHIN_HOURS = 6
# Worklist "little time left" tab: overdue or due within this many hours (SLA_ATTENTION_WITHIN_MS
# in the frontend).
ATTENTION_WITHIN_HOURS = 12

# Longest time between the two steps of a rewrite (the writer model gives up well before it).
REWRITE_WITHIN = timedelta(minutes=15)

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


# Set by the app container from VETMIND_SLA_HOURS; missing priorities keep their default.
_sla_hours: dict[str, float] = dict(DEFAULT_SLA_HOURS)


def set_sla_hours(hours: dict[str, float] | None) -> None:
    global _sla_hours
    _sla_hours = {**DEFAULT_SLA_HOURS, **(hours or {})}


def parse_sla_hours(raw: str | None) -> dict[str, float]:
    """``"stat=4,urgent=12"`` → ``{"stat": 4.0, "urgent": 12.0}``; a bad entry stops start-up."""
    out: dict[str, float] = {}
    for part in (raw or "").split(","):
        if not part.strip():
            continue
        key, _, value = part.partition("=")
        key = key.strip().lower()
        if key not in DEFAULT_SLA_HOURS:
            raise ValueError(f"VETMIND_SLA_HOURS: unknown priority {key!r} (use {', '.join(DEFAULT_SLA_HOURS)}).")
        try:
            hours = float(value)
        except ValueError:
            raise ValueError(f"VETMIND_SLA_HOURS: {key}={value!r} is not a number of hours.") from None
        if not 0.25 <= hours <= 24 * 14:
            raise ValueError(f"VETMIND_SLA_HOURS: {key}={hours} is outside 0.25–336 hours.")
        out[key] = hours
    return out



def is_urgent_priority(priority: str | None) -> bool:
    return (priority or "normal") in URGENT_PRIORITIES


def sla_hours_for(priority: str | None) -> float:
    hours = _sla_hours.get(priority or "normal", _sla_hours["normal"])
    return int(hours) if float(hours).is_integer() else hours  # "24 saat", not "24.0 saat"


def warn_within_hours(priority: str | None) -> float:
    return min(WARN_WITHIN_HOURS, sla_hours_for(priority) / 4)


def compute_review_due_at(since: datetime, priority: str | None) -> datetime:
    return since + timedelta(hours=sla_hours_for(priority))


def apply_review_sla(
    case: CaseRecord,
    *,
    now: datetime | None = None,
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

    if case.review_answered_at is not None or case.awaiting_review_since is None:
        if case.first_report_since is None:
            # The report time counts from the first wait, also when no report was approved yet.
            case.first_report_since = case.awaiting_review_since
        case.awaiting_review_since = now
        case.review_answered_at = None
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


def answer_review(case: CaseRecord) -> None:
    """The expert sent the case back (reject/revision): the wait is over. If the case comes back
    for review later, a new wait starts then, instead of one that is overdue on arrival."""
    clear_review_sla(case)
    if case.review_answered_at is None:  # a second answer to the same wait does not move it
        case.review_answered_at = _now()


def resume_wait(case: CaseRecord, *, now: datetime | None = None) -> None:
    """A rewrite in the workspace is a revision request and, right after it, the new draft: nobody else
    had the case in between, so the clinic's wait goes on with the clock it had. A case that was sent
    back earlier, or whose report was approved before, gets a new wait instead."""
    answered = case.review_answered_at
    if answered is None or case.report_available_at is not None:
        return
    if (now or _now()) - answered <= REWRITE_WITHIN:
        case.review_answered_at = None


def later_wait_key(case: CaseRecord) -> str:
    """Makes "overdue" notices of a case that came back differ from those of its first wait,
    which would otherwise count as already sent. Empty for the first wait."""
    if case.first_report_since is None or case.awaiting_review_since is None:
        return ""
    return f":{case.awaiting_review_since.isoformat()}"


def remaining_seconds(case: CaseRecord, *, now: datetime | None = None) -> float | None:
    if case.review_due_at is None:
        return None
    now = now or _now()
    return (case.review_due_at - now).total_seconds()
