"""Admin: live AI architecture diagram (which component is real, mock, fallen back or off)."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, Query

from app.api.deps import get_container
from app.auth.deps import require_auth, require_capability
from app.auth.rbac import CAP_ADMIN
from app.container import AppContainer
from app.llm.usage import usage_ledger
from app.services.architecture_english import in_english
from app.services.architecture_status import build_architecture

router = APIRouter(
    prefix="/api/v1/admin",
    tags=["admin"],
    dependencies=[Depends(require_auth)],
)


@router.get("/architecture")
def architecture(
    lang: Literal["tr", "en"] = Query(default="tr"),
    container: AppContainer = Depends(get_container),
    _auth=Depends(require_capability(CAP_ADMIN)),
) -> dict:
    diagram = build_architecture(container)
    return in_english(diagram) if lang == "en" else diagram


@router.get("/llm-usage")
def llm_usage(
    days: int = Query(default=14, ge=1, le=30),
    _auth=Depends(require_capability(CAP_ADMIN)),
) -> dict:
    """Tokens, calls, time and (when prices are set) cost of model calls: today, last 7 days, daily."""
    return usage_ledger().summary(days=days)
