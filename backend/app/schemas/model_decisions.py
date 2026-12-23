"""Radiologist decisions about what each model said. Append-only, apart from the model output.

A change or a withdrawal is a new record; earlier ones stay. Decisions are for comparison and
evaluation. Nothing here feeds training: that still needs an approved report marked for training.
"""

from __future__ import annotations

from datetime import datetime
from enum import Enum
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.enums import SourceKind


class DecisionVerdict(str, Enum):
    CORRECT = "correct"
    INCORRECT = "incorrect"
    PARTIALLY_CORRECT = "partially_correct"
    NOT_ASSESSABLE = "not_assessable"


class DecidedRun(BaseModel):
    """Which model this is about, copied so the record stands on its own."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    run_id: str
    model_id: str
    model_version: Optional[str] = None
    declared_source_kind: Optional[SourceKind] = None
    source_kind: Optional[SourceKind] = None
    output_sha256: Optional[str] = None


class MissedFinding(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, str_strip_whitespace=True)

    description: str = Field(min_length=3, max_length=1000)
    anatomical_location: str = Field(default="", max_length=200)


ConflictChoice = Literal["model", "none", "cannot_tell"]


class ModelDecision(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    schema_version: str = "1.0.0"
    decision_id: str
    # One finding of one run ("run_id#index"), one missed finding, or one conflict row between models
    # ("job_id/mc-…"). History = same thread + reviewer.
    thread_id: str
    case_id: str
    job_id: str
    kind: Literal["finding", "missed", "conflict"]
    # One for a finding; every model that missed it; every model in the conflict row.
    runs: tuple[DecidedRun, ...]
    finding_index: Optional[int] = None
    finding_id: Optional[str] = None
    finding_code: Optional[str] = None
    verdict: Optional[DecisionVerdict] = None
    missed: Optional[MissedFinding] = None
    # Conflict row (``conflict_rows`` key): which reading holds, in the radiologist's judgement.
    conflict_key: Optional[str] = None
    conflict_choice: Optional[ConflictChoice] = None
    right_model_id: Optional[str] = None
    note: str = ""
    withdrawn: bool = False
    replaces: Optional[str] = None
    reviewer_id: str
    reviewer_role: str
    created_at: datetime


class DecisionInput(BaseModel):
    """Finding: run_id + finding_index + verdict. Missed: missed + missed_by_run_ids
    (thread_id to edit an own one). Conflict: conflict_key + conflict_choice (+ right_model_id
    when one model holds). ``withdraw`` takes back the caller's current decision."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    job_id: str = Field(min_length=1, max_length=80)
    kind: Literal["finding", "missed", "conflict"]
    run_id: Optional[str] = Field(default=None, max_length=80)
    finding_index: Optional[int] = Field(default=None, ge=0)
    verdict: Optional[DecisionVerdict] = None
    missed: Optional[MissedFinding] = None
    missed_by_run_ids: list[str] = Field(default_factory=list, max_length=50)
    thread_id: Optional[str] = Field(default=None, max_length=120)
    conflict_key: Optional[str] = Field(default=None, max_length=40)
    conflict_choice: Optional[ConflictChoice] = None
    right_model_id: Optional[str] = Field(default=None, max_length=120)
    note: str = Field(default="", max_length=2000)
    withdraw: bool = False

    @model_validator(mode="after")
    def _shape(self) -> "DecisionInput":
        if self.kind == "finding":
            if self.run_id is None or self.finding_index is None:
                raise ValueError("run_id and finding_index are required for a finding decision")
            if not self.withdraw and self.verdict is None:
                raise ValueError("verdict is required")
        elif self.kind == "conflict":
            if not self.conflict_key:
                raise ValueError("conflict_key is required for a conflict decision")
            if not self.withdraw and self.conflict_choice is None:
                raise ValueError("conflict_choice is required")
            if (self.conflict_choice == "model") != bool(self.right_model_id) and not self.withdraw:
                raise ValueError("right_model_id goes with conflict_choice 'model', and only with it")
        else:
            if self.withdraw and not self.thread_id:
                raise ValueError("thread_id is required to withdraw a missed finding")
            if not self.withdraw and (self.missed is None or not self.missed_by_run_ids):
                raise ValueError("missed and missed_by_run_ids are required")
        return self


class ModelDecisionView(ModelDecision):
    """Response form: ``mine`` tells the screen which decisions the caller may change."""

    mine: bool = False


def current_decisions(decisions: list[ModelDecision]) -> list[ModelDecision]:
    """Latest record per thread and reviewer, without withdrawn ones."""
    latest: dict[tuple[str, str], ModelDecision] = {}
    for d in sorted(decisions, key=lambda d: (d.created_at, d.decision_id)):
        latest[(d.thread_id, d.reviewer_id)] = d
    return [d for d in latest.values() if not d.withdrawn]
