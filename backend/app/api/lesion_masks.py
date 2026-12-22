"""Lesions painted voxel by voxel on MR/CT series (see app.services.case_lesion_masks)."""

from __future__ import annotations

from fastapi import APIRouter, Depends

from app.api.deps import get_container
from app.auth.deps import AuthPrincipal, require_auth, require_capability
from app.auth.rbac import CAP_REVIEW
from app.container import AppContainer
from app.schemas.lesion_mask import LesionMaskInput, LesionMaskUpdate, LesionMaskView

router = APIRouter(prefix="/api/v1/cases", tags=["cases"], dependencies=[Depends(require_auth)])


@router.get("/{case_id}/lesion-masks", response_model=list[LesionMaskView])
def list_lesion_masks(
    case_id: str,
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> list[LesionMaskView]:
    return container.cases.list_lesion_masks(case_id, principal=principal)


@router.post("/{case_id}/lesion-masks", response_model=list[LesionMaskView])
def add_lesion_mask(
    case_id: str,
    body: LesionMaskInput,
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> list[LesionMaskView]:
    return container.cases.add_lesion_mask(case_id, body, principal=principal)


@router.put("/{case_id}/lesion-masks/{mask_id}", response_model=list[LesionMaskView])
def update_lesion_mask(
    case_id: str,
    mask_id: str,
    body: LesionMaskUpdate,
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> list[LesionMaskView]:
    return container.cases.update_lesion_mask(case_id, mask_id, body, principal=principal)


@router.delete("/{case_id}/lesion-masks/{mask_id}", response_model=list[LesionMaskView])
def delete_lesion_mask(
    case_id: str,
    mask_id: str,
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> list[LesionMaskView]:
    return container.cases.delete_lesion_mask(case_id, mask_id, principal=principal)
