"""Who hears about a case in-app when the case itself does not say (no ``owner_subject``).

Cases without an owner are legacy / unscoped demo rows. Their notices go to the demo vet, but
only when the case could belong to the demo vet's clinic: a real clinic's case must never be
announced to ``vet@demo.local``.
"""

from __future__ import annotations

from app.auth.security import DEMO_USERS
from app.schemas.case import CaseRecord

DEMO_VET = "vet@demo.local"


def demo_vet_fallback(clinic_id: str | None) -> list[str]:
    """The demo vet, if a notice for ``clinic_id`` may reach them; else nobody."""
    demo = DEMO_USERS.get(DEMO_VET)
    if clinic_id is None or (demo is not None and demo.clinic_id == clinic_id):
        return [DEMO_VET]
    return []


def submitting_vet(case: CaseRecord) -> list[str]:
    """The vet who sent the case (falls back to the demo vet only for unscoped / demo rows)."""
    if case.owner_subject:
        return [case.owner_subject]
    return demo_vet_fallback(case.clinic_id)
