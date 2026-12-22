"""A specialist's lesion on an MR/CT series, painted voxel by voxel.

One mask is one lesion. It is kept per slice (SOP + frame) as runs over the slice's own pixel
grid, so nothing is resampled and it converts without loss to DICOM SEG or NIfTI. Lengths are
never taken from the client: volume and position come from the stored DICOM geometry
(app.imaging.voxel_geometry).
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal, Optional
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.clock import utcnow

LESION_MASKS_PER_CASE = 20
LESION_MASK_SLICES = 1_000
# Two numbers per run. A 6 cm lesion on a 0.3 mm CT grid is about 200 runs on a slice.
LESION_MASK_NUMBERS = 60_000
LESION_CASE_NUMBERS = 120_000

# Why no volume is given; the screen says it in words.
VolumeProblem = Literal[
    "missing_geometry",
    "multi_frame",
    "mixed_geometry",
    "repeated_position",
    "single_slice",
    "skipped_slice",
    "irregular_spacing",
]


class LesionMaskSlice(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sop_instance_uid: str = Field(min_length=1, max_length=128)
    frame_index: int = Field(default=0, ge=0, le=10_000)
    rows: int = Field(ge=1, le=65_535)
    columns: int = Field(ge=1, le=65_535)
    # start, length, start, length … over the slice read row by row (start = y * columns + x).
    runs: list[int] = Field(min_length=2, max_length=LESION_MASK_NUMBERS)

    @model_validator(mode="after")
    def _runs_fit_the_slice(self) -> "LesionMaskSlice":
        if len(self.runs) % 2:
            raise ValueError("runs are pairs of start and length")
        end = 0
        for start, length in zip(self.runs[::2], self.runs[1::2]):
            if start < end or length < 1:
                raise ValueError("runs are in order, do not overlap and are not empty")
            end = start + length
        if end > self.rows * self.columns:
            raise ValueError("a run lies outside the slice")
        return self


class LesionMaskInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    label: str = Field(default="", max_length=120)
    slices: list[LesionMaskSlice] = Field(min_length=1, max_length=LESION_MASK_SLICES)

    @model_validator(mode="after")
    def _each_slice_once(self) -> "LesionMaskInput":
        if len({(s.sop_instance_uid, s.frame_index) for s in self.slices}) != len(self.slices):
            raise ValueError("a slice is listed twice")
        if self.numbers > LESION_MASK_NUMBERS:
            raise ValueError("the mask is too large")
        return self

    @property
    def numbers(self) -> int:
        return sum(len(s.runs) for s in self.slices)


class LesionMaskUpdate(LesionMaskInput):
    # The revision this edit started from: an older one would undo a newer save.
    revision: int = Field(ge=1)


class LesionMask(LesionMaskInput):
    mask_id: str = Field(default_factory=lambda: uuid4().hex)
    series_instance_uid: str
    author_subject: str
    revision: int = 1
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)


class LesionMaskView(LesionMask):
    """What the reader sees: the mask with what the DICOM geometry says about it."""

    voxel_count: int
    volume_mm3: Optional[float] = None
    volume_problem: Optional[VolumeProblem] = None
    # Centre of the painted voxels in patient coordinates (LPS, mm), the same point on every
    # series of the study that shares its frame of reference.
    center_mm: Optional[tuple[float, float, float]] = None
