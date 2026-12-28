"""Expert revision lessons: save a correction once, apply it to similar future drafts."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field

from app.api.deps import get_case_service, get_container
from app.auth.deps import AuthPrincipal, require_auth, require_capability
from app.auth.rbac import CAP_REVIEW
from app.auth.tenancy import can_access_owned
from app.container import AppContainer
from app.llm.gateway import build_lesson_context
from app.llm.lessons import MAX_LESSON_CHARS, RevisionLesson, clean_instruction
from app.llm.privacy import case_known_values
from app.services.case_service import CaseService

router = APIRouter(prefix="/api/v1/lessons", tags=["lessons"], dependencies=[Depends(require_auth)])


class LessonCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    case_id: str = Field(min_length=1, max_length=120)
    instruction: str = Field(min_length=10, max_length=2000)
    reason_codes: list[str] = Field(default_factory=list, max_length=10)


class LessonPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    active: bool | None = None
    instruction: str | None = Field(default=None, min_length=10, max_length=MAX_LESSON_CHARS)


@router.get("", response_model=list[RevisionLesson])
def list_lessons(
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> list[RevisionLesson]:
    isolation = _isolation(container)
    return [x for x in container.lessons.list() if can_access_owned(principal, x, isolation=isolation)]


def _isolation(container: AppContainer) -> bool:
    return bool(container.settings.tenant_isolation and container.settings.auth_enabled)


def _own_lesson(container: AppContainer, lesson_id: str, principal: AuthPrincipal) -> RevisionLesson:
    """The lesson if the caller's clinic may see it; another clinic's lesson is simply not found."""
    lesson = container.lessons.get(lesson_id)
    if lesson is None or not can_access_owned(principal, lesson, isolation=_isolation(container)):
        raise HTTPException(status_code=404, detail="Lesson not found.")
    return lesson


@router.post("", response_model=RevisionLesson, status_code=status.HTTP_201_CREATED)
def create_lesson(
    payload: LessonCreate,
    container: AppContainer = Depends(get_container),
    service: CaseService = Depends(get_case_service),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> RevisionLesson:
    """Remember an expert's revision note for cases like ``case_id`` (same region / species)."""
    case = service.get_case(payload.case_id, principal=principal)
    instruction = clean_instruction(
        payload.instruction,
        known=case_known_values(case),
    )
    if len(instruction) < 10:
        raise HTTPException(status_code=422, detail="Lesson text is too short after removing personal data.")
    return container.lessons.add(
        instruction=instruction,
        context=build_lesson_context(case, case.structured_findings),
        created_by=principal.subject,
        source_case_id=case.case_id,
        reason_codes=payload.reason_codes,
        clinic_id=case.clinic_id,
    )


@router.patch("/{lesson_id}", response_model=RevisionLesson)
def update_lesson(
    lesson_id: str,
    payload: LessonPatch,
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> RevisionLesson:
    current = _own_lesson(container, lesson_id, principal)
    instruction = None
    if payload.instruction is not None:
        # Same masking as on create: the source case's names never enter a lesson.
        source = container.repo.get_case(current.source_case_id) if current.source_case_id else None
        instruction = clean_instruction(payload.instruction, known=case_known_values(source) if source else ())
        if len(instruction) < 10:
            raise HTTPException(status_code=422, detail="Lesson text is too short after removing personal data.")
    lesson = container.lessons.update(lesson_id, active=payload.active, instruction=instruction)
    if lesson is None:
        raise HTTPException(status_code=404, detail="Lesson not found.")
    return lesson


@router.delete("/{lesson_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_lesson(
    lesson_id: str,
    container: AppContainer = Depends(get_container),
    principal: AuthPrincipal = Depends(require_capability(CAP_REVIEW)),
) -> None:
    _own_lesson(container, lesson_id, principal)
    if not container.lessons.delete(lesson_id):
        raise HTTPException(status_code=404, detail="Lesson not found.")
