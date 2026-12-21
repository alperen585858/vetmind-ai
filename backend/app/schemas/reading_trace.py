"""What the image-reading step of one model saw and answered, batch by batch.

Kept on the ``ModelRun``, not in ``StructuredFindings``: it is a record for telling a reading error
from a writing error, not something the draft writer, the report or the vet gets. It holds slice
identifiers and what the model said, never pixels, file paths or raw error messages.
"""

from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

FrameOutcome = Literal["sent", "held_text", "unreadable", "not_sent"]
BatchOutcome = Literal["read", "failed", "no_images", "not_sent"]
BatchError = Literal["timeout", "quota", "unreadable_answer", "other"]


class TraceFrame(BaseModel):
    """One planned slice. ``image`` is its IMG-n label in the batch; None when it was not sent."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    outcome: FrameOutcome
    image: Optional[int] = None
    series_instance_uid: Optional[str] = None
    series_label: Optional[str] = None
    sop_instance_uid: Optional[str] = None
    instance_number: Optional[int] = None
    frame_index: int = 0


class TraceFinding(BaseModel):
    """One finding as the batch gave it, before findings of several batches were merged."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    finding_code: str
    # The slice the model named. None with ``unnamed`` (it named none) or ``unknown_image`` (it named
    # one that was not in the batch): no slice is guessed.
    image: Optional[int] = None
    slice_link: Literal["named", "unnamed", "unknown_image"]
    from_checklist: bool = False  # a region the model marked suspicious without a finding of its own
    # Place in the run's ``output.findings``; None when it became a technique note.
    output_index: Optional[int] = None
    # Only when the merged finding does not carry this text.
    description: Optional[str] = None


class TraceBatch(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    number: int  # 1-based, the order the plan gave
    outcome: BatchOutcome
    error: Optional[BatchError] = None  # class only; also set when a later try succeeded
    chat_model: Optional[str] = None  # the model that answered or was asked last
    asked: int = 0  # requests made for this batch; 0 with ``read`` means a stored answer was used
    frames: tuple[TraceFrame, ...] = ()
    findings: tuple[TraceFinding, ...] = ()


class ReadingTrace(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    batches: tuple[TraceBatch, ...] = Field(default_factory=tuple)
