"""Which side of the patient a marked region lies on, from DICOM geometry alone.

ImageOrientationPatient (IOP) gives the patient direction of the image rows and columns. DICOM
patient axes are LPS: +x points to the patient's LEFT — for quadrupeds as for people. When one
image axis runs left–right (transverse and dorsal planes), a box clearly in one half of the image
is on that side of the patient.

Assumption: the patient lies centred in the field of view, so the image centre is the midline.
Boxes near the centre (``MIDLINE_BAND``) and sagittal images (no left–right axis in the plane)
get no answer rather than a guess. No pixels are read and no model is called.
"""

from __future__ import annotations

from typing import Literal

Side = Literal["LEFT", "RIGHT"]

# The image axis must run within ~37° of left–right to tell sides apart.
AXIS_MIN_COSINE = 0.8
# Boxes reaching into the central ±5 % of the image are treated as midline: no answer.
MIDLINE_BAND = 0.05


def parse_orientation(raw: str | None) -> tuple[tuple[float, float, float], tuple[float, float, float]] | None:
    """IOP "r1\\r2\\r3\\c1\\c2\\c3" → (row direction, column direction); None when malformed."""
    if not raw:
        return None
    try:
        vals = [float(v) for v in str(raw).replace(",", "\\").split("\\") if v.strip()]
    except ValueError:
        return None
    if len(vals) != 6:
        return None
    return (vals[0], vals[1], vals[2]), (vals[3], vals[4], vals[5])


def side_of_box(
    iop: str | None,
    *,
    columns: int | None,
    rows: int | None,
    box: tuple[float, float, float, float],
) -> Side | None:
    """Patient side of an (x_min, y_min, x_max, y_max) box in native pixels, or None when unknown."""
    orientation = parse_orientation(iop)
    if orientation is None:
        return None
    row_dir, col_dir = orientation
    x0, y0, x1, y1 = box
    # Moving along a row (increasing column index) goes along ``row_dir``; down the image, along
    # ``col_dir``. Pick the image axis that runs left–right, if any.
    if abs(row_dir[0]) >= AXIS_MIN_COSINE and columns:
        lo, hi, size, towards_left = x0, x1, columns, row_dir[0] > 0
    elif abs(col_dir[0]) >= AXIS_MIN_COSINE and rows:
        lo, hi, size, towards_left = y0, y1, rows, col_dir[0] > 0
    else:
        return None  # sagittal or oblique: left–right is not in the image plane
    centre = size / 2.0
    band = MIDLINE_BAND * size
    if hi <= centre - band:
        low_half = True
    elif lo >= centre + band:
        low_half = False
    else:
        return None  # touches or crosses the midline
    # Higher index = further along the axis; ``towards_left`` says that direction is patient left.
    return ("RIGHT" if towards_left else "LEFT") if low_half else ("LEFT" if towards_left else "RIGHT")
