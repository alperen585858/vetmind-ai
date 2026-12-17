"""A header that declares a huge image is refused before the pixels are decoded."""

from __future__ import annotations

from io import BytesIO

import pytest
from pydicom import dcmread

from app.dicom.fixtures import brain_mri_study_files
from app.imaging.display_png import dicom_bytes_to_png
from app.imaging.pixel_budget import PixelBudgetError, check_pixel_budget, declared_pixel_bytes


def _forged(rows: int = 65535, cols: int = 65535, frames: int = 50) -> bytes:
    _n, data = brain_mri_study_files(1)[0]
    ds = dcmread(BytesIO(data))
    ds.Rows, ds.Columns, ds.NumberOfFrames = rows, cols, frames
    buf = BytesIO()
    ds.save_as(buf, enforce_file_format=True)
    return buf.getvalue()


def test_declared_size_and_limit() -> None:
    ds = dcmread(BytesIO(_forged()))
    assert declared_pixel_bytes(ds) > 100 * 1024**3
    with pytest.raises(PixelBudgetError):
        check_pixel_budget(ds)


def test_a_real_fixture_is_within_budget_and_still_renders() -> None:
    _n, data = brain_mri_study_files(1)[0]
    check_pixel_budget(dcmread(BytesIO(data)))
    assert dicom_bytes_to_png(data) is not None


def test_display_png_skips_a_forged_header_without_decoding(monkeypatch) -> None:
    import pydicom.dataset

    def boom(self):  # noqa: ANN001
        raise AssertionError("pixel_array was decoded")

    monkeypatch.setattr(pydicom.dataset.Dataset, "pixel_array", property(boom))
    assert dicom_bytes_to_png(_forged()) is None


def test_prep_decoder_refuses_a_forged_header() -> None:
    from app.imaging.decoder import AuthorizedDicomDecoder
    from app.imaging.interfaces import PrepValidationError
    from app.imaging.profiles import mri_volume_profile

    with pytest.raises(PrepValidationError, match="too large"):
        AuthorizedDicomDecoder().decode_bytes(_forged(), contract=mri_volume_profile("m"))
