"""Where a slice's voxels lie in the patient, and how large a painted lesion is.

Everything comes from the DICOM tags of the stored slices. What the tags do not say is not
guessed: the volume is then ``None`` with a reason.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Optional, Sequence

import numpy as np

from app.imaging.pixel_ops import parse_image_position, parse_pixel_spacing
from app.schemas.dicom import DicomInstanceMeta
from app.schemas.lesion_mask import LesionMaskSlice, VolumeProblem

# Direction cosines are written with few decimals; larger differences are another orientation.
_COSINE_TOLERANCE = 5e-3
_SAME_POSITION_MM = 0.01
_SIDEWAYS_MM = 0.1  # rounding of the position tags
# Rounded slice positions differ a little; a missing slice doubles the gap.
_GAP_TOLERANCE = 0.02


@dataclass(frozen=True)
class SlicePlane:
    """One slice's pixel grid in patient coordinates (LPS, mm)."""

    rows: int
    columns: int
    row_mm: float  # between rows
    column_mm: float  # between columns
    along_row: np.ndarray  # unit vector of increasing x
    down_column: np.ndarray  # unit vector of increasing y
    origin: np.ndarray  # centre of pixel (0, 0)

    @property
    def normal(self) -> np.ndarray:
        return np.cross(self.along_row, self.down_column)

    def to_patient(self, x: float, y: float) -> np.ndarray:
        """Patient position of pixel column ``x``, row ``y`` (whole numbers are pixel centres)."""
        return self.origin + self.along_row * (x * self.column_mm) + self.down_column * (y * self.row_mm)

    def same_grid(self, other: "SlicePlane") -> bool:
        return (
            (self.rows, self.columns) == (other.rows, other.columns)
            and math.isclose(self.row_mm, other.row_mm, rel_tol=1e-3)
            and math.isclose(self.column_mm, other.column_mm, rel_tol=1e-3)
            and self.same_orientation(other)
        )

    def same_orientation(self, other: "SlicePlane") -> bool:
        return bool(
            np.allclose(self.along_row, other.along_row, atol=_COSINE_TOLERANCE, rtol=0)
            and np.allclose(self.down_column, other.down_column, atol=_COSINE_TOLERANCE, rtol=0)
        )


@dataclass(frozen=True)
class LesionMeasure:
    voxel_count: int
    volume_mm3: Optional[float] = None
    problem: Optional[VolumeProblem] = None
    center_mm: Optional[tuple[float, float, float]] = None


def slice_plane(instance: DicomInstanceMeta) -> SlicePlane | None:
    """The slice's plane, or ``None`` when a tag it needs is missing or makes no sense."""
    spacing = parse_pixel_spacing(instance.pixel_spacing)
    position = parse_image_position(instance.image_position_patient)
    cosines = _six_numbers(instance.image_orientation_patient)
    if not spacing or not position or cosines is None or not instance.rows or not instance.columns:
        return None
    if not all(math.isfinite(v) for v in (*spacing, *position)):
        return None
    along, down = cosines[:3], cosines[3:]
    lengths = float(np.linalg.norm(along)), float(np.linalg.norm(down))
    if any(abs(n - 1) > 0.01 for n in lengths) or abs(float(along @ down)) > 0.01:
        return None
    return SlicePlane(
        rows=instance.rows,
        columns=instance.columns,
        row_mm=spacing[0],
        column_mm=spacing[1],
        along_row=along / lengths[0],
        down_column=down / lengths[1],
        origin=np.asarray(position, dtype=np.float64),
    )


def measure_lesion(slices: Sequence[LesionMaskSlice], series: Sequence[DicomInstanceMeta]) -> LesionMeasure:
    """Voxel count, volume and centre of a lesion painted on ``slices`` of ``series``."""
    count = sum(sum(s.runs[1::2]) for s in slices)
    planes = {i.sop_instance_uid: slice_plane(i) for i in series}
    # The position tags describe a file, not the frames inside it.
    if any(s.frame_index for s in slices) or len({s.sop_instance_uid for s in slices}) != len(slices):
        return LesionMeasure(count, problem="multi_frame")
    painted = [p for s in slices if (p := planes.get(s.sop_instance_uid)) is not None]
    if len(painted) != len(slices):
        return LesionMeasure(count, problem="missing_geometry")
    center = _center(slices, painted, count)
    first = painted[0]
    if not all(first.same_grid(p) for p in painted):
        return LesionMeasure(count, problem="mixed_geometry", center_mm=center)
    if any(p is None for p in planes.values()):
        # A slice at an unknown place may lie between the painted ones.
        return LesionMeasure(count, problem="missing_geometry", center_mm=center)

    stack = _distinct(_stack_depths(first, painted, [p for p in planes.values() if p is not None]))
    depths = _distinct([_depth(first, p) for p in painted])
    if len(depths) != len(painted):
        return LesionMeasure(count, problem="repeated_position", center_mm=center)
    if len(stack) < 2:
        return LesionMeasure(count, problem="single_slice", center_mm=center)
    low = next(i for i, d in enumerate(stack) if abs(d - depths[0]) <= _SAME_POSITION_MM)
    high = next(i for i, d in enumerate(stack) if abs(d - depths[-1]) <= _SAME_POSITION_MM)
    if high - low + 1 != len(depths):
        return LesionMeasure(count, problem="skipped_slice", center_mm=center)
    # One slice further on each side: a hole right next to the lesion makes its end unknown.
    gaps = np.diff(stack[max(0, low - 1) : high + 2])
    middle = float(np.median(gaps))
    if bool(np.any(np.abs(gaps - middle) > _GAP_TOLERANCE * middle)):
        return LesionMeasure(count, problem="irregular_spacing", center_mm=center)
    volume = count * first.row_mm * first.column_mm * float(gaps.mean())
    return LesionMeasure(count, volume_mm3=volume, center_mm=center)


def _depth(reference: SlicePlane, plane: SlicePlane) -> float:
    return float(plane.origin @ reference.normal)


def _stack_depths(first: SlicePlane, painted: Sequence[SlicePlane], others: Sequence[SlicePlane]) -> list[float]:
    """Depths of the slices in the painted ones' stack, without another stack beside it in the series.

    A tilted CT gantry shifts slices sideways as they advance, always by less than the advance.
    """
    normal = first.normal
    origins = np.array([p.origin for p in painted])
    painted_depths = origins @ normal
    out = []
    for plane in others:
        if not first.same_orientation(plane):
            continue
        depth = float(plane.origin @ normal)
        nearest = int(np.argmin(np.abs(painted_depths - depth)))
        advance = depth - float(painted_depths[nearest])
        sideways = plane.origin - origins[nearest] - normal * advance
        if float(np.linalg.norm(sideways)) <= abs(advance) + _SIDEWAYS_MM:
            out.append(depth)
    return out


def _distinct(depths: list[float]) -> list[float]:
    out: list[float] = []
    for d in sorted(depths):
        if not out or d - out[-1] > _SAME_POSITION_MM:
            out.append(d)
    return out


def _center(slices: Sequence[LesionMaskSlice], planes: Sequence[SlicePlane], count: int) -> tuple[float, float, float]:
    total = np.zeros(3)
    for s, plane in zip(slices, planes):
        n, sum_x, sum_y = 0, 0.0, 0.0
        for start, length in zip(s.runs[::2], s.runs[1::2]):
            at = np.arange(start, start + length)
            n += length
            sum_x += float((at % s.columns).sum())
            sum_y += float((at // s.columns).sum())
        total += plane.to_patient(sum_x / n, sum_y / n) * n
    x, y, z = total / count
    return float(x), float(y), float(z)


def _six_numbers(raw: str | None) -> np.ndarray | None:
    parts = [p for p in str(raw or "").strip("[]() ").replace(",", "\\").split("\\") if p.strip()]
    if len(parts) != 6:
        return None
    try:
        values = np.array([float(p) for p in parts], dtype=np.float64)
    except ValueError:
        return None
    return values if bool(np.all(np.isfinite(values))) else None
