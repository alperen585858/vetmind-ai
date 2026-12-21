"""When a specialist's work on a case begins, and what that closes.

Once a specialist acts on a case (draft, warnings, figures, evidence, review, regeneration)
the clinic can no longer withdraw it (CaseLifecycleMixin.is_withdrawable), and a withdrawn
(cancelled) case can no longer be worked on. Callers run these under the case lock on the
case object they then save, so a withdrawal and the first specialist action are ordered.
"""

from __future__ import annotations

from fastapi import HTTPException, status

from app.clock import utcnow as _now
from app.http_errors import api_error
from app.schemas.case import CaseRecord
from app.schemas.enums import CaseLifecycleStatus


def refuse_cancelled(case: CaseRecord | None) -> None:
    """A cancelled (withdrawn) case keeps its record but is never reported or approved."""
    if case is not None and case.status == CaseLifecycleStatus.CANCELLED:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=api_error("case_cancelled", "This case was cancelled; it can no longer be reported."),
        )


def start_review(case: CaseRecord) -> None:
    """A specialist acts on the case: refuse a cancelled case and mark the review as started."""
    refuse_cancelled(case)
    if case.review_started_at is None:
        case.review_started_at = _now()


def review_started(case: CaseRecord) -> bool:
    """A specialist has acted on the case. New cases carry ``review_started_at`` (set by every
    specialist report action). Cases from before it show it in what a specialist leaves
    behind: a review entry, an evidence or manual-start history entry, a second version, or a
    draft that was edited (the AI draft is
    created with equal times), started by hand, given verdicts, figures or a reviewer."""
    if case.review_started_at is not None or case.review_history:
        return True
    # Evidence review and a manual start leave history entries (case_evidence, init_manual_report).
    if any(a.kind.startswith("evidence_") or a.kind == "manual_report_init" for a in case.activity):
        return True
    # More than one version: a regeneration or a revision happened (safe side: refuse).
    if len(case.report_versions or []) > 1:
        return True
    draft = case.draft_report
    if draft is None:
        return False
    return (
        draft.updated_at > draft.created_at
        or draft.revision_notes == "manual-init"
        or bool(draft.warning_verdicts)
        or bool(draft.figure_specs)
        or draft.reviewed_by is not None
    )
