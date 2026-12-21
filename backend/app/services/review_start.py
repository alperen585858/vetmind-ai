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
