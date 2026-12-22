"""Response-side visibility of radiologist-only case fields.

Services always work on the full record; filtering happens only on what is returned
to the caller. (Filtering inside CaseService.get_case made services save the stripped
copy back, which deleted internal notes whenever a vet added a clinical note.)
"""

from __future__ import annotations

from fastapi import HTTPException, status

from app.auth.principal import AuthPrincipal
from app.auth.rbac import CAP_REVIEW
from app.http_errors import api_error
from app.schemas.case import CaseRecord
from app.schemas.report import DraftReport, ReportStatus, ReportVersionSnapshot

# Roles that may see radiologist working material (internal notes, AI chat).
RADIOLOGIST_VIEW_ROLES = frozenset({"expert", "admin", "demo", "service"})


def can_see_radiologist_fields(principal: AuthPrincipal | None) -> bool:
    if principal is None or principal.via != "jwt":
        return True  # auth disabled / API key: trusted demo or service caller
    return principal.role in RADIOLOGIST_VIEW_ROLES


# Peer review (radiologist QA) is also for the clinic manager, never for the referring vet.
PEER_REVIEW_VIEW_ROLES = RADIOLOGIST_VIEW_ROLES | {"clinic_owner"}


# ── AI working output (CLAUDE.md: AI output is never shown as a clinical conclusion) ──
# The referring vet and the clinic manager see what a specialist approved: the approved report
# and, once one exists, the findings behind it. The unreviewed AI draft, the AI findings and
# unapproved versions stay with the radiologist.


def _is_approved(snapshot: ReportVersionSnapshot) -> bool:
    return snapshot.status == ReportStatus.APPROVED


def approved_versions(case: CaseRecord) -> list[ReportVersionSnapshot]:
    return [s for s in case.report_versions if _is_approved(s)]


def latest_approved_report(case: CaseRecord) -> DraftReport | None:
    """The current draft when it is the approved one, else the newest approved snapshot."""
    if case.draft_report is not None and case.draft_report.status == ReportStatus.APPROVED:
        return case.draft_report
    approved = approved_versions(case)
    return max(approved, key=lambda s: s.version).content if approved else None


def report_not_approved() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail=api_error("report_not_approved", "No approved report for this case yet."),
    )


def without_lesion_masks(case: CaseRecord) -> CaseRecord:
    """Response copy without the painted lesions: large, and read through /cases/{id}/lesion-masks."""
    return case.model_copy(update={"lesion_masks": []}) if case.lesion_masks else case


def case_for_principal(case: CaseRecord, principal: AuthPrincipal | None) -> CaseRecord:
    """Copy of ``case`` with radiologist-only material removed for vets/owners."""
    case = without_lesion_masks(case)
    if principal is not None and not principal.can(CAP_REVIEW) and case.model_conflicts is not None:
        # Same readers as /cases/{id}/model-runs, also when auth is off and a demo role is set.
        case = case.model_copy(update={"model_conflicts": None})
    if principal is not None and not principal.can(CAP_REVIEW) and case.viewer_marks:
        # #347: the radiologists' working marks, like their draft.
        case = case.model_copy(update={"viewer_marks": []})
    if can_see_radiologist_fields(principal):
        return case
    approved = latest_approved_report(case)
    update: dict[str, object] = {
        "internal_notes": [],
        "ai_chat": [],
        "draft_report": approved,
        "report_versions": approved_versions(case),
        # Findings only once a specialist approved a report on them.
        "structured_findings": case.structured_findings if approved is not None else None,
    }
    if principal is not None and principal.role not in PEER_REVIEW_VIEW_ROLES:
        update["peer_review"] = None
        update["activity"] = [e for e in case.activity if not e.kind.startswith("peer_review")]
    return case.model_copy(update=update)


def pipeline_result_for_principal(result, principal: AuthPrincipal | None):  # noqa: ANN001 — PipelineResult
    """The analyze answer: the job state for everyone, the draft and findings for radiologists."""
    if can_see_radiologist_fields(principal):
        return result
    return result.model_copy(update={"report": None, "findings": None})
