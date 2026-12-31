"""Which studies the AI writes a draft for, so the screens can say it before a case is sent."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict

from app.ai_modules import MODULES
from app.api.deps import get_container
from app.auth.deps import require_auth
from app.container import AppContainer

router = APIRouter(prefix="/api/v1/ai-modules", tags=["ai-modules"], dependencies=[Depends(require_auth)])


class AiModuleView(BaseModel):
    model_config = ConfigDict(extra="forbid")

    module_id: str
    species: str
    region: str
    modality: str


class AiModulesView(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # False: no limit is set (tests and evaluation), and ``modules`` is empty.
    limited: bool
    modules: list[AiModuleView]


@router.get("", response_model=AiModulesView)
def list_ai_modules(container: AppContainer = Depends(get_container)) -> AiModulesView:
    open_modules = container.ai_modules
    return AiModulesView(
        limited=open_modules is not None,
        modules=[
            AiModuleView(module_id=m.module_id, species=m.species, region=m.region, modality=m.modality)
            for m in MODULES.values()
            if open_modules is not None and m.module_id in open_modules
        ],
    )
