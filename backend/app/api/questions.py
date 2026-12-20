"""Questions between vet and radiologist over all cases (see app.services.question_inbox)."""

from __future__ import annotations

from fastapi import APIRouter, Depends

from app.api.deps import get_container
from app.auth.deps import AuthPrincipal, require_auth, require_capability
from app.auth.rbac import CAP_CASE_READ
from app.container import AppContainer
from app.services.question_inbox import QuestionCount, QuestionOverview

router = APIRouter(prefix="/api/v1/questions", tags=["questions"], dependencies=[Depends(require_auth)])


@router.get("", response_model=QuestionOverview)
def list_questions(
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> QuestionOverview:
    return container.questions.overview(principal=principal)


@router.get("/count", response_model=QuestionCount)
def count_questions(
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_CASE_READ)),
) -> QuestionCount:
    return container.questions.count(principal=principal)
