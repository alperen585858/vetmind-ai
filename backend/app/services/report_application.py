from __future__ import annotations

import logging
from datetime import timedelta
from typing import TYPE_CHECKING, Literal
from uuid import uuid4

from fastapi import HTTPException, status

from app.auth.principal import AuthPrincipal
from app.auth.tenancy import bind_reviewer_id
from app.auth.visibility import case_for_principal
from app.clock import utcnow as _now
from app.http_errors import api_error
from app.llm.interfaces import LLMProviderError
from app.review_sla import (
    answer_review,
    apply_review_sla,
    clear_review_sla,
    resume_wait,
)
from app.schemas.case import (
    CaseActivityEvent,
    CaseRecord,
    ReportDraftUpdate,
    ReviewFeedback,
)
from app.schemas.enums import (
    CaseLifecycleStatus,
    ExpertReviewStatus,
    ReportStatus,
    ReviewAction,
    SourceKind,
)
from app.schemas.report import (
    DraftReport,
    GenerationMetadata,
    ReportFigureSpec,
    ReportSection,
    ReportVersionSnapshot,
    ReportVersionSummary,
    WarningVerdict,
)
from app.services.activity import append_activity
from app.services.ai_module_gate import refuse_outside_ai_module
from app.services.care_alerts import apply_approval_care, critical_recipients
from app.services.case_recipients import submitting_vet
from app.services.evidence_review import verify_radiologist_marks
from app.services.host_bound import HostBound
from app.services.model_decisions import (
    DecidedView,
    conflict_decision_note,
    decided_findings_view,
    open_conflicts_for_approval,
    report_source_job_id,
)
from app.services.report_email import deliver_critical_email, deliver_vet_report_email, wants_report_notice
from app.services.report_versioning import (
    apply_reject_or_revision,
    assert_mutable_for_edit,
    attach_pipeline_draft,
    freeze_approved,
    get_version,
    list_version_summaries,
    snapshot_from_draft,
    upsert_version_snapshot,
)
from app.services.review_start import refuse_cancelled, start_review
from app.validation.final_look import final_look, unacknowledged
from app.validation.report_validator import refresh_text_warnings

_log = logging.getLogger(__name__)


def _case_sops(case: CaseRecord) -> set[str]:
    mi = case.model_input
    if mi is None:
        return set()
    return {fr.sop_instance_uid for s in mi.series for fr in s.frames if fr.sop_instance_uid}


def _acknowledged_detail(feedback: ReviewFeedback) -> str | None:
    """What was approved knowingly, by kind only: an audit event carries no report text."""
    parts = []
    if feedback.acknowledged_notes:
        parts.append("notes=" + ",".join(sorted({n.kind for n in feedback.acknowledged_notes})))
    if feedback.acknowledged_warnings:
        parts.append(f"open_warnings={len(feedback.acknowledged_warnings)}")
    if feedback.acknowledged_model_conflicts:
        parts.append(f"model_conflicts={len(set(feedback.acknowledged_model_conflicts))}")
    return "; ".join(parts) or None



if TYPE_CHECKING:
    from app.services.case_host import CaseHostView as _HostBase
else:
    _HostBase = HostBound



class ReportApplication(_HostBase):
    """Draft, review, delivery, figures, activity, and report regeneration."""

    REGENERATABLE_STATUSES = {
        CaseLifecycleStatus.AWAITING_REVIEW,
        CaseLifecycleStatus.REVISION_REQUESTED,
    }

    def mark_report_delivered(
        self, case_id: str, *, principal: AuthPrincipal | None = None
    ) -> CaseRecord:
        case = self.get_case(case_id, principal=principal)
        if case.status != CaseLifecycleStatus.APPROVED:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Report can only be marked delivered after approval.",
            )
        if case.report_available_at is None:
            case.report_available_at = _now()
        if case.report_delivered_at is None:
            case.report_delivered_at = _now()
            actor = principal.subject if principal else "system"
            append_activity(case, kind="report_delivered", actor_subject=actor)
        case.updated_at = _now()
        saved = self._repo.save_case(case)
        self._emit_audit("report.delivered", principal=principal, resource=case_id)
        return saved

    #: A "shared with the owner" pressed by mistake can be taken back for this long.
    DELIVERY_UNDO_WINDOW = timedelta(hours=24)

    def undo_report_delivered(
        self, case_id: str, *, principal: AuthPrincipal | None = None
    ) -> CaseRecord:
        """Take back a "shared with the owner" mark made within the last day (report text untouched)."""
        case = self.get_case(case_id, principal=principal)
        if case.report_delivered_at is None:
            return case
        if _now() - case.report_delivered_at > self.DELIVERY_UNDO_WINDOW:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error("delivery_undo_expired", "The shared mark can only be taken back within a day."),
            )
        case.report_delivered_at = None
        actor = principal.subject if principal else "system"
        append_activity(case, kind="report_delivered_undone", actor_subject=actor)
        case.updated_at = _now()
        saved = self._repo.save_case(case)
        self._emit_audit("report.delivered_undo", principal=principal, resource=case_id)
        return saved

    def mark_report_viewed(
        self, case_id: str, *, principal: AuthPrincipal | None = None
    ) -> CaseRecord:
        case = self.get_case(case_id, principal=principal)
        if case.status != CaseLifecycleStatus.APPROVED:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Report can only be marked viewed after approval.",
            )
        # Never mutates approved report content — only delivery metadata on the case.
        if case.report_available_at is None:
            case.report_available_at = _now()
        # Opening a report is not sharing it: only mark_report_delivered says it was passed on.
        if case.report_viewed_at is None:
            case.report_viewed_at = _now()
        case.updated_at = _now()
        saved = self._repo.save_case(case)
        self._emit_audit("report.viewed", principal=principal, resource=case_id)
        return saved

    def init_manual_report(
        self,
        case_id: str,
        *,
        principal: AuthPrincipal | None = None,
        editor_id: str | None = None,
    ) -> DraftReport:
        """Bootstrap a blank radiologist draft for failed/unsupported cases (no AI draft).

        Moves the case to awaiting_review so normal save/approve apply. Provenance is
        ``source_kind=manual`` — never claim mock/real model output.
        """
        case = self.get_case(case_id, principal=principal)
        refuse_cancelled(case)
        if case.draft_report is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Case already has a draft report; edit it instead of re-initializing.",
            )
        if case.status not in {
            CaseLifecycleStatus.MANUAL_REVIEW,
            CaseLifecycleStatus.FAILED,
        }:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    "Manual report init is only for failed or unsupported (manual_review) cases "
                    f"(current status={case.status.value})."
                ),
            )
        author = editor_id or (principal.subject if principal else "manual-radiologist")
        if principal is not None:
            author = bind_reviewer_id(principal, author)
        now = _now()
        placeholder = (
            "[Manuel taslak — radyolog doldurur. AI çıktısı değildir; klinik sertifikasyon iddiası yoktur.]"
        )
        report = DraftReport(
            report_id=f"rpt-manual-{uuid4().hex[:12]}",
            case_id=case.case_id,
            status=ReportStatus.DRAFT,
            generation=GenerationMetadata(
                provider_id="manual-radiologist",
                model_id="manual",
                model_version="1.0.0",
                source_kind=SourceKind.MANUAL,
                generated_at=now,
                synthetic=True,
                clinically_validated=False,
            ),
            technique=ReportSection(text=placeholder),
            findings=ReportSection(text=placeholder),
            impression=ReportSection(text=placeholder),
            recommendations=ReportSection(text=placeholder),
            validation_warnings=[
                "Manuel radyolog taslağı — AI draft değildir.",
                "Yapısal doğrulama klinik doğruluğu kanıtlamaz.",
            ],
            expert_review_status=ExpertReviewStatus.PENDING,
            synthetic=True,
            clinically_validated=False,
            rag_note=(
                "Bu taslak manuel başlatıldı; RAG alıntısı yoktur. "
                "Onay, AI model doğrulaması anlamına gelmez."
            ),
            ai_sections={},
            version=1,
            created_at=now,
            updated_at=now,
            revision_notes="manual-init",
        )
        case.draft_report = report
        case.review_started_at = case.review_started_at or now  # a specialist started writing
        case.status = CaseLifecycleStatus.AWAITING_REVIEW
        apply_review_sla(case)
        upsert_version_snapshot(
            case,
            snapshot_from_draft(
                case,
                report,
                author_or_source=author,
                revision_notes="manual-init",
                immutable=False,
            ),
        )
        append_activity(
            case,
            kind="manual_report_init",
            actor_subject=author,
            detail="Manuel taslak başlatıldı (AI draft yok)",
        )
        case.updated_at = now
        with self._lock:
            # The clinic may have withdrawn the case meanwhile (CaseLifecycleMixin.cancel_case).
            refuse_cancelled(self._repo.get_case(case.case_id))
            self._repo.save_case(case)
        self._emit_audit("report.manual_init", principal=principal, resource=case_id)
        return report

    def save_draft_report(
        self,
        case_id: str,
        payload: ReportDraftUpdate,
        *,
        principal: AuthPrincipal | None = None,
    ) -> DraftReport:
        """Persist editable draft sections. Refuses immutable/approved reports."""
        case = self.get_case(case_id, principal=principal)
        refuse_cancelled(case)
        if case.draft_report is None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error("no_draft", "No draft report to save."),
            )
        before = case.draft_report
        report = case.draft_report.model_copy(deep=True)
        try:
            assert_mutable_for_edit(report)
        except (PermissionError, ValueError) as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error("report_immutable", str(exc)),
            ) from exc
        if report.status == ReportStatus.APPROVED or report.immutable:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error(
                    "report_immutable",
                    "Approved reports are immutable and cannot be edited in place.",
                ),
            )
        # From now on the case is in the specialist's hands: the clinic can no longer withdraw it.
        case.review_started_at = case.review_started_at or _now()
        if payload.technique is not None:
            report.technique.text = payload.technique
        if payload.findings is not None:
            report.findings.text = payload.findings
        if payload.impression is not None:
            report.impression.text = payload.impression
        if payload.recommendations is not None:
            report.recommendations.text = payload.recommendations
        if payload.comparison is not None and report.comparison is not None:
            report.comparison = report.comparison.model_copy(
                update={"text": payload.comparison.strip(), "source": "expert"}
            )
        if payload.note:
            report.revision_notes = payload.note
        try:
            # A fixed sentence loses its warning now, not only at approval.
            report.validation_warnings = refresh_text_warnings(
                report.validation_warnings, before, report, case.structured_findings, case
            )
        except Exception:  # noqa: BLE001 — a check bug must never block saving the radiologist's text
            _log.exception("warning refresh failed on draft save; keeping the previous warnings")
        report.updated_at = _now()
        case.draft_report = report
        try:
            upsert_version_snapshot(
                case,
                snapshot_from_draft(
                    case,
                    report,
                    author_or_source=payload.editor_id,
                    revision_notes=payload.note,
                    immutable=False,
                ),
            )
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
        case.updated_at = _now()
        with self._lock:
            # The clinic may have withdrawn the case meanwhile (CaseLifecycleMixin.cancel_case).
            refuse_cancelled(self._repo.get_case(case.case_id))
            self._repo.save_case(case)
        self._emit_audit("report.draft_save", principal=principal, resource=case_id)
        return report

    def set_training_opt_in(
        self,
        case_id: str,
        opt_in: bool,
        *,
        principal: AuthPrincipal | None = None,
    ) -> CaseRecord:
        """Mark an approved report as usable (or not) for training. Only approved reports qualify."""
        with self._lock:
            case = self.get_case(case_id, principal=principal)
            report = case.draft_report
            if report is None or report.status != ReportStatus.APPROVED:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=api_error("not_approved", "Only approved reports can be used for training."),
                )
            if case.training_opt_in == opt_in:
                return case
            actor = principal.subject if principal else "system"
            case.training_opt_in = opt_in
            case.training_marked_by = actor if opt_in else None
            case.training_marked_at = _now() if opt_in else None
            append_activity(case, kind="training_opt_in" if opt_in else "training_opt_out", actor_subject=actor)
            case.updated_at = _now()
            saved = self._repo.save_case(case)
        self._emit_audit("report.training_opt_in" if opt_in else "report.training_opt_out", principal=principal, resource=case_id)
        return saved

    def set_warning_verdict(
        self,
        case_id: str,
        warning: str,
        verdict: Literal["wrong", "useful"] | None,
        *,
        principal: AuthPrincipal | None = None,
    ) -> DraftReport:
        """Record (or clear, ``verdict=None``) a radiologist's verdict on one draft warning."""
        with self._lock:
            case = self.get_case(case_id, principal=principal)
            refuse_cancelled(case)
            report = case.draft_report
            if report is None:
                raise HTTPException(status_code=409, detail=api_error("no_draft", "No draft report."))
            if report.immutable or report.status == ReportStatus.APPROVED:
                raise HTTPException(
                    status_code=409,
                    detail=api_error("report_immutable", "Approved reports are immutable."),
                )
            if warning not in report.validation_warnings:
                raise HTTPException(status_code=422, detail="Unknown warning for this draft.")
            report = report.model_copy(deep=True)
            kept = [v for v in report.warning_verdicts if v.warning != warning]
            if verdict is not None:
                kept.append(WarningVerdict(warning=warning, verdict=verdict, by=principal.subject if principal else ""))
            report.warning_verdicts = kept[-100:]
            case.draft_report = report
            case.updated_at = _now()
            start_review(case)  # only once nothing refused the call
            self._repo.save_case(case)
        self._emit_audit("report.warning_verdict", principal=principal, resource=case_id)
        return report

    def save_figure_specs(
        self,
        case_id: str,
        specs: list[ReportFigureSpec],
        *,
        principal: AuthPrincipal | None = None,
    ) -> DraftReport:
        """Store the radiologist's level map / panel figures on the draft (rendered at approval)."""
        with self._lock:
            case = self.get_case(case_id, principal=principal)
            refuse_cancelled(case)
            report = case.draft_report
            if report is None:
                raise HTTPException(status_code=409, detail=api_error("no_draft", "No draft report to save."))
            if report.immutable or report.status == ReportStatus.APPROVED:
                raise HTTPException(
                    status_code=409,
                    detail=api_error("report_immutable", "Approved reports are immutable."),
                )
            known = _case_sops(case)
            unknown = [it.sop_instance_uid for sp in specs for it in sp.items if it.sop_instance_uid not in known]
            if unknown:
                raise HTTPException(status_code=422, detail=f"Unknown slice(s): {', '.join(unknown[:3])}")
            ids = [sp.figure_id for sp in specs]
            if len(set(ids)) != len(ids):
                raise HTTPException(status_code=422, detail="figure_id values must be unique.")
            report = report.model_copy(deep=True)
            report.figure_specs = list(specs)
            report.updated_at = _now()
            case.draft_report = report
            case.updated_at = _now()
            start_review(case)  # only once nothing refused the call
            self._repo.save_case(case)
        self._emit_audit("report.figures.save", principal=principal, resource=case_id)
        return report

    def preview_figure(
        self,
        case_id: str,
        spec: ReportFigureSpec,
        *,
        principal: AuthPrincipal | None = None,
    ) -> bytes:
        from app.services.report_figures import FigureRenderError, render_figure_spec

        case = self.get_case(case_id, principal=principal)
        known = _case_sops(case)
        if any(it.sop_instance_uid not in known for it in spec.items):
            raise HTTPException(status_code=422, detail="Unknown slice in figure.")
        try:
            return render_figure_spec(case, spec)
        except FigureRenderError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    def append_report_figures(
        self,
        case_id: str,
        evidence_ids: list[str],
        *,
        principal: AuthPrincipal,
    ) -> CaseRecord:
        """Add selected evidence overlays to an approved report package (figures only).

        Does not rewrite report text. Marks evidence accepted + include_in_report, renders
        overlays when missing, then copies into the immutable report package.
        """
        from app.models.evidence_store import EvidenceArtifactStore
        from app.services.report_evidence_snapshot import append_evidence_figures

        ids = [str(x).strip() for x in evidence_ids if str(x).strip()]
        if not ids:
            raise HTTPException(status_code=400, detail="evidence_ids required")
        if not isinstance(self._evidence_store, EvidenceArtifactStore):
            raise HTTPException(status_code=503, detail="Evidence store unavailable.")

        with self._lock:
            case = self.get_case(case_id, principal=principal)
            start_review(case)
            draft = case.draft_report
            if (
                case.status != CaseLifecycleStatus.APPROVED
                or draft is None
                or not draft.immutable
                or draft.status != ReportStatus.APPROVED
            ):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Figures can only be appended to an approved immutable report.",
                )
            sf = case.structured_findings
            if sf is None:
                raise HTTPException(status_code=404, detail="No findings on case.")

            by_id = {
                ev.evidence_id: ev
                for finding in sf.findings
                for ev in finding.evidence_references
            }
            missing = [eid for eid in ids if eid not in by_id]
            if missing:
                raise HTTPException(
                    status_code=404,
                    detail=f"Unknown evidence_id(s): {', '.join(missing[:5])}",
                )
            # Picking a pending mark accepts it; a mark the radiologist rejected stays rejected.
            if any(by_id[eid].review_status == "rejected" for eid in ids):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="A rejected mark cannot be added to the report.",
                )
            for eid in ids:
                ev = by_id[eid]
                if ev.review_status != "edited":
                    ev.review_status = "accepted"
                ev.include_in_report = True
                if ev.reviewed_by is None:
                    ev.reviewed_by = principal.subject

            sf = self._render_missing_overlays(case, sf)
            before = {f.evidence_id for f in (draft.evidence_figures or [])}
            draft = append_evidence_figures(
                case,
                draft.model_copy(deep=True),
                store=self._evidence_store,
                evidence_ids=ids,
                findings=sf,
            )
            case.draft_report = draft
            # Additive patch on immutable snapshot figures only (text stays frozen).
            now = _now()
            for idx, existing in enumerate(case.report_versions):
                if existing.version != int(draft.version):
                    continue
                content = existing.content.model_copy(deep=True)
                content.evidence_figures = list(draft.evidence_figures)
                case.report_versions[idx] = existing.model_copy(
                    update={"content": content, "updated_at": now}
                )
                break
            added = len({f.evidence_id for f in (draft.evidence_figures or [])} - before)
            append_activity(
                case,
                kind="report_figures_appended",
                actor_subject=principal.subject,
                detail=f"v{draft.version} +{added}",
            )
            case.updated_at = now
            saved = self._repo.save_case(case)
        self._emit_audit("report.figures.append", principal=principal, resource=case_id)
        return saved

    def get_report(
        self, case_id: str, *, version: int | None = None, principal: AuthPrincipal | None = None
    ) -> DraftReport:
        case = self.get_case(case_id, principal=principal)
        if version is not None:
            snap = get_version(case, version)
            if snap is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Report version {version} not found for this case.",
                )
            return snap.content
        if case.draft_report is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Draft report is not available (failed/unsupported cases do not produce an AI draft).",
            )
        return case.draft_report

    def list_report_versions(
        self, case_id: str, *, principal: AuthPrincipal | None = None
    ) -> list[ReportVersionSummary]:
        case = self.get_case(case_id, principal=principal)
        return list_version_summaries(case)

    def get_report_version(
        self, case_id: str, version: int, *, principal: AuthPrincipal | None = None
    ) -> ReportVersionSnapshot:
        case = self.get_case(case_id, principal=principal)
        snap = get_version(case, version)
        if snap is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Report version {version} not found for this case.",
            )
        return snap

    def submit_review(
        self,
        case_id: str,
        feedback: ReviewFeedback,
        *,
        principal: AuthPrincipal | None = None,
    ) -> CaseRecord:
        """Apply expert review under lock; an approval's emails go out after the lock is released."""
        result = self._submit_review_locked(case_id, feedback, principal=principal)
        if feedback.action == ReviewAction.APPROVE and result.status == CaseLifecycleStatus.APPROVED:
            approved = [v.version for v in result.report_versions if v.status == ReportStatus.APPROVED]
            if approved:
                result = self._deliver_approval_emails(
                    result, version=max(approved), critical=bool(feedback.critical_note)
                )
        return result

    def _submit_review_locked(
        self,
        case_id: str,
        feedback: ReviewFeedback,
        *,
        principal: AuthPrincipal | None = None,
    ) -> CaseRecord:
        """Apply expert review under lock (atomic version numbering vs concurrent analyzes)."""
        with self._lock:
            case = self.get_case(case_id, principal=principal)
            # Only refuse here: a refused approval must leave the case untouched. Approval closes
            # the case; a reject or revision leaves review_history, which counts as started.
            refuse_cancelled(case)
            if principal is not None:
                bound = bind_reviewer_id(principal, feedback.reviewer_id)
                feedback = feedback.model_copy(update={"reviewer_id": bound})

            if feedback.action == ReviewAction.APPROVE:
                result = self._approve_ai_draft(case, feedback)
                self._emit_feedback(result, feedback)
                self._emit_audit(
                    "review.approve", principal=principal, resource=case_id, detail=_acknowledged_detail(feedback)
                )
                return result

            if case.draft_report is None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        "Cannot reject/revise without an AI draft. "
                        "Failed and unsupported cases have no approvable AI draft; use manual workflow outside AI approval."
                    ),
                )
            if case.status == CaseLifecycleStatus.FAILED:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Cannot review a failed analysis as an AI draft.",
                )
            if case.status == CaseLifecycleStatus.MANUAL_REVIEW:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Unsupported case is for manual review only; AI draft reject/revision does not apply.",
                )

            report = case.draft_report.model_copy(deep=True)
            try:
                if report.immutable or report.status == ReportStatus.APPROVED:
                    # Fork handled inside apply_reject_or_revision after edits.
                    pass
                else:
                    assert_mutable_for_edit(report)
            except PermissionError as exc:
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc

            self._apply_edits(report, feedback)
            report.reviewer_comment = feedback.comment
            report = apply_reject_or_revision(
                case,
                report,
                reviewer_id=feedback.reviewer_id,
                notes=feedback.comment,
                reject=feedback.action == ReviewAction.REJECT,
            )
            if feedback.action == ReviewAction.REJECT:
                case.status = CaseLifecycleStatus.REJECTED
            else:
                case.status = CaseLifecycleStatus.REVISION_REQUESTED
                append_activity(
                    case,
                    kind="revision_requested",
                    actor_subject=feedback.reviewer_id,
                    detail=feedback.comment,
                )
            start_review(case)
            answer_review(case)

            case.review_history.append(feedback)
            case.updated_at = _now()
            saved = self._repo.save_case(case)
            self._emit_feedback(saved, feedback)
            event = "review.reject" if feedback.action == ReviewAction.REJECT else "review.revision"
            self._emit_audit(event, principal=principal, resource=case_id)
            if feedback.action == ReviewAction.REQUEST_REVISION:
                # Revision is radiologist <-> referring vet workflow; pet owners only see approved
                # reports (owner-submitted cases have owner_subject == pet_owner_subject).
                for recipient in submitting_vet(saved):
                    if not recipient or recipient == feedback.reviewer_id or recipient == saved.pet_owner_subject:
                        continue
                    self._notify(
                        recipient_subject=recipient,
                        kind="revision_requested",
                        title="Revizyon istendi",
                        body=feedback.comment or f"Vaka {saved.case_id}",
                        link_path=f"/vakalar/{saved.case_id}",
                        dedupe_key=f"revision_requested:{saved.case_id}:{saved.updated_at.isoformat()}:{recipient}",
                        case_id=saved.case_id,
                        clinic_id=saved.clinic_id,
                    )
            return saved

    def regenerate_report(
        self,
        case_id: str,
        expert_note: str,
        reviewer_id: str,
        *,
        principal: AuthPrincipal | None = None,
    ) -> CaseRecord:
        """Rewrite the AI draft with the expert's revision request (LLM only, imaging not re-run).

        The new draft becomes a new report version awaiting review; the reviewed version stays
        in history. On provider failure the current draft is left untouched.
        """
        with self._lock:
            case = self.get_case(case_id, principal=principal)
            refuse_cancelled(case)
            if principal is not None:
                reviewer_id = bind_reviewer_id(principal, reviewer_id)
            if case.status not in self.REGENERATABLE_STATUSES or case.draft_report is None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="AI rewrite needs a draft awaiting review or with a revision request.",
                )
            if case.structured_findings is None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT, detail="Case has no imaging findings to rewrite from."
                )
            refuse_outside_ai_module(self._orchestrator, case)
            base_version = case.draft_report.version
            working = case.model_copy(deep=True)
            # Model conflicts the radiologist decided: the writer's copy keeps only the readings
            # that held (the stored findings stay as they are).
            decided = self._decided_view(working)
            decisions_note = ""
            if decided.applied:
                working.structured_findings = decided.findings
                decisions_note = conflict_decision_note(decided)

        try:
            report_language = self._resolve_report_language(working, principal=principal)
            report = self._orchestrator.regenerate_report(
                working, expert_note, report_language=report_language, conflict_decisions=decisions_note
            )
        except LLMProviderError as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"LLM rewrite failed ({exc.kind.value}); the current draft is unchanged.",
            ) from exc

        with self._lock:
            latest = self.get_case(case_id, principal=principal)
            start_review(latest)
            if (
                latest.status not in self.REGENERATABLE_STATUSES
                or latest.draft_report is None
                or latest.draft_report.version != base_version
            ):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="The draft changed while the rewrite was running; reload and try again.",
                )
            # The rewrite only changes the prose; the prior-study comparison stays as it was.
            report.comparison = latest.draft_report.comparison
            notes = f"Uzman revizyon talebiyle yeniden üretildi: {expert_note}"
            if decided.applied:
                notes += f" · Radyoloğun {len(decided.applied)} model çelişkisi kararı uygulandı."
            attach_pipeline_draft(latest, report, notes=notes)
            latest.status = CaseLifecycleStatus.AWAITING_REVIEW
            resume_wait(latest)
            apply_review_sla(latest)
            append_activity(latest, kind="ai_regenerated", actor_subject=reviewer_id, detail=expert_note)
            latest.updated_at = _now()
            saved = self._repo.save_case(latest)
        self._emit_audit("report.regenerate", principal=principal, resource=case_id)
        return saved

    def _decided_view(self, case: CaseRecord) -> DecidedView:
        """The draft's analysis with the radiologist's conflict decisions applied (see decided_findings_view)."""
        findings = case.structured_findings
        if findings is None:  # the caller refuses a case without findings first
            raise ValueError("Case has no findings.")
        job_id = report_source_job_id(self._repo, case)
        runs = self._repo.list_model_runs(case.case_id).get(job_id, []) if job_id else []
        if not job_id or not runs:
            return DecidedView(findings)
        return decided_findings_view(findings, runs, self._repo.list_model_decisions(case.case_id), job_id)

    def _approve_ai_draft(self, case: CaseRecord, feedback: ReviewFeedback) -> CaseRecord:
        if case.status == CaseLifecycleStatus.FAILED:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    "Cannot approve: analysis failed and produced no AI draft. "
                    "Use POST .../report/manual-init then edit and approve the manual draft."
                ),
            )
        if case.status == CaseLifecycleStatus.MANUAL_REVIEW:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    "Cannot approve an AI draft for an unsupported case. "
                    "Use POST .../report/manual-init for a radiologist-authored draft, then approve."
                ),
            )
        if case.draft_report is None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    "Cannot approve: there is no draft report. "
                    "For failed/unsupported cases call POST .../report/manual-init first."
                ),
            )

        report = case.draft_report.model_copy(deep=True)
        if report.immutable or report.status == ReportStatus.APPROVED:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Cannot approve: this report version is already approved and immutable.",
            )
        if case.status == CaseLifecycleStatus.APPROVED:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Case already has an approved report. Request revision to open a new version.",
            )

        self._apply_edits(report, feedback)
        report.reviewer_comment = feedback.comment

        validation = self._validator.validate(report, case.structured_findings, case)
        if not validation.ok or report.status == ReportStatus.VALIDATION_FAILED:
            case.updated_at = _now()
            self._repo.save_case(case)
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "message": "Cannot approve: draft failed structural revalidation.",
                    "errors": validation.errors,
                    "warnings": validation.warnings,
                },
            )

        if report.status not in {
            ReportStatus.AWAITING_REVIEW,
            ReportStatus.DRAFT,
            ReportStatus.REVISION_REQUESTED,
        }:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Cannot approve draft in status '{report.status.value}'.",
            )

        # A slip between the report's parts or with the patient record (side, level, size, species,
        # sex) is approved only knowingly: each note on this exact text must be acknowledged.
        missing = unacknowledged(
            final_look(
                technique=report.technique.text,
                findings=report.findings.text,
                impression=report.impression.text,
                case=case,
            ),
            feedback.acknowledged_notes,
        )
        if missing:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error(
                    "final_look_unacknowledged",
                    "Cannot approve: the report has notes that were not acknowledged.",
                    notes=[n.model_dump() for n in missing],
                ),
            )

        # Models that disagree: each conflict row of the analysis behind the draft is decided in the Models
        # tab, or approved knowingly. The AI never picks a side.
        open_conflicts = [
            row
            for row in open_conflicts_for_approval(self._repo, case)
            if row.key not in set(feedback.acknowledged_model_conflicts)
        ]
        if open_conflicts:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=api_error(
                    "model_conflicts_unresolved",
                    "Cannot approve: models disagree on findings that were not decided or acknowledged.",
                    conflicts=[
                        {"key": r.key, "models": sorted({m.model_id for m in r.members})} for r in open_conflicts
                    ],
                ),
            )

        if self._evidence_store is not None:
            try:
                from app.models.evidence_store import EvidenceArtifactStore
                from app.services.report_evidence_snapshot import freeze_evidence_into_report

                if isinstance(self._evidence_store, EvidenceArtifactStore):
                    freeze_evidence_into_report(
                        case,
                        report,
                        store=self._evidence_store,
                        findings=case.structured_findings,
                    )
            except Exception:
                # Approval must not fail solely on evidence copy; PDF may omit figures.
                report.validation_warnings = list(report.validation_warnings) + [
                    "Evidence snapshot incomplete; PDF may omit AI evidence figures."
                ]
        if self._evidence_store is not None and report.figure_specs:
            from app.models.evidence_store import EvidenceArtifactStore
            from app.services.report_figures import freeze_figure_specs

            if isinstance(self._evidence_store, EvidenceArtifactStore):
                freeze_figure_specs(case, report, store=self._evidence_store)
        freeze_approved(
            case,
            report,
            reviewer_id=feedback.reviewer_id,
            notes=feedback.comment,
        )
        # The radiologist's own marks become verified training labels with the approval.
        verify_radiologist_marks(case, feedback.reviewer_id)
        case.status = CaseLifecycleStatus.APPROVED
        # Keep assignee in sync so post-approve vet→expert questions notify the reviewer.
        if not case.assigned_reviewer_id and feedback.reviewer_id:
            case.assigned_reviewer_id = feedback.reviewer_id
        clear_review_sla(case)
        if case.report_available_at is None:
            case.report_available_at = _now()
        append_activity(
            case,
            kind="report_approved",
            actor_subject=feedback.reviewer_id,
            detail=f"v{report.version}",
        )
        apply_approval_care(case, feedback, report_version=report.version, now=_now())
        case.review_history.append(feedback)
        case.updated_at = _now()
        # Emails go after the approval is saved and the lock is released (submit_review): a refused
        # save must not have told the vet "report ready", and a slow mail server must not stall writes.
        saved = self._repo.save_case(case)
        self._record_radiologist_payout(saved, feedback.reviewer_id)
        # In-app notice for the submitting vet (pet owners are not platform users).
        for recipient in submitting_vet(saved):
            if not recipient or recipient == feedback.reviewer_id:
                continue
            if not wants_report_notice(self._user_settings, recipient, email=False):
                continue  # the report is in the case; only the notice is skipped
            self._notify(
                recipient_subject=recipient,
                kind="report_approved",
                title="Rapor onaylandı",
                body=f"{saved.patient_name} · {saved.case_id}",
                link_path=f"/raporlar/{saved.case_id}",
                dedupe_key=f"report_approved:{saved.case_id}:v{report.version}:{recipient}",
                case_id=saved.case_id,
                clinic_id=saved.clinic_id,
            )
        if feedback.critical_note and saved.critical_finding is not None:
            # Urgent result: the referring vet hears at once and must confirm they read it.
            for recipient in critical_recipients(saved):
                if recipient == feedback.reviewer_id:
                    continue
                self._notify(
                    recipient_subject=recipient,
                    kind="critical_finding",
                    title=f"Kritik bulgu: {saved.patient_name}",
                    body=saved.critical_finding.note,
                    link_path=f"/vakalar/{saved.case_id}",
                    dedupe_key=f"critical_finding:{saved.case_id}:v{report.version}:{recipient}",
                    case_id=saved.case_id,
                    clinic_id=saved.clinic_id,
                )
        return saved

    def _deliver_approval_emails(self, saved: CaseRecord, *, version: int, critical: bool) -> CaseRecord:
        """Send the report-ready (and urgent) email for an approval already saved, then record how it
        went. Runs outside the case lock; the record is merged into the latest case."""
        probe = saved.model_copy(deep=True)
        deliver_vet_report_email(
            probe,
            report_version=version,
            mailer=self._mailer,
            smtp_configured=self._smtp_configured,
            public_base_url=self._public_base_url,
            user_settings=self._user_settings,
        )
        if critical and probe.critical_finding is not None:
            # An urgent result also goes by email (link only), in case the vet is not in the app.
            deliver_critical_email(
                probe,
                mailer=self._mailer,
                smtp_configured=bool(self._smtp_configured),
                public_base_url=str(self._public_base_url),
            )
        new_events = probe.activity[len(saved.activity):]

        def record(case: CaseRecord) -> None:
            case.vet_email_delivery_status = probe.vet_email_delivery_status
            case.vet_email_delivery_detail = probe.vet_email_delivery_detail
            case.vet_email_delivery_attempts = probe.vet_email_delivery_attempts
            case.vet_email_sent_versions = sorted({*case.vet_email_sent_versions, *probe.vet_email_sent_versions})
            case.activity.extend(e.model_copy() for e in new_events)

        try:
            saved, _ = self.mutate_case(saved.case_id, record)
        except Exception:  # noqa: BLE001 — the approval stands; only the delivery record is lost
            _log.exception("could not record report email delivery case=%s v%s", saved.case_id, version)
            saved = probe
        # Surface email failure to the submitting vet in-app (never silent).
        if saved.vet_email_delivery_status == "failed" and saved.owner_subject:
            self._notify(
                recipient_subject=saved.owner_subject,
                kind="report_email_failed",
                title="Rapor e-postası gönderilemedi",
                body="Rapor onaylandı ancak bilgilendirme e-postası gönderilemedi. Raporu uygulamadan açabilirsiniz.",
                link_path=f"/raporlar/{saved.case_id}",
                dedupe_key=f"report_email_failed:{saved.case_id}:v{version}",
                case_id=saved.case_id,
                clinic_id=saved.clinic_id,
            )
        return saved

    def issue_report_view_link(
        self, case_id: str, *, principal: AuthPrincipal | None = None
    ) -> tuple[str, float, int]:
        """Create a public link for the CURRENT approved report version (vet-triggered, nothing is sent).

        Issuing replaces earlier links of the case. Returns (raw token, expires_at, version).
        """
        # Sharing with the pet owner is the clinic's step; the specialist does not hand out links.
        if principal is not None and principal.role not in {
            "vet",
            "clinic_owner",
            "admin",
            "demo",
            "service",
        } and principal.via != "disabled":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=api_error("forbidden", "Only the clinic can share a report with the pet owner."),
            )
        tokens = self._report_view_tokens
        if tokens is None:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=api_error("report_link_unavailable", "Report links are not available."),
            )

        def _record(case: CaseRecord) -> int:
            draft = case.draft_report
            if (
                case.status != CaseLifecycleStatus.APPROVED
                or draft is None
                or draft.status != ReportStatus.APPROVED
                or not draft.immutable
            ):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=api_error("report_not_approved", "A link can only be made for an approved report."),
                )
            append_activity(
                case,
                kind="report_view_link_issued",
                actor_subject=principal.subject if principal else "system",
                detail=f"v{draft.version}",
            )
            case.updated_at = _now()
            return int(draft.version)

        # Clinic scope is checked on every read inside mutate_case. The token is issued only after
        # the case is saved, so a failed save never leaves the older link revoked without a new one.
        _, version = self.mutate_case(case_id, _record, principal=principal)
        raw = tokens.issue(case_id=case_id, report_version=version)  # type: ignore[attr-defined]
        expires_at = float(tokens.peek(raw).expires_at)  # type: ignore[attr-defined]
        self._emit_audit("report_link.issue", principal=principal, resource=case_id, detail=f"v{version}")
        return raw, expires_at, version

    def revoke_report_view_links(
        self, case_id: str, *, principal: AuthPrincipal | None = None
    ) -> CaseRecord:
        case = self.get_case(case_id, principal=principal)
        if principal is not None and principal.role not in {
            "vet",
            "clinic_owner",
            "admin",
            "demo",
            "service",
        } and principal.via != "disabled":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=api_error("forbidden", "Not allowed to revoke report links."),
            )
        n = 0
        if self._report_view_tokens is not None:
            n = int(self._report_view_tokens.revoke_case(case_id))  # type: ignore[attr-defined]
        append_activity(
            case,
            kind="report_view_links_revoked",
            actor_subject=principal.subject if principal else "system",
            detail=str(n),
        )
        case.updated_at = _now()
        saved = self._repo.save_case(case)
        # Issuing is audited; taking links back is too.
        self._emit_audit("report_link.revoke", principal=principal, resource=case_id, detail=str(n))
        return saved

    def list_activity(
        self, case_id: str, *, principal: AuthPrincipal | None = None
    ) -> list[CaseActivityEvent]:
        case = self.get_case(case_id, principal=principal)
        # Same role filter as the case itself (peer-review steps are not for the vet).
        return list(case_for_principal(case, principal).activity)

    @staticmethod
    def _apply_edits(report: DraftReport, feedback: ReviewFeedback) -> None:
        if feedback.edited_technique is not None:
            report.technique.text = feedback.edited_technique
        if feedback.edited_findings is not None:
            report.findings.text = feedback.edited_findings
        if feedback.edited_impression is not None:
            report.impression.text = feedback.edited_impression
        if feedback.edited_recommendations is not None:
            report.recommendations.text = feedback.edited_recommendations

