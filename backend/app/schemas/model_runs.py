"""One record per model per analysis: what that model returned, untouched.

Kept on the analysis job, apart from the fused ``StructuredFindings`` that fusion, evidence
rendering and expert review work on. Intended later use: model comparison, evaluation against
expert-reviewed findings, feedback and training data selection.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime
from enum import Enum
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.enums import ModelExecutionStatus, SourceKind
from app.schemas.findings import StructuredFindings
from app.schemas.reading_trace import ReadingTrace

MODEL_RUN_SCHEMA_VERSION = "1.1.0"


class ModelRunOutcome(str, Enum):
    """``no_findings`` means the model ran and returned none. It never means "normal"."""

    FINDINGS = "findings"
    NO_FINDINGS = "no_findings"
    INCONCLUSIVE = "inconclusive"  # ran only partly and returned none
    UNSUPPORTED = "unsupported"  # the model itself declined the study
    FAILED = "failed"
    TIMED_OUT = "timed_out"
    NOT_RUN = "not_run"


class NotRunReason(str, Enum):
    INPUT_INCOMPATIBLE = "input_incompatible"
    EXCLUDED_BY_POLICY = "excluded_by_policy"
    ADAPTER_MISSING = "adapter_missing"
    CANCELLED = "cancelled"


class ModelRunError(BaseModel):
    """Error class only. Raw messages can carry paths or patient text, so they are not kept here."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    code: str  # adapter_error | unexpected_error | timeout | reported_failed
    error_type: Optional[str] = None


class ModelRun(BaseModel):
    """Frozen: later pipeline steps get copies, never this record."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    schema_version: str = MODEL_RUN_SCHEMA_VERSION
    run_id: str
    job_id: str
    case_id: str
    model_id: str
    model_version: Optional[str] = None
    # What the registry says the model is, and what the output said (None when it returned none).
    declared_source_kind: Optional[SourceKind] = None
    source_kind: Optional[SourceKind] = None
    outcome: ModelRunOutcome
    execution_status: Optional[ModelExecutionStatus] = None
    not_run_reason: Optional[NotRunReason] = None
    error: Optional[ModelRunError] = None
    started_at: Optional[datetime] = None
    completed_at: Optional[datetime] = None
    duration_ms: Optional[int] = None
    # Input the pipeline prepared. Adapters may use other frames: see output.analysis_coverage.
    input_schema_version: Optional[str] = None
    input_series_uids: tuple[str, ...] = ()
    pixel_analysis_authorized: bool = False
    output: Optional[StructuredFindings] = None
    output_sha256: Optional[str] = None
    # Which slices went to the model and what each batch answered. None: the model keeps no such record
    # (demo and non-VLM models) or the run is from before 1.1.0. Outside ``output`` and its digest.
    reading_trace: Optional[ReadingTrace] = None


class StoredModelRuns(BaseModel):
    """Storage envelope: the runs of one job."""

    model_config = ConfigDict(extra="ignore")

    job_id: str
    runs: list[ModelRun] = Field(default_factory=list)


class ModelRunFindingRef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    model_id: str
    finding_id: str  # as the model gave it


class ModelRunConflict(BaseModel):
    """Possible conflict between original findings. Nothing is resolved or scored."""

    model_config = ConfigDict(extra="forbid")

    conflict_id: str
    members: list[ModelRunFindingRef]
    reason_codes: list[str] = Field(default_factory=list)


class ModelConflictRow(BaseModel):
    """One conflict as the Models tab shows it: conflicts that share a finding, between two or more
    answering models. ``key`` is fixed for the same stored findings, so a decision can point at it."""

    model_config = ConfigDict(extra="forbid")

    key: str
    members: list[ModelRunFindingRef]
    reason_codes: list[str] = Field(default_factory=list)
    # A reviewer has a current decision on this row (filled when the runs are read, never stored).
    resolved: bool = False


class ModelRunMatch(BaseModel):
    """Findings of different models that seem to say the same in other words. Not an agreement score."""

    model_config = ConfigDict(extra="forbid")

    members: list[ModelRunFindingRef]


class ModelConflictMark(BaseModel):
    """Conflict rows of one analysis still awaiting a radiologist decision, kept for the worklist."""

    model_config = ConfigDict(extra="forbid")

    job_id: str  # counts only while this is the case's latest analysis
    findings: int = Field(ge=0)
    # Conflict rule the count was made with (``CONFLICT_RULE``); marks from before it existed are 1.
    rule: int = Field(default=1, ge=1)


class ModelRunDoubt(BaseModel):
    """Same code and location text, but the descriptions may not say the same."""

    model_config = ConfigDict(extra="forbid")

    members: list[ModelRunFindingRef]
    reason_codes: list[Literal["different_side", "may_be_denied"]]


class CaseModelRuns(BaseModel):
    """All runs of one analysis, for the radiologist / admin view."""

    model_config = ConfigDict(extra="forbid")

    job_id: str
    started_at: Optional[datetime] = None
    completed_at: Optional[datetime] = None
    job_status: str
    is_latest: bool = False
    # The analysis the current draft rests on: approval waits on its conflict rows.
    is_report_source: bool = False
    runs: list[ModelRun] = Field(default_factory=list)
    conflicts: list[ModelRunConflict] = Field(default_factory=list)
    conflict_rows: list[ModelConflictRow] = Field(default_factory=list)
    matches: list[ModelRunMatch] = Field(default_factory=list)
    doubts: list[ModelRunDoubt] = Field(default_factory=list)


def output_digest(output: StructuredFindings) -> str:
    """SHA-256 of the canonical JSON, to show later that a stored output was not altered."""
    blob = json.dumps(output.model_dump(mode="json"), sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def outcome_of(output: StructuredFindings) -> ModelRunOutcome:
    status = output.execution_status
    if status == ModelExecutionStatus.FAILED:
        return ModelRunOutcome.FAILED
    if status == ModelExecutionStatus.UNSUPPORTED:
        return ModelRunOutcome.UNSUPPORTED
    if output.findings:
        return ModelRunOutcome.FINDINGS
    if status == ModelExecutionStatus.PARTIAL:
        return ModelRunOutcome.INCONCLUSIVE
    return ModelRunOutcome.NO_FINDINGS
