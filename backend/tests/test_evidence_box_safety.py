"""Boxes that mark no focal place must never reach the viewer, the PDF or training data."""

from __future__ import annotations

import pytest

from app.models.vlm_grounding import SentFrame, evidence_for_frame, is_technique_finding_code
from app.schemas.findings import EVIDENCE_DISCLAIMER


def _frame() -> SentFrame:
    return SentFrame(
        index=1,
        png=b"x",
        sop_instance_uid="1.2.3",
        series_instance_uid="s",
        instance_number=1,
        frame_index=0,
        series_description="Torakal t2_tse_tra",
        is_localizer=False,
        width=504,
        height=416,
        native_width=504,
        native_height=416,
    )


@pytest.mark.parametrize("code", ["IMAGE-QUALITY", "IMAGE_QUALITY", "TECH_QUALITY", "TECHNIQUE"])
def test_quality_codes_are_technique(code: str) -> None:
    assert is_technique_finding_code(code)


def test_spine_codes_are_not_technique() -> None:
    assert not is_technique_finding_code("SPINAL_CORD_INTRAMEDULLARY_LESION")


@pytest.mark.parametrize("code", ["TECH_QUALITY", "SPINAL_CORD_INTRAMEDULLARY_LESION"])
def test_full_frame_box_is_dropped(code: str) -> None:
    ev = evidence_for_frame(
        finding_id="f1",
        frame=_frame(),
        item={"finding_code": code, "bbox_norm": [0.0, 0.0, 1.0, 1.0], "source_image_index": 1},
        image_count=1,
        finding_code=code,
    )
    assert ev.bbox is None


def test_technique_note_never_gets_a_box() -> None:
    ev = evidence_for_frame(
        finding_id="f1",
        frame=_frame(),
        item={"finding_code": "TECH_QUALITY", "bbox_norm": [0.2, 0.2, 0.4, 0.4], "source_image_index": 1},
        image_count=1,
        finding_code="TECH_QUALITY",
    )
    assert ev.bbox is None


def test_disclaimer_is_region_neutral() -> None:
    assert "brain" not in EVIDENCE_DISCLAIMER.lower()


def test_box_2d_is_read_y_first_on_a_1000_scale() -> None:
    from app.models.vlm_grounding import box_2d_to_bbox_norm

    # Mia STIR sagittal: bladder at the bottom centre of the image.
    assert box_2d_to_bbox_norm([700, 350, 950, 650]) == [0.35, 0.7, 0.65, 0.95]
    assert box_2d_to_bbox_norm([950, 650, 700, 350]) == [0.35, 0.7, 0.65, 0.95]  # swapped corners
    assert box_2d_to_bbox_norm([0, 0, 1200, 10]) is None
    assert box_2d_to_bbox_norm("x") is None
