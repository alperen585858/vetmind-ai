from datetime import datetime, timezone
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.clock import utcnow
from app.schemas.enums import ExpertReviewStatus, ReportStatus, SourceKind
from app.schemas.rag import RagPassage

REPORT_SCHEMA_VERSION = "1.0.0"



class AnatomyTermMatch(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    term_id: str
    original_location: str
    turkish_label: str
    turkish_locative: str | None = None
    definition_tr: str | None = None


class AnatomyDictionaryVersion(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    version: str
    sha256: str
    mode: Literal["demo", "reviewed"]
    approvals_sha256: str | None = None


class ReportAnatomyTerminology(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dictionary: AnatomyDictionaryVersion
    # Keys are finding IDs, which also link the draft to its source images.
    matches: dict[str, AnatomyTermMatch]
    # Finding IDs retain the link to original location and source images.
    unresolved: dict[str, str] = Field(default_factory=dict)


class RemovedSafetyLine(BaseModel):
    """A safety alert the model made up, taken out of the draft (app/llm/safety_lines.py)."""

    model_config = ConfigDict(extra="forbid")

    section: str
    text: str


class ReplacedReading(BaseModel):
    """A sentence giving one of two opposite readings, replaced by both (app/llm/conflict_lines.py)."""

    model_config = ConfigDict(extra="forbid")

    section: str
    text: str


class GenerationMetadata(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider_id: str
    model_id: str
    model_version: str
    source_kind: SourceKind = SourceKind.MOCK
    generated_at: datetime = Field(default_factory=utcnow)
    synthetic: bool = True
    clinically_validated: bool = False
    # Set by prompt-based providers; enables grounding checks in ReportValidator.
    prompt_version: Optional[str] = None
    # Hash of the prompt module's text (app/llm/prompt_fingerprint.py): the name above was kept
    # while the text changed; this tells drafts of different prompt texts apart.
    prompt_fingerprint: Optional[str] = None
    # Calls made for this draft, e.g. ["draft", "repair", "differentials"] (two-step prompt v4).
    pipeline_steps: list[str] = Field(default_factory=list)
    # True: the knowledge base holds the reference book, but the search that answered could not
    # read it (bge-m3 server down, hash fallback); the screen says the search was limited.
    # None: not recorded (older drafts, lexical search, no retrieval).
    rag_search_limited: Optional[bool] = None
    # Expert revision lessons that were put in this draft's prompt (app/llm/lessons.py).
    applied_lesson_ids: list[str] = Field(default_factory=list)
    anatomy_terminology: Optional[ReportAnatomyTerminology] = None
    # Safety alerts (DICOM header checks) the writer was given. None = not recorded (older drafts);
    # an empty list lets grounding flag a "Güvenlik uyarısı" line the model wrote on its own.
    safety_alerts: Optional[list[str]] = None
    removed_safety_lines: list[RemovedSafetyLine] = Field(default_factory=list)
    # The radiologist wrote or asked for the safety alert in this draft; later revisions keep it.
    radiologist_alert: bool = False
    # #183: finding ids behind each of two opposite readings, per conflict, so grounding can flag
    # a sentence that states one reading alone.
    opposing_readings: Optional[list[list[list[str]]]] = None
    replaced_readings: list[ReplacedReading] = Field(default_factory=list)
    # Automatic self-check revision round (app/llm/self_check.py); None = not run.
    auto_revision: Optional["AutoRevision"] = None


class WarningVerdict(BaseModel):
    """A radiologist's verdict on one validation warning of a draft."""

    model_config = ConfigDict(extra="forbid")

    warning: str = Field(max_length=2000)  # the warning exactly as in validation_warnings
    verdict: Literal["wrong", "useful"]
    by: str = ""
    at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class AutoRevision(BaseModel):
    """What the gateway's self-check found, and whether the revised draft was kept."""

    model_config = ConfigDict(extra="forbid")

    issues_before: list[str] = Field(default_factory=list)  # issue kinds of the first draft
    issues_after: list[str] = Field(default_factory=list)  # of the revised draft ([] if not kept/failed)
    kept: Literal["revised", "original"] = "original"
    error: str = ""  # the revision call failed; the first draft was kept


GenerationMetadata.model_rebuild()


class DifferentialDiagnosis(BaseModel):
    """One ranked differential from a prompt-based LLM draft.

    ``likelihood`` is the model's relative ranking label, never a clinical probability.
    """

    model_config = ConfigDict(extra="forbid")

    name: str
    likelihood: Literal["high", "moderate", "low"]
    supporting: list[str] = Field(default_factory=list)
    against: list[str] = Field(default_factory=list)
    # Citation aliases as written by the model, e.g. ["F1", "S2"] (see DraftReport.citation_map).
    citations: list[str] = Field(default_factory=list)
    finding_ids: list[str] = Field(default_factory=list)


VerdictLabel = Literal["supported", "partially_supported", "unsupported", "contradicted"]
VerdictError = Literal[
    "none", "invented_finding", "overstated_certainty", "wrong_location", "irrelevant_source", "unsupported_claim"
]


class SentenceVerdict(BaseModel):
    """Verifier judgement of one cited claim sentence against the evidence it cites.

    Error types adapt the GREEN error taxonomy (Ostmeier et al., 2024) to cited drafts.
    """

    model_config = ConfigDict(extra="forbid")

    section: str
    sentence: str
    citations: list[str] = Field(default_factory=list)
    label: VerdictLabel
    error_type: VerdictError = "none"
    note: str = ""


class ReportVerification(BaseModel):
    model_config = ConfigDict(extra="forbid")

    verifier_model: str
    verdicts: list[SentenceVerdict] = Field(default_factory=list)

    @property
    def supported_rate(self) -> float | None:
        if not self.verdicts:
            return None
        return sum(v.label == "supported" for v in self.verdicts) / len(self.verdicts)


class ReportSection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str
    cited_finding_ids: list[str] = Field(default_factory=list)


class ReportEvidenceFigure(BaseModel):
    """Immutable snapshot pointer for an evidence overlay embedded in an approved report."""

    model_config = ConfigDict(extra="forbid")

    finding_id: str
    evidence_id: str
    origin: Literal["ai_proposed", "vet_manual"] = "ai_proposed"
    overlay_ref: str  # path under immutable report package
    overlay_content_sha256: str = ""
    caption: str = ""
    disclaimer: str = (
        "AI-suspected highlight (pending radiologist review). Supportive evidence only — "
        "not radiologist-confirmed and not a final diagnosis."
    )
    sop_instance_uid: Optional[str] = None
    frame_index: Optional[int] = None


class FigureMark(BaseModel):
    """One labelled point on a level map (native pixels), e.g. the L1–L2 disc."""

    model_config = ConfigDict(extra="forbid")

    x: float = Field(ge=0)
    y: float = Field(ge=0)
    label: str = Field(min_length=1, max_length=24)
    lesion: bool = False


class FigureArrow(BaseModel):
    """An arrow the radiologist placed on a slice; (x, y) is the tip in native pixels."""

    model_config = ConfigDict(extra="forbid")

    x: float = Field(ge=0)
    y: float = Field(ge=0)
    color: Literal["yellow", "cyan", "red"] = "yellow"


class FigureCrop(BaseModel):
    """Visible part of the slice (native pixels) when the radiologist added it."""

    model_config = ConfigDict(extra="forbid")

    x_min: float = Field(ge=0)
    y_min: float = Field(ge=0)
    x_max: float = Field(gt=0)
    y_max: float = Field(gt=0)


class FigureItem(BaseModel):
    """One slice of a report figure."""

    model_config = ConfigDict(extra="forbid")

    sop_instance_uid: str = Field(min_length=1, max_length=128)
    frame_index: Optional[int] = Field(default=None, ge=0)
    label: str = Field(default="", max_length=40)  # e.g. "L2" (panel caption)
    # What this image shows, for the figure legend ("olağan omurilik ve BOS halkası").
    note: str = Field(default="", max_length=200)
    crop: Optional[FigureCrop] = None
    marks: list[FigureMark] = Field(default_factory=list, max_length=40)
    arrows: list[FigureArrow] = Field(default_factory=list, max_length=8)


class ReportFigureSpec(BaseModel):
    """A radiologist-composed report figure, rendered from DICOM at approval (and on preview).

    ``level_map``: up to two sagittal slices side by side with disc / body labels (lesion levels red).
    ``panel``: up to four slices (usually transverse) lettered A–D with a level caption each.
    """

    model_config = ConfigDict(extra="forbid")

    figure_id: str = Field(min_length=1, max_length=40, pattern=r"^[A-Za-z0-9_-]+$")
    kind: Literal["level_map", "panel"]
    # Panel heading in the legend, e.g. "Kontrast sonrası yağ baskılı T1A transvers görüntüler".
    title: str = Field(default="", max_length=160)
    caption: str = Field(default="", max_length=300)
    items: list[FigureItem] = Field(min_length=1, max_length=4)
    # Level map only: cranial / caudal limit of the imaged field ("T2", "Cd3"), set by the radiologist;
    # printed as "Görüntü alanının sınırları kranialde …, kaudalde … düzeyidir."
    field_cranial: str = Field(default="", max_length=20)
    field_caudal: str = Field(default="", max_length=20)

    @model_validator(mode="after")
    def _limits(self) -> "ReportFigureSpec":
        if self.kind == "level_map" and len(self.items) > 2:
            raise ValueError("a level map holds at most two slices")
        return self


class ReportComparison(BaseModel):
    """"Change since the prior study" section (issue #108).

    Built from the structured findings of this case and of the patient's most recent
    approved earlier study with the same modality and region. ``P1`` cites that prior
    report; ``F…`` aliases are the draft's own finding citations.
    """

    model_config = ConfigDict(extra="forbid")

    # None when the patient has no comparable approved prior study.
    prior_case_id: Optional[str] = None
    prior_study_date: Optional[str] = None
    prior_report_version: Optional[int] = None
    text: str
    new_finding_codes: list[str] = Field(default_factory=list)
    persisting_finding_codes: list[str] = Field(default_factory=list)
    resolved_finding_codes: list[str] = Field(default_factory=list)
    # {"P1": prior case id}
    citation_map: dict[str, str] = Field(default_factory=dict)
    source: Literal["template", "expert"] = "template"


class DraftReport(BaseModel):
    """LLM (or mock LLM) radiology report draft. Always requires expert review.

    ``version`` / ``immutable`` support Phase 4 lifecycle. Approved reports set
    ``immutable=True`` and must not be silently overwritten.
    """

    model_config = ConfigDict(extra="forbid")

    schema_version: str = REPORT_SCHEMA_VERSION
    report_id: str
    case_id: str
    status: ReportStatus = ReportStatus.DRAFT
    generation: GenerationMetadata
    technique: ReportSection
    findings: ReportSection
    impression: ReportSection
    recommendations: ReportSection
    validation_warnings: list[str] = Field(default_factory=list)
    # Radiologist verdicts on single warnings ("this warning is wrong"): how often each check
    # misfires (GET /api/v1/llm/warning-feedback). Never changes the report text.
    warning_verdicts: list["WarningVerdict"] = Field(default_factory=list, max_length=100)
    expert_review_status: ExpertReviewStatus = ExpertReviewStatus.PENDING
    synthetic: bool = True
    clinically_validated: bool = False
    reviewer_comment: Optional[str] = None
    rag_citations: list[RagPassage] = Field(default_factory=list)
    # Passages the draft actually referenced. Empty = legacy (treat all rag_citations as cited).
    used_passage_ids: list[str] = Field(default_factory=list)
    # Inline citation alias → id, e.g. {"F1": finding_id, "S1": rag source_id}.
    citation_map: dict[str, str] = Field(default_factory=dict)
    # Sentence-level evidence check (optional verifier pass; None when not run).
    verification: Optional[ReportVerification] = None
    # Ranked differentials (prompt-based providers only; empty for template drafts).
    differentials: list[DifferentialDiagnosis] = Field(default_factory=list)
    # Model text per section, captured when the pipeline draft is created. Expert edits
    # never change it, so AI-vs-expert differences survive approval (feedback dataset).
    ai_sections: dict[str, str] = Field(default_factory=dict)
    # Frozen at approve: selected vet-approved evidence overlays (durable paths).
    evidence_figures: list[ReportEvidenceFigure] = Field(default_factory=list)
    # Radiologist-composed figures (level map, transverse panel); rendered into evidence_figures at approve.
    figure_specs: list[ReportFigureSpec] = Field(default_factory=list, max_length=6)
    # Issue #108: change since the prior study (None = case has no patient record).
    comparison: Optional[ReportComparison] = None
    rag_note: str = (
        "Optional RAG citations list retrieved demo passages (retrieval similarity score only). "
        "Score is not clinical confidence. Citations are not clinical evidence and do not validate findings."
    )
    # Phase 4 versioning (defaults keep older persisted payloads valid).
    version: int = 1
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)
    immutable: bool = False
    revision_notes: Optional[str] = None
    reviewed_by: Optional[str] = None


class ReportVersionSnapshot(BaseModel):
    """Immutable-capable snapshot stored on the case for history / print-by-version."""

    model_config = ConfigDict(extra="forbid")

    version: int
    report_id: str
    case_id: str
    created_at: datetime
    updated_at: datetime
    author_or_source: str
    status: ReportStatus
    expert_review_status: ExpertReviewStatus = ExpertReviewStatus.PENDING
    immutable: bool = False
    revision_notes: Optional[str] = None
    reviewed_by: Optional[str] = None
    source_kind: SourceKind = SourceKind.MOCK
    model_id: str = ""
    model_version: str = ""
    synthetic: bool = True
    content: DraftReport


class ReportVersionSummary(BaseModel):
    """List row for report history UI (no full section bodies)."""

    model_config = ConfigDict(extra="forbid")

    version: int
    report_id: str
    case_id: str
    created_at: datetime
    updated_at: datetime
    author_or_source: str
    status: ReportStatus
    expert_review_status: ExpertReviewStatus
    immutable: bool
    revision_notes: Optional[str] = None
    reviewed_by: Optional[str] = None
    source_kind: SourceKind
    model_id: str
    model_version: str
    synthetic: bool
    is_current: bool = False
