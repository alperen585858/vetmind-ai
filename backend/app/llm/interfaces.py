from enum import Enum
from typing import ClassVar, Literal, Optional, Protocol, runtime_checkable

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.enums import (
    AnatomicalRegion,
    FindingStatus,
    Modality,
    ModelExecutionStatus,
    SourceKind,
    Species,
)
from app.schemas.findings import Laterality
from app.schemas.rag import RagPassage
from app.schemas.report import AnatomyDictionaryVersion, AnatomyTermMatch, DraftReport


class LLMErrorKind(str, Enum):
    TIMEOUT = "timeout"
    MALFORMED_RESPONSE = "malformed_response"
    UNAVAILABLE = "unavailable"
    CONFIG = "config"
    UNKNOWN = "unknown"


class LLMProviderError(RuntimeError):
    """Typed provider failure. Callers must not fall back to a mock draft silently."""

    def __init__(self, message: str, *, kind: LLMErrorKind = LLMErrorKind.UNKNOWN) -> None:
        super().__init__(message)
        self.kind = kind


class LLMTimeoutError(LLMProviderError):
    def __init__(self, message: str = "LLM provider timed out.") -> None:
        super().__init__(message, kind=LLMErrorKind.TIMEOUT)


class LLMMalformedResponseError(LLMProviderError):
    def __init__(self, message: str = "LLM provider returned a malformed response.") -> None:
        super().__init__(message, kind=LLMErrorKind.MALFORMED_RESPONSE)


class LLMUnavailableError(LLMProviderError):
    def __init__(self, message: str = "LLM provider unavailable.") -> None:
        super().__init__(message, kind=LLMErrorKind.UNAVAILABLE)


class LLMConfigError(LLMProviderError):
    def __init__(self, message: str) -> None:
        super().__init__(message, kind=LLMErrorKind.CONFIG)


_REGION_LABELS: dict[str, dict[str, str]] = {
    AnatomicalRegion.BRAIN.value: {"tr": "Beyin", "en": "Brain"},
    AnatomicalRegion.CERVICAL.value: {"tr": "Servikal", "en": "Cervical"},
    AnatomicalRegion.THORAX.value: {"tr": "Toraks", "en": "Thorax"},
    AnatomicalRegion.THORACOLUMBAR.value: {"tr": "Torakolomber", "en": "Thoracolumbar"},
    AnatomicalRegion.OTHER.value: {"tr": "Diğer bölge", "en": "Other region"},
    AnatomicalRegion.UNKNOWN.value: {"tr": "Bölge belirtilmedi", "en": "Region not given"},
}


class LLMFindingRef(BaseModel):
    """Minimal finding projection for outbound LLM generation."""

    model_config = ConfigDict(extra="forbid")

    finding_id: str
    finding_code: str
    description: str
    anatomical_location: str
    finding_status: FindingStatus
    source_model: str
    # Radiologist-verifiable locus from EvidenceReference (series/SOP/instance/frame/bbox).
    evidence_locus: Optional[str] = None
    uncertainty_note: Optional[str] = None
    laterality: Optional[Laterality] = None
    anatomy_term: Optional[AnatomyTermMatch] = None
    # #183: "C1" when other slices read this finding's structure the opposite way.
    opposite_reading: Optional[str] = None

    _sides_tr: ClassVar[dict[str, str]] = {"LEFT": "sol", "RIGHT": "sağ", "MIDLINE": "orta hat"}

    def location_label(self, language: str) -> str:
        """The place in words. A finding without a place of its own carries the study's region code."""
        labels = _REGION_LABELS.get(self.anatomical_location)
        return labels.get(language, labels["en"]) if labels else self.anatomical_location

    def side_label(self, language: str) -> str | None:
        if self.laterality in (None, "UNKNOWN"):
            return None
        if language == "tr":
            return self._sides_tr[self.laterality]
        return self.laterality.lower()

    def findings_phrase(self, language: str) -> str:
        term = self.anatomy_term if language == "tr" else None
        if term is None:
            return f"{self.location_label(language)}: {self.description}"
        if term.turkish_locative:
            return f"{term.turkish_locative} {self.description}"
        return f"{term.turkish_label}: {self.description}"


class ReadingConflictRef(BaseModel):
    """An aspect read two opposite ways across slices (#485, app/models/reading_consistency.py)."""

    model_config = ConfigDict(extra="forbid")

    key: str  # e.g. lateral_ventricle_symmetry
    label: str  # Turkish name of the aspect
    readings: dict[str, list[str]]  # reading name -> finding ids


class LLMGenerationInput(BaseModel):
    """Safe outbound generation context — no CaseRecord, quarantine paths, or credentials.

    ``findings`` are clinical-model outputs. ``rag_passages`` are retrieval context only
    and must never be treated as clinical validation of those findings.
    """

    model_config = ConfigDict(extra="forbid")

    case_id: str
    species: Species
    breed: Optional[str] = None
    patient_age_years: Optional[float] = None
    modality: Modality
    anatomical_region: AnatomicalRegion
    # Free text + structured history, personal data replaced by placeholders (app.llm.privacy).
    clinical_history: Optional[str] = None
    redaction_counts: dict[str, int] = Field(default_factory=dict)
    findings: list[LLMFindingRef] = Field(default_factory=list)
    findings_source_kind: SourceKind = SourceKind.MOCK
    findings_model_id: Optional[str] = None
    findings_model_version: Optional[str] = None
    execution_status: ModelExecutionStatus
    no_findings_returned: bool = False
    document_context_file_count: int = 0
    # Honest visual-analysis coverage (from StructuredFindings.analysis_coverage).
    analysis_scope: Optional[str] = None  # full | partial | none
    frames_detected: Optional[int] = None
    frames_decoded: Optional[int] = None
    frames_visually_analyzed: Optional[int] = None
    series_total: Optional[int] = None
    dicom_files_total: Optional[int] = None
    # Short conflict reasons from fusion; never auto-resolved — hedge both sides.
    conflict_notes: list[str] = Field(default_factory=list, max_length=8)
    # #183: per opposite-reading conflict, the finding ids behind each reading.
    opposing_readings: list[list[list[str]]] = Field(default_factory=list)
    # #485: the same conflicts with their aspect and reading names; the code words them in the draft.
    reading_conflicts: list[ReadingConflictRef] = Field(default_factory=list, max_length=8)
    # Header-derived acquisition per series (sequence weighting, TR/TE, field strength).
    acquisition_notes: list[str] = Field(default_factory=list, max_length=8)
    # Missing inputs / technical limits ("Eksik bilgi:" / "Sınırlama:"); never differentials.
    limitations: list[str] = Field(default_factory=list, max_length=12)
    # Region checklist lines incl. scoped negatives ("region: status — note (locus)").
    systematic_review: list[str] = Field(default_factory=list, max_length=24)
    limited_sampling: bool = False
    # Deterministic DICOM-header safety checks ("Güvenlik: …", e.g. weight mismatch → contrast dose).
    safety_notes: list[str] = Field(default_factory=list, max_length=6)
    rag_passages: list[RagPassage] = Field(default_factory=list)
    rag_is_clinical_validation: bool = False
    # Expert revision lessons from similar past cases (app/llm/lessons.py): guidance only.
    expert_lessons: list[str] = Field(default_factory=list)
    # Approved, training-marked reports of OTHER patients (app/llm/style_examples.py): style only.
    style_examples: list[str] = Field(default_factory=list)
    # UI / UserSettings language (tr|en); providers fall back to env default when unset by caller.
    language: str = "tr"
    anatomy_dictionary: Optional[AnatomyDictionaryVersion] = None
    note: str = (
        "Minimal LLM generation input. Opaque case_id for traceability only. "
        "findings_source_kind traces imaging provenance separately from rag_passages. "
        "RAG is never clinical validation. Do not send storage paths or credentials."
    )


class RevisionContext(BaseModel):
    """Expert-requested rewrite: the draft the expert reviewed and what they asked to change.

    Both are redacted like the clinical history before they reach any provider.
    """

    model_config = ConfigDict(extra="forbid")

    previous_sections: dict[str, str] = Field(default_factory=dict)
    expert_note: str
    # Radiologist decisions on model conflicts (app/services/model_decisions.py), kept apart from
    # the radiologist's own words: which readings were ruled out and must not stay in the draft.
    conflict_decisions: str = ""
    # "automatic": the gateway's own self-check (app/llm/self_check.py), not a radiologist.
    source: Literal["expert", "automatic"] = "expert"


class LLMRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    generation: LLMGenerationInput
    revision: Optional[RevisionContext] = None
    instructions: str = Field(
        default="Produce a structured veterinary radiology DRAFT. Never claim clinical validation."
    )


class LLMResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider_id: str
    model_id: str
    model_version: str
    report: DraftReport
    raw_text: str | None = None


@runtime_checkable
class LLMProvider(Protocol):
    provider_id: str
    model_id: str
    model_version: str

    def generate(self, request: LLMRequest) -> LLMResponse: ...
