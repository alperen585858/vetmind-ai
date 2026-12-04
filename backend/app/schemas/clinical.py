"""Shared clinical intake fields for case creation and DICOM confirmation."""
from typing import Any, Literal, Optional
from pydantic import BaseModel, ConfigDict, Field

CasePriority = Literal["normal", "high", "urgent", "stat"]

class StructuredClinicalHistory(BaseModel):
    """Clinic-structured history fields (persisted). Free-text remains on clinical_history."""

    model_config = ConfigDict(extra="forbid")

    complaint: Optional[str] = None
    onset: Optional[str] = None
    course: Optional[str] = None
    medications: Optional[str] = None
    relevant_history: Optional[str] = None
    handoff_notes: Optional[str] = None
    # What the referring vet wants the radiologist to answer (B2B intake, issue #89).
    radiologist_questions: Optional[str] = Field(default=None, max_length=4000)
    # Optional patient demographics from clinic wizard (not PHI-validated).
    sex: Optional[str] = Field(default=None, max_length=40)
    weight_kg: Optional[float] = Field(default=None, ge=0, le=200)
    neutered: Optional[bool] = None
    # Neurological exam snapshot as plain string map (wizard → review UI).
    neuro_exam: Optional[dict[str, Any]] = None

