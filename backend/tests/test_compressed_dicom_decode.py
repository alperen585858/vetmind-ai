"""Compressed DICOM (JPEG Lossless, as GE MR exports it) decodes on every pixel path."""

from __future__ import annotations

import os
import sys
from io import BytesIO

import numpy as np
import pytest
from PIL import Image

from app.imaging.decoder import AuthorizedDicomDecoder
from app.imaging.display_png import dicom_bytes_to_png
from app.imaging.profiles import mri_volume_profile
from tests.jpeg_lossless_fixture import jpeg_lossless_dicom, sample_image


@pytest.fixture(autouse=True)
def _decoder_may_load() -> None:
    """Windows application control can refuse the decoder's DLL on a developer's machine. The app
    runs on Linux, and CI always runs these tests: there a decoder that does not load fails."""
    if sys.platform != "win32" or os.getenv("CI"):
        return
    try:
        import libjpeg  # noqa: F401
    except ImportError as exc:
        pytest.skip(f"the JPEG decoder cannot load on this machine: {type(exc).__name__}")


def test_jpeg_lossless_pixels_match_the_original() -> None:
    img = sample_image()
    out = AuthorizedDicomDecoder().decode_bytes(
        jpeg_lossless_dicom(img), contract=mri_volume_profile("mri-test")
    )
    assert out["rows"] == 6 and out["columns"] == 5
    assert np.array_equal(np.asarray(out["pixels"]).reshape(img.shape), img.astype(np.float32))


def test_jpeg_lossless_renders_a_display_png() -> None:
    res = dicom_bytes_to_png(jpeg_lossless_dicom(sample_image()))
    assert res is not None
    with Image.open(BytesIO(res.png_bytes)) as im:
        assert im.size == (5, 6)
