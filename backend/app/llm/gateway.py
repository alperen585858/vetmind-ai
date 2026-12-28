import logging
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from typing import Callable

from app.imaging.analysis_limitations import LIMITATION_PREFIX, MISSING_PREFIX, SAFETY_PREFIX
from app.imaging.systematic_checklist import STATUS_LABEL_TR as REVIEW_STATUS_LABEL_TR
from app.llm.anatomy_dictionary import AnatomyDictionary
from app.llm.clinical_notes import clinical_notes_text, history_with_notes, strip_note_stamps
from app.llm.interfaces import (
    LLMFindingRef,
    LLMGenerationInput,
    LLMProvider,
    LLMProviderError,
    LLMRequest,
    LLMResponse,
    ReadingConflictRef,
    RevisionContext,
)
from app.llm.lessons import LessonContext, LessonStore
from app.llm.neuro_exam import neuro_exam_text
from app.llm.opposing_readings import enforce_reading_conflicts
from app.llm.previous_citations import NO_LONGER_LISTED, renumber_citations
from app.llm.privacy import case_known_values, redact_personal_data
from app.llm.prompts import build_aliases
from app.llm.safety_lines import has_alert, radiologist_wants_alert, remove_invented_safety
from app.llm.self_check import draft_issues, drops_a_finding, issue_score, revision_note
from app.models.empty_answer_notes import in_report_language
from app.models.ontology import is_technique_code
from app.rag.ollama_embeddings import OllamaEmbeddingError
from app.rag.relevance import RagFilter, build_retrieval_query
from app.rag.retriever import RagRetriever
from app.schemas.case import CaseRecord
from app.schemas.enums import (
    AnatomicalRegion,
    FindingStatus,
    Modality,
    ModelExecutionStatus,
    SourceKind,
    Species,
)
from app.schemas.findings import StructuredFindings, SystematicReviewItem
from app.schemas.report import AutoRevision, DraftReport, ReportAnatomyTerminology


def build_rag_query(case: CaseRecord, findings: StructuredFindings) -> str:
    """Turkish content query (region/modality words, history, finding text; no enum codes)."""
    # Clean history + notes added after sending (#68); no legacy "[time · user]" stamps.
    history = history_with_notes(case)
    structured = case.clinical_history_structured
    if structured is not None and structured.complaint and structured.complaint.strip() not in history:
        history = f"{structured.complaint.strip()}. {history}".strip()
    if structured is not None:
        # Recorded neuro signs (e.g. "parezi", "torakolomber") sharpen retrieval (#72).
        neuro = neuro_exam_text(structured.neuro_exam)
        if neuro:
            history = f"{history} {neuro}".strip()
    document_text = None
    if case.document_context and case.document_context.combined_text_preview:
        document_text = case.document_context.combined_text_preview
    return build_retrieval_query(
        species=case.species.value,
        modality=case.modality.value,
        region=case.anatomical_region.value,
        history=history,
        findings=[(f.description, f.anatomical_location) for f in findings.findings],
        document_text=document_text,
    )


def build_lesson_context(case: CaseRecord, findings: StructuredFindings | None) -> LessonContext:
    return LessonContext(
        region=case.anatomical_region.value,
        species=case.species.value,
        modality=case.modality.value,
        finding_codes=[f.finding_code for f in (findings.findings if findings else [])],
    )


def build_rag_filter(case: CaseRecord) -> RagFilter:
    return RagFilter(
        region=case.anatomical_region.value,
        species=case.species.value,
        modality=case.modality.value,
    )


_STRUCTURED_HISTORY_LABELS = (
    ("complaint", "Şikâyet"),
    ("onset", "Başlangıç"),
    ("course", "Seyir"),
    ("medications", "İlaçlar"),
    ("relevant_history", "İlgili öykü"),
)


def compose_history(case: CaseRecord) -> str:
    """Free-text + structured history (handoff notes excluded), unredacted.

    Clinical notes added after the case was sent come last as their own section (#68).
    """
    history = strip_note_stamps(case.clinical_history)
    parts = [history] if history else []
    structured = case.clinical_history_structured
    if structured is not None:
        for attr, label in _STRUCTURED_HISTORY_LABELS:
            value = getattr(structured, attr)
            if value and value.strip():
                parts.append(f"{label}: {value.strip()}")
        # Only recorded exam items; unrecorded ones are omitted, never sent as normal (#72).
        neuro = neuro_exam_text(structured.neuro_exam)
        if neuro:
            parts.append(neuro)
    notes = clinical_notes_text(case)
    if notes:
        parts.append(notes)
    return "\n".join(parts)


def checklist_lines(review: list[SystematicReviewItem]) -> list[str]:
    """The reading's checklist as the writer model gets it."""
    return [
        f"{it.region}: {REVIEW_STATUS_LABEL_TR.get(it.status, it.status)}"
        + (f" — {it.note}" if it.note else "")
        + (f" ({it.evidence_locus})" if it.evidence_locus else "")
        for it in review
    ][:24]


def conflict_notes(findings: StructuredFindings, limit: int = 6) -> list[str]:
    """Conflict reasons for the draft; opposite readings (#183) also name the findings behind each
    reading with the draft's own [F#] aliases, so the draft can say which images say what."""
    alias = {f.finding_id: f"F{i}" for i, f in enumerate(findings.findings, 1)}
    notes: list[str] = []
    for c in findings.potential_conflicts or []:
        reason = (c.reason or "").strip()
        if not reason:
            continue
        if c.readings:
            sides = [
                f"{name} [{', '.join(alias[i] for i in ids if i in alias)}]"
                for name, ids in c.readings.items()
                if any(i in alias for i in ids)
            ]
            if sides:
                # "… — lateral ventrikül simetrisi: asimetrik (4 bulgu) / …" → aliases per reading
                reason = f"{reason.rsplit(': ', 1)[0]}: " + " / ".join(sides)
        notes.append(reason)
    return notes[:limit]


def reading_conflicts(findings: StructuredFindings, limit: int = 6) -> list[ReadingConflictRef]:
    """Opposite readings across slices with their names, for the code to word (#485)."""
    out: list[ReadingConflictRef] = []
    for c in findings.potential_conflicts or []:
        key = (c.group_key or "").removeprefix("reading:")
        if not c.readings or not (c.group_key or "").startswith("reading:"):
            continue
        # The aspect's name sits in the reason: "… zıt okuma — {label}: {counts}".
        label = c.reason.split(" — ", 1)[-1].rsplit(": ", 1)[0].strip() if " — " in c.reason else key
        out.append(ReadingConflictRef(key=key, label=label, readings=dict(c.readings)))
    return out[:limit]


def reading_marks(findings: StructuredFindings, limit: int = 6) -> dict[str, str]:
    """finding_id -> "C#" for findings in an opposite-reading conflict the draft is told about."""
    marks: dict[str, str] = {}
    numbered = [c for c in (findings.potential_conflicts or []) if (c.reason or "").strip()][:limit]
    for i, c in enumerate(numbered, 1):
        if c.readings:
            for fid in c.finding_ids:
                marks.setdefault(fid, f"C{i}")
    return marks


def build_generation_input(
    case: CaseRecord,
    findings: StructuredFindings,
    *,
    rag_passages: list | None = None,
    language: str = "tr",
    anatomy_dictionary: AnatomyDictionary | None = None,
) -> LLMGenerationInput:
    """Project case/findings into a minimal outbound DTO (no quarantine/credentials/PII names)."""
    doc_count = 0
    if case.document_context is not None:
        doc_count = len(case.document_context.documents)
    redacted = redact_personal_data(
        compose_history(case),
        known=case_known_values(case),
    )
    lang = (language or "tr").strip().lower() or "tr"
    if lang not in {"tr", "en"}:
        lang = "tr"
    if (
        lang != "tr"
        or case.modality != Modality.MR
        or case.anatomical_region not in {AnatomicalRegion.BRAIN, AnatomicalRegion.CERVICAL}
        or case.species not in {Species.CANINE, Species.FELINE}
        or findings.execution_status not in {ModelExecutionStatus.SUCCESS, ModelExecutionStatus.PARTIAL}
        or findings.no_findings_returned
        or not findings.findings
        or (
            anatomy_dictionary is not None
            and anatomy_dictionary.version.mode == "demo"
            and findings.source_kind != SourceKind.MOCK
        )
    ):
        anatomy_dictionary = None
    cov = findings.analysis_coverage
    marks = reading_marks(findings)
    return LLMGenerationInput(
        case_id=case.case_id,
        species=case.species,
        breed=case.breed,
        patient_age_years=case.patient_age_years,
        modality=case.modality,
        anatomical_region=case.anatomical_region,
        clinical_history=redacted.text or None,
        redaction_counts=redacted.counts,
        findings=[
            LLMFindingRef(
                finding_id=f.finding_id,
                finding_code=f.finding_code,
                description=in_report_language(f.description, lang),
                anatomical_location=f.anatomical_location,
                finding_status=f.finding_status,
                source_model=f.source_model,
                evidence_locus=(
                    (f.evidence_references[0].description if f.evidence_references else None)
                ),
                uncertainty_note=in_report_language(f.uncertainty_note, lang) if f.uncertainty_note else None,
                laterality=f.laterality if f.laterality != "UNKNOWN" else None,
                anatomy_term=(
                    anatomy_dictionary.resolve(f.anatomical_location, species=case.species)
                    if anatomy_dictionary is not None
                    and (anatomy_dictionary.version.mode == "reviewed" or f.synthetic)
                    and (
                        f.anatomical_location_reported
                        if f.anatomical_location_reported is not None
                        # Legacy adapters fill missing locations with the case's uppercase enum.
                        else f.anatomical_location != findings.anatomical_region.value
                    )
                    and f.finding_status != FindingStatus.NOT_ASSESSED
                    and not is_technique_code(f.finding_code)
                    else None
                ),
                opposite_reading=marks.get(f.finding_id),
            )
            for f in findings.findings
        ],
        findings_source_kind=findings.source_kind,
        findings_model_id=findings.source_model_id,
        findings_model_version=findings.source_model_version,
        execution_status=findings.execution_status,
        no_findings_returned=findings.no_findings_returned,
        document_context_file_count=doc_count,
        analysis_scope=(cov.analysis_scope if cov is not None else None),
        frames_detected=(cov.frames_detected if cov is not None else None),
        frames_decoded=(cov.frames_decoded if cov is not None else None),
        frames_visually_analyzed=(cov.frames_visually_analyzed if cov is not None else None),
        series_total=(cov.series_total if cov is not None else None),
        dicom_files_total=(cov.dicom_files_total if cov is not None else None),
        conflict_notes=conflict_notes(findings),
        opposing_readings=[
            list(c.readings.values()) for c in (findings.potential_conflicts or []) if c.readings
        ],
        reading_conflicts=reading_conflicts(findings),
        acquisition_notes=[
            ln.strip()
            for ln in (findings.processing_metadata or {}).get("mr_sequence_summary", "").splitlines()
            if ln.strip()
        ][:8],
        limitations=[
            w.strip()
            for w in findings.warnings
            if w.strip().startswith((MISSING_PREFIX, LIMITATION_PREFIX))
        ][:12],
        safety_notes=[
            w.strip()[len(SAFETY_PREFIX):].strip()
            for w in findings.warnings
            if w.strip().startswith(SAFETY_PREFIX)
        ][:6],
        systematic_review=checklist_lines(findings.systematic_review or []),
        limited_sampling=bool(cov.limited_sampling) if cov is not None else False,
        rag_passages=list(rag_passages or []),
        rag_is_clinical_validation=False,
        language=lang,
        anatomy_dictionary=anatomy_dictionary.version if anatomy_dictionary is not None else None,
    )


_log = logging.getLogger(__name__)


class LLMGateway:
    """Provider-independent gateway. Optional RAG retriever enriches the draft."""

    def __init__(
        self,
        provider: LLMProvider,
        rag: RagRetriever | None = None,
        *,
        rag_top_k: int = 4,
        lessons: LessonStore | None = None,
        anatomy_dictionary: AnatomyDictionary | None = None,
        style_examples: Callable[[CaseRecord], list[tuple[str, str]]] | None = None,
        auto_revise: bool = True,
        auto_revise_timeout_s: float | None = 45.0,
    ) -> None:
        self._provider = provider
        self._auto_revise = auto_revise
        # None: no limit beyond the provider's own HTTP timeout (evaluation scripts).
        self._auto_revise_timeout_s = auto_revise_timeout_s
        self._rag = rag
        self._rag_top_k = rag_top_k
        self._lessons = lessons
        self._anatomy_dictionary = anatomy_dictionary
        self._style_examples = style_examples

    @property
    def provider_id(self) -> str:
        return self._provider.provider_id

    def set_provider(self, provider: LLMProvider) -> None:
        self._provider = provider

    def _retrieve(self, case: CaseRecord, findings: StructuredFindings) -> tuple[list, bool | None]:
        """Passages and whether the search was limited (None: this retriever cannot tell).

        A search the embedding server failed gives no passages and counts as limited: sources
        support a draft, and losing them must not lose the finished image reading."""
        try:
            return self._search(build_rag_query(case, findings), build_rag_filter(case))
        except OllamaEmbeddingError as exc:
            _log.warning("knowledge-base search failed; the draft gets no sources: %s", exc)
            return [], True

    def _search(self, query: str, filters: RagFilter) -> tuple[list, bool | None]:
        assert self._rag is not None
        if hasattr(self._rag, "retrieve_with_mode"):
            passages, limited = self._rag.retrieve_with_mode(query, top_k=self._rag_top_k, filters=filters)
            return list(passages), bool(limited)
        return self._rag.retrieve(query, top_k=self._rag_top_k, filters=filters), None

    def _with_lessons(self, case: CaseRecord, findings: StructuredFindings, generation):  # noqa: ANN001
        """Attach matching expert lessons; returns (generation, lesson_ids)."""
        if self._lessons is None:
            return generation, []
        matched = self._lessons.match(build_lesson_context(case, findings), clinic_id=case.clinic_id)
        if not matched:
            return generation, []
        updated = generation.model_copy(update={"expert_lessons": [m.instruction for m in matched]})
        return updated, [m.lesson_id for m in matched]

    def _with_style(self, case: CaseRecord, generation):  # noqa: ANN001
        """Attach expert report examples of other patients (training-marked); never fails the draft."""
        if self._style_examples is None:
            return generation
        try:
            examples = self._style_examples(case)
        except Exception:  # noqa: BLE001 — examples are optional guidance
            _log.warning("style examples unavailable", exc_info=True)
            return generation
        if not examples:
            return generation
        return generation.model_copy(update={"style_examples": [text for _, text in examples]})

    def _record_generation_metadata(
        self, report: DraftReport, lesson_ids: list[str], generation: LLMGenerationInput,
        *, keep_alerts: bool = False,
    ) -> DraftReport:
        # Template providers (mock/stub) never read the prompt, so they did not "apply" anything.
        if report.generation.prompt_version is not None:
            report.generation.safety_alerts = list(generation.safety_notes)
            report.generation.opposing_readings = [list(sides) for sides in generation.opposing_readings]
            if keep_alerts:
                report.generation.radiologist_alert = has_alert(report)
            else:
                remove_invented_safety(report, generation)
            enforce_reading_conflicts(report, generation)
        if lesson_ids and report.generation.prompt_version is not None:
            report.generation.applied_lesson_ids = list(lesson_ids)
            if self._lessons is not None:
                self._lessons.mark_applied(lesson_ids)
        # The input carries a dictionary version only when this gateway has the dictionary.
        dictionary = self._anatomy_dictionary
        if generation.anatomy_dictionary is not None and dictionary is not None:
            report.generation.anatomy_terminology = ReportAnatomyTerminology(
                dictionary=generation.anatomy_dictionary,
                unresolved={
                    f.finding_id: (
                        dictionary.unresolved_reason(
                            f.anatomical_location, species=generation.species,
                        ) or "ineligible_finding"
                    )
                    for f in generation.findings
                    if f.anatomy_term is None
                },
                matches={
                    f.finding_id: f.anatomy_term
                    for f in generation.findings
                    if f.anatomy_term is not None
                },
            )
        return report

    def _draft_input(
        self, case: CaseRecord, findings: StructuredFindings, language: str,
    ) -> tuple[LLMGenerationInput, bool | None]:
        """The provider's input and whether the knowledge-base search was limited. The flag
        stays here: the input is sent to outside providers as it is."""
        passages, limited = self._retrieve(case, findings) if self._rag is not None else (None, None)
        generation = build_generation_input(
            case,
            findings,
            rag_passages=passages,
            language=language,
            anatomy_dictionary=self._anatomy_dictionary,
        )
        return generation, limited

    @staticmethod
    def _with_search_mode(report: DraftReport, limited: bool | None) -> DraftReport:
        report.generation.rag_search_limited = limited
        return report

    def generate_draft(
        self,
        case: CaseRecord,
        findings: StructuredFindings,
        *,
        language: str = "tr",
    ) -> DraftReport:
        generation, limited = self._draft_input(case, findings, language)
        generation, lesson_ids = self._with_lessons(case, findings, generation)
        generation = self._with_style(case, generation)
        try:
            response: LLMResponse = self._provider.generate(
                LLMRequest(generation=generation)
            )
        except LLMProviderError:
            # Do not fall back to a mock draft after a real provider failure.
            raise
        report = self._record_generation_metadata(response.report, lesson_ids, generation)
        return self._with_search_mode(self._self_revise(case, findings, report, generation), limited)

    @staticmethod
    def _previous_sections(case: CaseRecord, report: DraftReport) -> dict[str, str]:
        known = case_known_values(case)
        return {
            k: redact_personal_data(getattr(report, k).text, known=known).text
            for k in ("technique", "findings", "impression", "recommendations")
        }

    def _self_revise(
        self,
        case: CaseRecord,
        findings: StructuredFindings,
        report: DraftReport,
        generation: LLMGenerationInput,
        *,
        keep_alerts: bool = False,
    ) -> DraftReport:
        """One automatic revision round for fixable self-check issues (app/llm/self_check.py).

        The revised draft is kept only when it has fewer (weighted) issues and still mentions every
        finding the first one did; a failed call or a revision that is no better keeps the first draft. Either way the round is recorded in
        ``generation.auto_revision`` and the validator still warns about what remains."""
        if not self._auto_revise:
            return report
        # An alert the radiologist wants is not a problem to fix.
        ignored = {"invented_safety"} if keep_alerts else set()
        before = [i for i in draft_issues(report, findings, case) if i.kind not in ignored]
        if not before:
            return report
        kinds_before = [i.kind for i in before]
        revision = RevisionContext(
            previous_sections=self._previous_sections(case, report),
            expert_note=revision_note(before),
            source="automatic",
        )
        try:
            response = self._generate_within(LLMRequest(generation=generation, revision=revision))
        except Exception as exc:  # noqa: BLE001 — optional round: the first draft must survive anything
            _log.warning("automatic revision failed; keeping the first draft: %s", exc)
            report.generation.auto_revision = AutoRevision(issues_before=kinds_before, error=str(exc)[:300])
            return report
        # Lessons were already counted for the first draft; copy them instead of counting twice.
        revised = self._record_generation_metadata(response.report, [], generation, keep_alerts=keep_alerts)
        revised.generation.applied_lesson_ids = list(report.generation.applied_lesson_ids)
        # The writer saw the cleaned text, so what was taken out of the first draft is only known there.
        again = revised.generation.removed_safety_lines
        first = report.generation.removed_safety_lines
        revised.generation.removed_safety_lines = [*first, *(r for r in again if r not in first)]
        done = report.generation.fixed_reading_conflicts
        revised.generation.fixed_reading_conflicts = [
            *done, *(k for k in revised.generation.fixed_reading_conflicts if k not in done)
        ]
        after = [i for i in draft_issues(revised, findings, case) if i.kind not in ignored]
        kinds_after = [i.kind for i in after]
        if issue_score(after) < issue_score(before) and not drops_a_finding(report, revised):
            revised.generation.pipeline_steps = [*revised.generation.pipeline_steps, "auto_revision"]
            revised.generation.auto_revision = AutoRevision(
                issues_before=kinds_before, issues_after=kinds_after, kept="revised"
            )
            return revised
        report.generation.auto_revision = AutoRevision(
            issues_before=kinds_before, issues_after=kinds_after, kept="original"
        )
        return report

    def _generate_within(self, request: LLMRequest):  # noqa: ANN202 — provider response
        """``provider.generate`` with the auto-revision time limit. Past it the call is abandoned (its
        thread ends on the provider's own HTTP timeout) so the radiologist is not kept waiting."""
        limit = self._auto_revise_timeout_s
        if not limit:
            return self._provider.generate(request)
        pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="auto-revision")
        try:
            return pool.submit(self._provider.generate, request).result(timeout=limit)
        except FutureTimeout as exc:
            raise TimeoutError(f"automatic revision took longer than {limit:g}s") from exc
        finally:
            pool.shutdown(wait=False, cancel_futures=True)

    def revise_draft(
        self,
        case: CaseRecord,
        findings: StructuredFindings,
        previous: DraftReport,
        expert_note: str,
        *,
        language: str = "tr",
        conflict_decisions: str = "",
    ) -> DraftReport:
        """Regenerate the draft with the expert's revision request; same findings, fresh retrieval.

        ``conflict_decisions``: the radiologist's model-conflict decisions (readings ruled out);
        ``findings`` is then already the view without them.
        """
        generation, limited = self._draft_input(case, findings, language)
        generation, lesson_ids = self._with_lessons(case, findings, generation)
        generation = self._with_style(case, generation)
        known = case_known_values(case)
        # The previous draft and the expert's note use that draft's numbers; the prompt has its own.
        before, today = previous.citation_map, build_aliases(generation).as_map()
        gone = NO_LONGER_LISTED.get(language, NO_LONGER_LISTED["en"])
        note = redact_personal_data(expert_note, known=known).text
        revision = RevisionContext(
            previous_sections={
                k: renumber_citations(text, before, today)
                for k, text in self._previous_sections(case, previous).items()
            },
            expert_note=renumber_citations(note, before, today, gone=gone),
            conflict_decisions=redact_personal_data(conflict_decisions, known=known).text,
        )
        response = self._provider.generate(LLMRequest(generation=generation, revision=revision))
        keep = radiologist_wants_alert(previous, expert_note)
        report = self._record_generation_metadata(response.report, lesson_ids, generation, keep_alerts=keep)
        revised = self._self_revise(case, findings, report, generation, keep_alerts=keep)
        return self._with_search_mode(revised, limited)
