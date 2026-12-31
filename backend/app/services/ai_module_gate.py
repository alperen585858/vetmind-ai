"""Refuse AI work the open AI modules do not cover (app/ai_modules.py)."""

from __future__ import annotations

from fastapi import HTTPException, status

from app.http_errors import api_error
from app.orchestration.orchestrator import AIOrchestrator
from app.schemas.case import CaseRecord


def refuse_outside_ai_module(orchestrator: AIOrchestrator, case: CaseRecord) -> None:
    """A first analysis is not refused: it sends the case to the specialist without a draft."""
    if orchestrator.outside_ai_module(case):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=api_error("ai_outside_module", "The AI does not support this kind of study yet."),
        )
