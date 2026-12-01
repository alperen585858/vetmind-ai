"""Report figures: a true 1 cm scale bar only when pixel spacing is known, plus a short label."""

from __future__ import annotations

from io import BytesIO

import numpy as np
from PIL import Image

from app.imaging.evidence_renderer import annotate_figure, render_bbox_overlay
from app.schemas.findings import BoundingBoxEvidence


def _img(png: bytes) -> np.ndarray:
    return np.asarray(Image.open(BytesIO(png)).convert("RGB"))


def _box() -> BoundingBoxEvidence:
    return BoundingBoxEvidence(x_min=80, y_min=100, x_max=140, y_max=130, coordinate_space="pixel_2d_native")


def test_scale_bar_drawn_with_spacing_and_sized_to_one_cm() -> None:
    rgb = np.zeros((256, 256, 3), dtype=np.uint8)
    out = annotate_figure(rgb, pixel_spacing_mm=(0.5, 0.5))
    # 10 mm / 0.5 mm = 20 px of white bar near the bottom-right corner
    row = out[256 - 8 - 1]
    white = np.where(row.min(axis=1) == 255)[0]
    assert white.size >= 20
    assert white.max() - white.min() in range(19, 23)


def test_no_scale_bar_without_spacing() -> None:
    rgb = np.zeros((256, 256, 3), dtype=np.uint8)
    out = annotate_figure(rgb, pixel_spacing_mm=None)
    assert not out.any()


def test_absurd_spacing_draws_nothing() -> None:
    rgb = np.zeros((128, 128, 3), dtype=np.uint8)
    assert not annotate_figure(rgb, pixel_spacing_mm=(0.001, 0.001)).any()


def test_bbox_overlay_with_label_and_scale() -> None:
    plain = _img(render_bbox_overlay(np.zeros((256, 256), dtype=np.float32), _box()).png_bytes)
    rich = _img(
        render_bbox_overlay(
            np.zeros((256, 256), dtype=np.float32),
            _box(),
            pixel_spacing_mm=(0.5, 0.5),
            figure_label="T13-L1 omurilik",
        ).png_bytes
    )
    assert rich.shape == plain.shape
    # label text above the box, scale bar bottom-right
    assert rich[70:100, 80:200].any()
    assert rich[230:250, 200:256].any() and not plain[230:250, 200:256].any()
