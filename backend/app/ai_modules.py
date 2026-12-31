"""Which studies the AI may read, one module at a time (owner, 2026-12-31).

The first module is the cat's head on MR. A study outside every open module gets no AI
reading and no AI draft: it goes straight to the specialist. A module also draws only on
its own knowledge: sources, example reports and lessons of another species or region stay out.

``VETMIND_AI_MODULES`` names the open modules, comma separated. ``all`` lifts the limit
(evaluation scripts and tests); it is not for clinics.
"""

from __future__ import annotations

from dataclasses import dataclass

ALL_MODULES = "all"


@dataclass(frozen=True)
class AiModule:
    module_id: str
    species: str
    region: str
    modality: str


MODULES: dict[str, AiModule] = {
    m.module_id: m for m in (AiModule("feline-brain-mr", species="feline", region="BRAIN", modality="MR"),)
}
DEFAULT_MODULES = "feline-brain-mr"


def _text(value: object) -> str:
    return str(getattr(value, "value", value) or "")


def module_for(*, species: object, region: object, modality: object) -> AiModule | None:
    """The module made for this kind of study, open or not."""
    key = (_text(species).lower(), _text(region).upper(), _text(modality).upper())
    return next((m for m in MODULES.values() if (m.species, m.region, m.modality) == key), None)


def parse_modules(raw: str | None) -> frozenset[str] | None:
    """Ids of the open modules; None = no limit. An unknown name stops start-up: a typing
    mistake must neither open the AI for everything nor close it without a word."""
    names = {n.strip().lower() for n in (raw or DEFAULT_MODULES).split(",") if n.strip()}
    if names == {ALL_MODULES}:
        return None
    unknown = sorted(names - MODULES.keys())
    if unknown or not names:
        raise RuntimeError(
            f"VETMIND_AI_MODULES: unknown module(s) {unknown}; use {sorted(MODULES)} or '{ALL_MODULES}' alone."
        )
    return frozenset(names)
