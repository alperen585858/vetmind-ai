"""Measurements and arrows a reader keeps on slices (#347).

The viewer's finished distance, angle, VHS, cord and arrow marks are stored on the case, so they
are still there after a reload or on another device. Each reader has their own marks: others see
them but only the author may delete one. A slice can also be kept as a key image (#411), a mark
without points. A mark must lie on a slice of the case's own study. They are working marks, not part of the report; once a
report is approved they no longer change (the report itself is never touched here).
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from fastapi import HTTPException, status

from app.auth.principal import AuthPrincipal
from app.http_errors import api_error
from app.schemas.case import VIEWER_MARKS_PER_CASE, CaseRecord, ViewerMark, ViewerMarkCreate
from app.schemas.enums import CaseLifecycleStatus

if TYPE_CHECKING:
    from app.services.case_host import CaseHostMembers as _MixinBase
else:
    _MixinBase = object


def marks_locked(case: CaseRecord) -> bool:
    """Marks freeze with the approved report, the same rule as the report's evidence."""
    draft = case.draft_report
    return case.status == CaseLifecycleStatus.APPROVED or (draft is not None and bool(draft.immutable))


def assert_marks_unlocked(case: CaseRecord) -> None:
    if marks_locked(case):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=api_error("marks_locked", "The report is approved; its marks no longer change."),
        )


def case_slices(case: CaseRecord) -> set[str]:
    """SOP instance UIDs of the case's own images."""
    stored = {i.sop_instance_uid for s in case.dicom_study.series for i in s.instances} if case.dicom_study else set()
    frames = (f.sop_instance_uid for s in case.model_input.series for f in s.frames) if case.model_input else ()
    return stored | {uid for uid in frames if uid}


def _same_key_image(a: ViewerMark, b: ViewerMark) -> bool:
    return (
        a.kind == b.kind == "key"
        and a.author_subject == b.author_subject
        and (a.sop_instance_uid, a.frame_index) == (b.sop_instance_uid, b.frame_index)
    )


class CaseMarksMixin(_MixinBase):
    """Viewer marks for CaseService."""

    def list_viewer_marks(self, case_id: str, *, principal: AuthPrincipal) -> list[ViewerMark]:
        return list(self.get_case(case_id, principal=principal).viewer_marks)

    def add_viewer_mark(
        self, case_id: str, body: ViewerMarkCreate, *, principal: AuthPrincipal
    ) -> list[ViewerMark]:
        mark = ViewerMark(**body.model_dump(), author_subject=principal.subject)

        def apply(case: CaseRecord) -> None:
            assert_marks_unlocked(case)
            if mark.sop_instance_uid not in case_slices(case):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail=api_error("mark_unknown_slice", "This slice is not part of the case's images."),
                )
            if any(_same_key_image(m, mark) for m in case.viewer_marks):
                return
            if len(case.viewer_marks) >= VIEWER_MARKS_PER_CASE:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=api_error("marks_full", "This case has too many marks; delete some first."),
                )
            # A retry re-runs this on a fresh read: the mark is added once.
            if all(m.mark_id != mark.mark_id for m in case.viewer_marks):
                case.viewer_marks.append(mark)

        case, _ = self.mutate_case(case_id, apply, principal=principal)
        self._emit_audit("viewer_mark.add", principal=principal, resource=f"{case.case_id}/{mark.mark_id}")
        return list(case.viewer_marks)

    def delete_viewer_mark(self, case_id: str, mark_id: str, *, principal: AuthPrincipal) -> list[ViewerMark]:
        def apply(case: CaseRecord) -> None:
            assert_marks_unlocked(case)
            mark = next((m for m in case.viewer_marks if m.mark_id == mark_id), None)
            if mark is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=api_error("mark_not_found", "Mark not found."),
                )
            if mark.author_subject != principal.subject:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail=api_error("mark_not_yours", "Only the reader who drew a mark can delete it."),
                )
            case.viewer_marks = [m for m in case.viewer_marks if m.mark_id != mark_id]

        case, _ = self.mutate_case(case_id, apply, principal=principal)
        self._emit_audit("viewer_mark.delete", principal=principal, resource=f"{case.case_id}/{mark_id}")
        return list(case.viewer_marks)
