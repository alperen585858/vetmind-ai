"""Measurements and arrows readers keep on slices (#347; see app.services.case_marks)."""

from __future__ import annotations

from fastapi import APIRouter, Depends

from app.api.deps import get_container
from app.auth.deps import AuthPrincipal, require_auth, require_capability
from app.auth.rbac import CAP_REVIEW
from app.container import AppContainer
from app.schemas.case import ViewerMark, ViewerMarkCreate

router = APIRouter(prefix="/api/v1/cases", tags=["cases"], dependencies=[Depends(require_auth)])


@router.get("/{case_id}/marks", response_model=list[ViewerMark])
def list_marks(
    case_id: str,
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> list[ViewerMark]:
    return container.cases.list_viewer_marks(case_id, principal=principal)


@router.post("/{case_id}/marks", response_model=list[ViewerMark])
def add_mark(
    case_id: str,
    body: ViewerMarkCreate,
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> list[ViewerMark]:
    return container.cases.add_viewer_mark(case_id, body, principal=principal)


@router.delete("/{case_id}/marks/{mark_id}", response_model=list[ViewerMark])
def delete_mark(
    case_id: str,
    mark_id: str,
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> list[ViewerMark]:
    return container.cases.delete_viewer_mark(case_id, mark_id, principal=principal)
