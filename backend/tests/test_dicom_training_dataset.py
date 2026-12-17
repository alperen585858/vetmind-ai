"""#350: the trainer reads real DICOM pixels, matched to export rows by UID (no torch)."""

from __future__ import annotations

import io
import sys
from pathlib import Path

import numpy as np
import pydicom
import pytest

from app.dicom.fixtures import build_synthetic_instance

REPO = Path(__file__).resolve().parents[2]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from ml.training.dicom_dataset import build_index, decode_chw, load_images  # noqa: E402


def _write(path: Path, ds: pydicom.Dataset) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    ds.save_as(str(path), enforce_file_format=True)
    return path


def _instance(**kw) -> pydicom.Dataset:
    return pydicom.dcmread(io.BytesIO(build_synthetic_instance(modality="DX", **kw)))


def _with_pixels(ds: pydicom.Dataset, frames: list[np.ndarray]) -> pydicom.Dataset:
    stack = np.stack(frames).astype(np.uint16)
    ds.Rows, ds.Columns = stack.shape[1], stack.shape[2]
    if len(frames) > 1:
        ds.NumberOfFrames = len(frames)
    ds.PixelData = stack.tobytes()
    return ds


def _ramp(h: int = 40, w: int = 30) -> np.ndarray:
    return np.tile(np.arange(w, dtype=np.uint16) * 100, (h, 1))


def _image(key: str, study: str | None, sop: str | None, frame: int = 0, evidence=("ev-1",)) -> dict:
    return {
        "key": key,
        "ref": {"study_uid": study, "sop_uid": sop, "frame_index": frame, "evidence_ids": list(evidence)},
    }


def test_index_matches_by_study_and_sop_and_counts_non_dicom(tmp_path: Path) -> None:
    a = _write(tmp_path / "a" / "x.dcm", _instance(study_uid="1.2.3", sop_uid="1.2.3.1"))
    b = _write(tmp_path / "b" / "y.dcm", _instance(study_uid="1.2.4", sop_uid="1.2.4.1"))
    (tmp_path / "notes.txt").write_text("not dicom", encoding="utf-8")
    # An encrypted quarantine blob is just bytes to pydicom: counted, never raised.
    (tmp_path / "blob.enc").write_bytes(b"\x93\x11" * 400)

    index = build_index(tmp_path)

    assert index.lookup("1.2.3", "1.2.3.1") == a
    assert index.lookup("1.2.4", "1.2.4.1") == b
    assert index.lookup("9.9", "1.2.3.1") == a  # unique SOP still found under a wrong/missing study
    assert index.lookup(None, "1.2.4.1") == b
    assert index.lookup("1.2.3", "nope") is None
    assert index.unreadable == 2


def test_index_does_not_guess_between_two_files_with_the_same_sop(tmp_path: Path) -> None:
    _write(tmp_path / "s1.dcm", _instance(study_uid="1.1", sop_uid="7.7"))
    _write(tmp_path / "s2.dcm", _instance(study_uid="2.2", sop_uid="7.7"))
    index = build_index(tmp_path)
    assert index.lookup("1.1", "7.7") == tmp_path / "s1.dcm"
    assert index.lookup(None, "7.7") is None


def test_decode_gives_fixed_size_unit_range_grey_image(tmp_path: Path) -> None:
    path = _write(tmp_path / "x.dcm", _instance())
    chw = decode_chw(path, size=48)
    assert chw.shape == (1, 48, 48)
    assert chw.dtype == np.float32
    assert 0.0 <= float(chw.min()) and float(chw.max()) <= 1.0
    assert float(chw.max()) - float(chw.min()) > 0.5  # windowed, not a flat image


def test_monochrome1_is_inverted_so_bright_means_the_same_everywhere(tmp_path: Path) -> None:
    m2 = _write(tmp_path / "m2.dcm", _with_pixels(_instance(), [_ramp()]))
    ds = _with_pixels(_instance(), [_ramp()])
    ds.PhotometricInterpretation = "MONOCHROME1"
    m1 = _write(tmp_path / "m1.dcm", ds)
    a, b = decode_chw(m2, size=30), decode_chw(m1, size=30)
    np.testing.assert_allclose(a, 1.0 - b, atol=1e-6)


def test_rescale_slope_and_intercept_are_applied(tmp_path: Path) -> None:
    plain = _write(tmp_path / "p.dcm", _with_pixels(_instance(), [_ramp()]))
    ds = _with_pixels(_instance(), [_ramp()])
    ds.RescaleSlope, ds.RescaleIntercept = -1, 5000
    flipped = _write(tmp_path / "f.dcm", ds)
    np.testing.assert_allclose(decode_chw(plain, size=30), 1.0 - decode_chw(flipped, size=30), atol=1e-6)


def test_multiframe_uses_the_exported_frame(tmp_path: Path) -> None:
    flat = np.full((40, 30), 500, dtype=np.uint16)
    path = _write(tmp_path / "mf.dcm", _with_pixels(_instance(), [flat, _ramp()]))
    assert float(decode_chw(path, frame_index=0, size=30).max()) == 0.0
    assert float(decode_chw(path, frame_index=1, size=30).max()) == 1.0
    with pytest.raises(IndexError):
        decode_chw(path, frame_index=2)


def test_load_images_skips_and_reports_without_paths_or_names(tmp_path: Path) -> None:
    good = _instance(study_uid="1.1", sop_uid="1.1.1", patient_name="SECRET^NAME")
    _write(tmp_path / "SECRET-NAME" / "good.dcm", good)
    _write(tmp_path / "SECRET-NAME" / "nopix.dcm", _instance(study_uid="1.1", sop_uid="1.1.2", include_pixels=False))
    rgb = _instance(study_uid="1.1", sop_uid="1.1.3")
    rgb.PhotometricInterpretation = "RGB"
    _write(tmp_path / "SECRET-NAME" / "rgb.dcm", rgb)
    index = build_index(tmp_path)

    images = [
        _image("good", "1.1", "1.1.1", evidence=("ev-good",)),
        _image("nopix", "1.1", "1.1.2", evidence=("ev-b", "ev-a")),
        _image("rgb", "1.1", "1.1.3"),
        _image("gone", "1.1", "1.1.404"),
        _image("nosop", "1.1", None),
        _image("badframe", "1.1", "1.1.1", frame=3),
    ]
    kept, skipped = load_images(images, index, size=16)

    assert [im["key"] for im, _ in kept] == ["good"]
    assert kept[0][1].shape == (1, 16, 16)
    reasons = {s.image_key: s.reason for s in skipped}
    assert reasons == {
        "nopix": "no_pixel_data",
        "rgb": "unsupported_photometric:RGB",
        "gone": "file_not_found",
        "nosop": "no_sop_instance_uid",
        "badframe": "frame_index_out_of_range",
    }
    assert next(s for s in skipped if s.image_key == "nopix").evidence_ids == ["ev-a", "ev-b"]
    report = repr([s.as_dict() for s in skipped])
    assert "SECRET" not in report and str(tmp_path) not in report


def test_build_index_refuses_a_missing_root(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError):
        build_index(tmp_path / "missing")
