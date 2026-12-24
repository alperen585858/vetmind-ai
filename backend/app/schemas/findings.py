from datetime import datetime
from enum import Enum
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.analysis_coverage import AnalysisCoverage
from app.schemas.enums import (
    AnatomicalRegion,
    FindingStatus,
    Modality,
    ModelExecutionStatus,
    SourceKind,
    Species,
)

FINDINGS_SCHEMA_VERSION = "1.3.0"

Laterality = Literal["LEFT", "RIGHT", "MIDLINE", "UNKNOWN"]
# Readings the vision model answers as fields, so the cross-slice check does not read prose.
# UNCLEAR: the pixels do not settle it. None: the model did not answer (older answers, other models).
VentricleSymmetry = Literal["SYMMETRIC", "ASYMMETRIC", "UNCLEAR"]
VentricleSize = Literal["NORMAL", "ENLARGED", "UNCLEAR"]
WiderVentricle = Literal["RIGHT", "LEFT", "NONE", "UNCLEAR"]
MidlineShift = Literal["ABSENT", "PRESENT", "UNCLEAR"]
EvidenceOrigin = Literal["ai_proposed", "vet_manual"]
EvidenceReviewStatus = Literal["pending", "accepted", "rejected", "edited"]
# Accepting an annotation for the report ≠ expert verification for training export.
ExpertVerificationStatus = Literal["unverified", "verified", "rejected"]
EvidenceType = Literal["bbox", "segmentation_mask", "heatmap", "overlay"]
CoordinateSpace = Literal["pixel_2d_native", "model_input", "patient", "pixel_2d"]

EVIDENCE_DISCLAIMER = (
    "AI-suspected region (veterinary imaging). Supportive evidence only — "
    "veterinary radiologist review required. Not a final diagnosis."
)


class ConflictReasonCode(str, Enum):
    DISTINCT_CODES = "distinct_codes"
    CROSS_FAMILY = "cross_family"
    OPPOSING_STATUS = "opposing_status"
    OPPOSING_LATERALITY = "opposing_laterality"
    OPPOSING_CODES = "opposing_codes"
    SAME_SOP_DIVERGENT = "same_sop_divergent"
    MULTI_MODEL = "multi_model"
    SINGLE_MODEL = "single_model"
    # The same aspect of a structure read two opposite ways across the study (#183).
    OPPOSING_READINGS = "opposing_readings"


BBOX_COORD_LIMIT = 100_000.0


class BoundingBoxEvidence(BaseModel):
    """2D localization. Prefer pixel_2d_native for display/PDF after invert of prep transforms."""

    model_config = ConfigDict(extra="forbid")

    # Finite, bounded coordinates: NaN/inf or huge values break overlay and PDF rendering.
    x_min: float = Field(ge=-BBOX_COORD_LIMIT, le=BBOX_COORD_LIMIT, allow_inf_nan=False)
    y_min: float = Field(ge=-BBOX_COORD_LIMIT, le=BBOX_COORD_LIMIT, allow_inf_nan=False)
    x_max: float = Field(ge=-BBOX_COORD_LIMIT, le=BBOX_COORD_LIMIT, allow_inf_nan=False)
    y_max: float = Field(ge=-BBOX_COORD_LIMIT, le=BBOX_COORD_LIMIT, allow_inf_nan=False)
    coordinate_space: CoordinateSpace = "pixel_2d_native"
    # Ordered prep/display transforms from native → model_input (invert to display on DICOM).
    transform_chain: list[dict[str, Any]] = Field(default_factory=list, max_length=16)

    @model_validator(mode="after")
    def _ordered(self) -> "BoundingBoxEvidence":
        if self.x_max < self.x_min or self.y_max < self.y_min:
            raise ValueError("bbox max must not be smaller than min")
        return self


class VolumeGeometryRef(BaseModel):
    """Physical / index geometry for 3D mask alignment (brain MR/CT)."""

    model_config = ConfigDict(extra="forbid")

    shape_dhw: tuple[int, int, int]
    spacing_dhw_mm: Optional[tuple[float, float, float]] = None
    origin_xyz_mm: Optional[tuple[float, float, float]] = None
    direction_9: Optional[tuple[float, ...]] = None


class EvidenceReference(BaseModel):
    """Evidence pointer + optional localization. AI-proposed vs vet-approved are explicit."""

    model_config = ConfigDict(extra="forbid")

    evidence_id: str
    description: str
    evidence_type: EvidenceType = "overlay"
    series_hint: Optional[str] = None
    study_instance_uid: Optional[str] = None
    series_instance_uid: Optional[str] = None
    sop_instance_uid: Optional[str] = None
    frame_index: Optional[int] = None
    instance_number: Optional[int] = None
    # Frame geometry snapshot (orientation / spacing) at emit time.
    image_orientation_patient: Optional[str] = None
    image_position_patient: Optional[str] = None
    pixel_spacing_mm: Optional[tuple[float, float]] = None
    # Prefer artifact path refs over embedding clinical masks in API JSON.
    mask_ref: Optional[str] = None
    mask_encoding: Optional[str] = None  # none | rle | path_ref
    overlay_ref: Optional[str] = None  # rendered PNG id/path in evidence store
    heatmap_ref: Optional[str] = None
    bbox: Optional[BoundingBoxEvidence] = None
    volume_geometry: Optional[VolumeGeometryRef] = None
    # Review lifecycle — AI marks start pending; PDF uses include_in_report only.
    origin: EvidenceOrigin = "ai_proposed"
    review_status: EvidenceReviewStatus = "pending"
    include_in_report: bool = False
    reviewed_by: Optional[str] = None
    reviewed_at: Optional[datetime] = None
    # Separate from review_status / acceptance — training export gates on this.
    expert_verification_status: ExpertVerificationStatus = "unverified"
    expert_verified_by: Optional[str] = None
    expert_verified_at: Optional[datetime] = None
    annotation_version: str = "1"
    image_source: Optional[str] = None  # quarantine rel / SOP display source
    vet_note: Optional[str] = None
    supersedes_evidence_id: Optional[str] = None
    note: str = EVIDENCE_DISCLAIMER


class Finding(BaseModel):
    model_config = ConfigDict(extra="forbid")

    finding_id: str
    finding_code: str
    description: str
    anatomical_location: str
    # None for legacy producers; False marks an adapter's case-region fallback.
    anatomical_location_reported: bool | None = None
    finding_status: FindingStatus
    source_model: str
    source_model_version: Optional[str] = None
    requires_review: bool = True
    evidence_references: list[EvidenceReference] = Field(default_factory=list)
    uncertainty_note: Optional[str] = None
    # Default False so REAL adapters are not labeled synthetic by schema default.
    # Mock adapters must set synthetic=True explicitly.
    synthetic: bool = False
    conflict_group_id: Optional[str] = None
    laterality: Laterality = "UNKNOWN"
    # Lateral ventricles and midline, as the model answered them; None when it did not. Added
    # without a schema version change: optional, and findings stored before read unchanged.
    ventricle_symmetry: Optional[VentricleSymmetry] = None
    ventricle_size: Optional[VentricleSize] = None
    wider_ventricle: Optional[WiderVentricle] = None
    midline_shift: Optional[MidlineShift] = None
    # Model-provided confidence only — never fabricate. Reject out-of-range when present.
    model_confidence: Optional[float] = None

    @field_validator("model_confidence")
    @classmethod
    def _confidence_range(cls, value: Optional[float]) -> Optional[float]:
        if value is None:
            return None
        if value < 0.0 or value > 1.0:
            raise ValueError("model_confidence must be in [0, 1] when present")
        return value


class PotentialConflict(BaseModel):
    """Flagged incompatibility between preserved findings. Not resolved automatically."""

    model_config = ConfigDict(extra="forbid")

    conflict_id: str
    finding_ids: list[str]
    anatomical_location_key: str
    reason: str
    reason_codes: list[str] = Field(default_factory=list)
    group_key: Optional[str] = None
    # Opposing readings (#183): reading label -> the findings that read it that way.
    readings: Optional[dict[str, list[str]]] = None
    note: str = (
        "Olası uyumsuzluk uzman incelemesi için korundu. "
        "Modellerin uyuşması da klinik doğruluğu kanıtlamazdı. "
        "Uydurma güven skoru üretilmez."
    )


class StudyInfo(BaseModel):
    """Study metadata pointer. Phase 2B may populate from DICOM tags (not pixels)."""

    model_config = ConfigDict(extra="forbid")

    study_id: Optional[str] = None
    study_instance_uid: Optional[str] = None
    description: Optional[str] = None
    accession: Optional[str] = None
    dicom_available: bool = False
    series_count: Optional[int] = None
    instance_count: Optional[int] = None
    metadata_only: bool = True
    classification_confidence: Optional[str] = None
    # Phase-1 hardening: persist how classification was confirmed (backward-compatible).
    classification_status: Optional[str] = None
    classification_override: bool = False
    classification_rationale: list[str] = Field(default_factory=list)


SystematicReviewStatus = Literal[
    "no_abnormality_seen",  # structure visible in the analyzed slice(s), nothing abnormal seen there
    "abnormality_suspected",
    "not_in_view",  # structure not contained in any analyzed slice
    "not_assessable",  # visible but quality / sequence does not allow judgement
]


class SystematicReviewItem(BaseModel):
    """One checklist region the imaging model was asked to look at.

    ``no_abnormality_seen`` is scoped to the analyzed slices only — it is never a
    statement that the study or the animal is normal.
    """

    model_config = ConfigDict(extra="forbid")

    region: str
    status: SystematicReviewStatus
    note: str = ""
    source_image_index: Optional[int] = None
    evidence_locus: Optional[str] = None


class StructuredFindings(BaseModel):
    """Normalized imaging-model output. Missing findings ≠ disease exclusion."""

    model_config = ConfigDict(extra="forbid")

    schema_version: str = FINDINGS_SCHEMA_VERSION
    case_id: str
    study: StudyInfo = Field(default_factory=StudyInfo)
    species: Species
    modality: Modality
    anatomical_region: AnatomicalRegion
    source_model_id: str
    source_model_version: str
    source_kind: SourceKind = SourceKind.MOCK
    execution_status: ModelExecutionStatus
    findings: list[Finding] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    review_required: bool = True
    no_findings_returned: bool = False
    absences_not_confirmed: bool = True
    contributing_model_ids: list[str] = Field(default_factory=list)
    contributing_source_kinds: list[SourceKind] = Field(default_factory=list)
    potential_conflicts: list[PotentialConflict] = Field(default_factory=list)
    # Opaque processing metadata from adapters (timeouts, prep contract ids). Never PHI.
    processing_metadata: dict[str, str] = Field(default_factory=dict)
    # Honest visual-analysis coverage (inventory vs pixels actually sent to a VLM).
    analysis_coverage: Optional[AnalysisCoverage] = None
    # Region-by-region checklist incl. scoped negatives (VLM adapters only; empty otherwise).
    systematic_review: list[SystematicReviewItem] = Field(default_factory=list)
