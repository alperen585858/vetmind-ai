"""Response-side visibility of radiologist-only case fields.

Services always work on the full record; filtering happens only on what is returned
to the caller. (Filtering inside CaseService.get_case made services save the stripped
copy back, which deleted internal notes whenever a vet added a clinical note.)
"""

from __future__ import annotations

from app.auth.principal import AuthPrincipal
from app.auth.rbac import CAP_REVIEW
from app.schemas.case import CaseRecord

# Roles that may see radiologist working material (internal notes, AI chat).
RADIOLOGIST_VIEW_ROLES = frozenset({"expert", "admin", "demo", "service"})


def can_see_radiologist_fields(principal: AuthPrincipal | None) -> bool:
    if principal is None or principal.via != "jwt":
        return True  # auth disabled / API key: trusted demo or service caller
    return principal.role in RADIOLOGIST_VIEW_ROLES


# Peer review (radiologist QA) is also for the clinic manager, never for the referring vet.
PEER_REVIEW_VIEW_ROLES = RADIOLOGIST_VIEW_ROLES | {"clinic_owner"}


def case_for_principal(case: CaseRecord, principal: AuthPrincipal | None) -> CaseRecord:
    """Copy of ``case`` with radiologist-only material removed for vets/owners."""
    if principal is not None and not principal.can(CAP_REVIEW) and case.model_conflicts is not None:
        # Same readers as /cases/{id}/model-runs, also when auth is off and a demo role is set.
        case = case.model_copy(update={"model_conflicts": None})
    if can_see_radiologist_fields(principal):
        return case
    update: dict[str, object] = {"internal_notes": [], "ai_chat": []}
    if principal is not None and principal.role not in PEER_REVIEW_VIEW_ROLES:
        update["peer_review"] = None
        update["activity"] = [e for e in case.activity if not e.kind.startswith("peer_review")]
    return case.model_copy(update=update)
