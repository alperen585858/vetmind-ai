"""Voxel count, volume and position of a painted lesion, on synthetic series of known geometry."""

import math

import numpy as np
import pytest

from app.imaging.voxel_geometry import measure_lesion, slice_plane
from app.schemas.dicom import DicomInstanceMeta
from app.schemas.lesion_mask import LesionMaskSlice

ROWS, COLUMNS = 40, 50
ROW_MM, COLUMN_MM, GAP_MM = 0.4, 0.7, 2.5  # rows, columns and slices are all spaced differently
AXIAL = np.eye(3)


def _oblique() -> np.ndarray:
    """A plane tilted about two axes; columns of the result: along a row, down a column, normal."""
    a, b = math.radians(23), math.radians(-37)
    about_x = np.array([[1, 0, 0], [0, math.cos(a), -math.sin(a)], [0, math.sin(a), math.cos(a)]])
    about_z = np.array([[math.cos(b), -math.sin(b), 0], [math.sin(b), math.cos(b), 0], [0, 0, 1]])
    return about_z @ about_x


def _tag(values) -> str:  # noqa: ANN001
    return "\\".join(f"{v:.6f}" for v in values)


def _series(depths, axes=AXIAL, **override) -> list[DicomInstanceMeta]:  # noqa: ANN001, ANN003
    start = np.array([-30.0, 12.0, 85.0])
    return [
        DicomInstanceMeta(
            **{
                "sop_instance_uid": f"1.2.{i}",
                "rows": ROWS,
                "columns": COLUMNS,
                "pixel_spacing": f"{ROW_MM}\\{COLUMN_MM}",
                "image_orientation_patient": _tag([*axes[:, 0], *axes[:, 1]]),
                "image_position_patient": _tag(start + axes[:, 2] * d),
                **override,
            }
        )
        for i, d in enumerate(depths)
    ]


def _box(index: int, *, x: int = 5, y: int = 7, width: int = 10, height: int = 8) -> LesionMaskSlice:
    runs = [n for row in range(y, y + height) for n in (row * COLUMNS + x, width)]
    return LesionMaskSlice(sop_instance_uid=f"1.2.{index}", rows=ROWS, columns=COLUMNS, runs=runs)


EVEN = [i * GAP_MM for i in range(9)]


@pytest.mark.parametrize("axes", [AXIAL, _oblique()], ids=["axial", "oblique"])
def test_a_box_of_known_size_has_its_volume_and_place(axes: np.ndarray) -> None:
    # 10 columns x 8 rows x 5 slices: 7.0 x 3.2 x 12.5 mm = 280 mm3 = 0.28 cm3.
    got = measure_lesion([_box(i) for i in range(2, 7)], _series(EVEN, axes))
    assert got.voxel_count == 400
    assert got.problem is None
    assert got.volume_mm3 == pytest.approx(280.0, rel=1e-4)
    middle = np.array([-30.0, 12.0, 85.0]) + axes @ np.array([9.5 * COLUMN_MM, 10.5 * ROW_MM, 4 * GAP_MM])
    assert got.center_mm == pytest.approx(tuple(middle), abs=1e-3)


def test_an_ellipsoid_comes_close_to_its_formula() -> None:
    radii = 6.0, 5.0, 9.0  # mm: along a row, down a column, through the slices
    depths = [i * 0.5 for i in range(41)]
    slices = []
    for i, d in enumerate(depths):
        y, x = np.mgrid[0:ROWS, 0:COLUMNS]
        inside = (
            ((x - 24) * COLUMN_MM / radii[0]) ** 2 + ((y - 20) * ROW_MM / radii[1]) ** 2 + ((d - 10) / radii[2]) ** 2
        ) <= 1
        runs = [n for at in np.flatnonzero(inside) for n in (int(at), 1)]
        if runs:
            slices.append(LesionMaskSlice(sop_instance_uid=f"1.2.{i}", rows=ROWS, columns=COLUMNS, runs=runs))
    got = measure_lesion(slices, _series(depths, _oblique()))
    assert got.volume_mm3 == pytest.approx(4 / 3 * math.pi * radii[0] * radii[1] * radii[2], rel=0.02)


def test_the_order_of_slices_and_files_does_not_matter() -> None:
    painted = [_box(i) for i in (4, 2, 3)]
    assert measure_lesion(painted, _series(EVEN)[::-1]).volume_mm3 == pytest.approx(3 * 80 * 0.7)


def test_one_painted_slice_takes_its_thickness_from_the_neighbours() -> None:
    assert measure_lesion([_box(3)], _series(EVEN)).volume_mm3 == pytest.approx(80 * 0.7)
    assert measure_lesion([_box(0)], _series([0.0])).problem == "single_slice"


@pytest.mark.parametrize(
    ("painted", "series", "problem"),
    [
        ((2, 3, 5), _series(EVEN), "skipped_slice"),
        ((2, 3, 4), _series([0, 2.5, 5, 7.5, 12.5, 15]), "irregular_spacing"),  # a file is missing inside
        ((2, 3), _series([0, 2.5, 5, 7.5, 12.5, 15]), "irregular_spacing"),  # and right next to the lesion
        ((0, 1), _series([0, 0, 2.5]), "repeated_position"),
        ((1, 2), _series(EVEN, image_position_patient=None), "missing_geometry"),
        ((1, 2), _series(EVEN, image_orientation_patient=None), "missing_geometry"),
        ((1, 2), _series(EVEN, image_orientation_patient="1\\0\\0\\1\\0\\0"), "missing_geometry"),
        ((1, 2), _series(EVEN, pixel_spacing=None), "missing_geometry"),
        ((1, 2), _series(EVEN, pixel_spacing="nan\\0.5"), "missing_geometry"),
        ((1, 2), _series(EVEN)[:4] + _series(EVEN, image_position_patient=None)[4:], "missing_geometry"),
        ((1, 2), _series(EVEN)[:2] + _series(EVEN, _oblique())[2:], "mixed_geometry"),
        ((1, 2), _series(EVEN)[:2] + _series(EVEN, pixel_spacing="0.4\\0.4")[2:], "mixed_geometry"),
    ],
)
def test_no_volume_is_invented(painted, series, problem) -> None:  # noqa: ANN001
    got = measure_lesion([_box(i) for i in painted], series)
    assert (got.volume_mm3, got.problem) == (None, problem)
    assert got.voxel_count == 80 * len(painted)


def test_a_far_hole_and_a_localizer_do_not_matter() -> None:
    localizer = _series([0], _oblique())[0].model_copy(update={"sop_instance_uid": "1.2.99"})
    series = [*_series([0, 2.5, 5, 7.5, 10, 30]), localizer]
    assert measure_lesion([_box(1), _box(2)], series).volume_mm3 == pytest.approx(2 * 80 * 0.7)


def test_two_stacks_side_by_side_do_not_halve_the_slice_distance() -> None:
    left = _series([0, 4, 8])
    beside = [
        i.model_copy(update={"sop_instance_uid": f"1.3.{d}", "image_position_patient": _tag([30, 12, 85 + d])})
        for i, d in zip(left, (2, 6, 10))
    ]
    for painted in ([0], [1], [0, 1, 2]):
        got = measure_lesion([_box(i) for i in painted], [*left, *beside])
        assert got.volume_mm3 == pytest.approx(len(painted) * 80 * ROW_MM * COLUMN_MM * 4)


def test_a_tilted_gantry_keeps_its_volume() -> None:
    # The slices stay axial but move sideways as they advance (25 degrees).
    shift = math.tan(math.radians(25))
    series = [
        i.model_copy(update={"image_position_patient": _tag([-30, 12 + d * shift, 85 + d])})
        for i, d in zip(_series(EVEN), EVEN)
    ]
    assert measure_lesion([_box(2), _box(3)], series).volume_mm3 == pytest.approx(2 * 80 * 0.7)


def test_frames_inside_one_file_have_no_known_position() -> None:
    frames = [_box(0), _box(0).model_copy(update={"frame_index": 1})]
    assert measure_lesion(frames, _series(EVEN)).problem == "multi_frame"


def test_the_same_patient_point_is_found_on_another_series() -> None:
    """What showing a marking on a second series will rest on."""
    axial, tilted = slice_plane(_series([5.0])[0]), slice_plane(_series([0.0], _oblique())[0])
    assert axial is not None and tilted is not None
    away = tilted.to_patient(12, 9) - tilted.origin
    back = (away @ tilted.along_row / tilted.column_mm, away @ tilted.down_column / tilted.row_mm)
    assert back == pytest.approx((12, 9), abs=1e-3)
    assert tuple(axial.to_patient(0, 0)) == pytest.approx((-30.0, 12.0, 90.0))
