"""Lesions a specialist paints voxel by voxel on an MR/CT series of the case.

Same rules as the other viewer marks (app.services.case_marks): readers see each other's, only
the author changes one, and all of them freeze with the approved report. Volume is worked out
on every read from the stored DICOM geometry and never saved or taken from the client.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, NoReturn

from fastapi import HTTPException, status

from app.auth.principal import AuthPrincipal
from app.clock import utcnow
from app.http_errors import api_error
from app.imaging.voxel_geometry import measure_lesion
from app.schemas.case import CaseRecord
from app.schemas.dicom import DicomSeriesMeta
from app.schemas.enums import Modality
from app.schemas.lesion_mask import (
    LESION_CASE_NUMBERS,
    LESION_MASKS_PER_CASE,
    LesionMask,
    LesionMaskInput,
    LesionMaskUpdate,
    LesionMaskView,
)
from app.services.case_marks import assert_marks_unlocked

if TYPE_CHECKING:
    from app.services.case_host import CaseHostMembers as _MixinBase
else:
    _MixinBase = object


def _refuse(code: int, error: str, message: str) -> NoReturn:
    raise HTTPException(status_code=code, detail=api_error(error, message))


def _series_of(case: CaseRecord, body: LesionMaskInput) -> DicomSeriesMeta:
    """The one MR/CT series of this case that holds every painted slice."""
    unprocessable = status.HTTP_422_UNPROCESSABLE_ENTITY
    wanted = {s.sop_instance_uid for s in body.slices}
    found = [
        series
        for series in (case.dicom_study.series if case.dicom_study else [])
        if wanted & {i.sop_instance_uid for i in series.instances}
    ]
    if len(found) > 1:
        _refuse(unprocessable, "mask_several_series", "One lesion is painted on one series.")
    sizes = {i.sop_instance_uid: (i.rows, i.columns) for s in found for i in s.instances}
    if not wanted <= sizes.keys():
        _refuse(unprocessable, "mark_unknown_slice", "This slice is not part of the case's images.")
    if (found[0].modality or case.modality) not in {Modality.MR, Modality.CT}:
        _refuse(unprocessable, "mask_needs_mr_or_ct", "Voxel marking is only for MR and CT series.")
    if any(sizes[s.sop_instance_uid] != (s.rows, s.columns) for s in body.slices):
        _refuse(unprocessable, "mask_wrong_size", "The mask does not match the slice's size.")
    return found[0]


def _own_mask(case: CaseRecord, mask_id: str, principal: AuthPrincipal) -> LesionMask:
    mask = next((m for m in case.lesion_masks if m.mask_id == mask_id), None)
    if mask is None:
        _refuse(status.HTTP_404_NOT_FOUND, "mask_not_found", "Lesion marking not found.")
    if mask.author_subject != principal.subject:
        _refuse(status.HTTP_403_FORBIDDEN, "mask_not_yours", "Only the reader who painted it can change it.")
    return mask


def _put(case: CaseRecord, mask: LesionMask) -> None:
    others = [m for m in case.lesion_masks if m.mask_id != mask.mask_id]
    full = len(others) >= LESION_MASKS_PER_CASE
    if full or sum(m.numbers for m in others) + mask.numbers > LESION_CASE_NUMBERS:
        _refuse(status.HTTP_409_CONFLICT, "masks_full", "This case has too many lesion markings; delete some first.")
    case.lesion_masks = sorted([*others, mask], key=lambda m: m.created_at)


def lesion_views(case: CaseRecord) -> list[LesionMaskView]:
    series = {s.series_instance_uid: s.instances for s in (case.dicom_study.series if case.dicom_study else [])}
    out = []
    for mask in case.lesion_masks:
        m = measure_lesion(mask.slices, series.get(mask.series_instance_uid, []))
        out.append(
            LesionMaskView(
                **mask.model_dump(),
                voxel_count=m.voxel_count,
                volume_mm3=m.volume_mm3,
                volume_problem=m.problem,
                center_mm=m.center_mm,
            )
        )
    return out


class CaseLesionMasksMixin(_MixinBase):
    """Voxel lesion masks for CaseService."""

    def list_lesion_masks(self, case_id: str, *, principal: AuthPrincipal) -> list[LesionMaskView]:
        return lesion_views(self.get_case(case_id, principal=principal))

    def add_lesion_mask(self, case_id: str, body: LesionMaskInput, *, principal: AuthPrincipal) -> list[LesionMaskView]:
        def apply(case: CaseRecord) -> LesionMask:
            assert_marks_unlocked(case)
            series = _series_of(case, body)
            mask = LesionMask(
                **body.model_dump(),
                series_instance_uid=series.series_instance_uid,
                author_subject=principal.subject,
            )
            _put(case, mask)
            return mask

        case, mask = self.mutate_case(case_id, apply, principal=principal)
        self._emit_audit("lesion_mask.add", principal=principal, resource=f"{case.case_id}/{mask.mask_id}")
        return lesion_views(case)

    def update_lesion_mask(
        self, case_id: str, mask_id: str, body: LesionMaskUpdate, *, principal: AuthPrincipal
    ) -> list[LesionMaskView]:
        def apply(case: CaseRecord) -> None:
            assert_marks_unlocked(case)
            old = _own_mask(case, mask_id, principal)
            if old.revision != body.revision:
                _refuse(status.HTTP_409_CONFLICT, "mask_changed", "This marking was changed elsewhere; open it again.")
            if _series_of(case, body).series_instance_uid != old.series_instance_uid:
                _refuse(
                    status.HTTP_422_UNPROCESSABLE_ENTITY, "mask_several_series", "One lesion is painted on one series."
                )
            _put(
                case,
                old.model_copy(
                    update={
                        "label": body.label,
                        "slices": body.slices,
                        "revision": old.revision + 1,
                        "updated_at": utcnow(),
                    }
                ),
            )

        case, _ = self.mutate_case(case_id, apply, principal=principal)
        self._emit_audit("lesion_mask.update", principal=principal, resource=f"{case.case_id}/{mask_id}")
        return lesion_views(case)

    def delete_lesion_mask(self, case_id: str, mask_id: str, *, principal: AuthPrincipal) -> list[LesionMaskView]:
        def apply(case: CaseRecord) -> None:
            assert_marks_unlocked(case)
            mask = _own_mask(case, mask_id, principal)
            case.lesion_masks = [m for m in case.lesion_masks if m is not mask]

        case, _ = self.mutate_case(case_id, apply, principal=principal)
        self._emit_audit("lesion_mask.delete", principal=principal, resource=f"{case.case_id}/{mask_id}")
        return lesion_views(case)
