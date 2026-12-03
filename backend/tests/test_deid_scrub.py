"""De-identified copy of a delivery: identity + private tags gone, originals untouched."""

from __future__ import annotations

import json
from io import BytesIO
from pathlib import Path
from typing import Any

import pytest
from pydicom import dcmread
from pydicom.dataset import Dataset, FileDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid

from app.evaluation.deid_check import check_tree
from app.evaluation.deid_scrub import CODE_MAP_NAME, age_from_dates, scrub_tree


def _dicom(**tags: Any) -> bytes:
    meta = Dataset()
    meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.1.1.4"
    meta.MediaStorageSOPInstanceUID = generate_uid()
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds = FileDataset("x", {}, file_meta=meta, preamble=b"\x00" * 128)
    ds.SOPClassUID = meta.MediaStorageSOPClassUID
    ds.SOPInstanceUID = meta.MediaStorageSOPInstanceUID
    ds.Modality = "MR"
    ds.SpecificCharacterSet = "ISO_IR 192"
    for k, v in tags.items():
        setattr(ds, k, v)
    ds.private_block(0x0009, "ACME VENDOR", create=True).add_new(0x01, "LO", "Ayşe Yılmaz")
    buf = BytesIO()
    ds.save_as(buf, enforce_file_format=True)
    return buf.getvalue()


def _delivery(root: Path) -> Path:
    src = root / "teslim"
    (src / "Karabas_Cranial" / "series1").mkdir(parents=True)
    (src / "Karabas_Cranial" / "series1" / "IM1.dcm").write_bytes(
        _dicom(
            PatientName="KARABAS^YILMAZ",
            PatientID="12345678901",
            PatientBirthDate="20200310",
            StudyDate="20261128",
            InstitutionName="Klinik",
            AccessionNumber="ACC1",
            DeviceSerialNumber="999",
            ResponsiblePerson="Ayşe Yılmaz",
            SeriesDescription="t2_tse_sag",
        )
    )
    (src / "Karabas_Cranial" / "rapor.pdf").write_bytes(b"%PDF-1.4 owner name inside")
    (src / "Pamuk_Spine").mkdir()
    (src / "Pamuk_Spine" / "IM1").write_bytes(_dicom(PatientName="PAMUK", PatientAge="003Y"))
    return src


def test_scrubbed_copy_checks_clean_and_keeps_clinical_fields(tmp_path: Path) -> None:
    src = _delivery(tmp_path)
    before = (src / "Karabas_Cranial" / "series1" / "IM1.dcm").read_bytes()
    assert check_tree(src)  # the delivery itself is flagged

    summary = scrub_tree(src, tmp_path / "anon")

    assert summary.cases == {"vaka_01": 1, "vaka_02": 1}
    assert summary.skipped == [str(Path("Karabas_Cranial") / "rapor.pdf")]
    assert check_tree(tmp_path / "anon") == []
    ds = dcmread(tmp_path / "anon" / "vaka_01" / "series1" / "IM1.dcm")
    assert str(ds.PatientName) == "ANON" and ds.PatientID == "ANON"
    assert "PatientBirthDate" not in ds and "ResponsiblePerson" not in ds
    assert not any(el.tag.is_private for el in ds)
    assert ds.PatientAge == "006Y"  # computed before the birth date was removed
    assert ds.SeriesDescription == "t2_tse_sag"
    assert ds.PatientIdentityRemoved == "YES"
    assert dcmread(tmp_path / "anon" / "vaka_02" / "IM1").PatientAge == "003Y"
    # Originals untouched; the code map stays with them, not in the copy.
    assert (src / "Karabas_Cranial" / "series1" / "IM1.dcm").read_bytes() == before
    mapping = json.loads((src / CODE_MAP_NAME).read_text(encoding="utf-8"))
    assert mapping == {"vaka_01": "Karabas_Cranial", "vaka_02": "Pamuk_Spine"}
    assert not list((tmp_path / "anon").rglob(CODE_MAP_NAME))


def test_refuses_non_empty_target_or_target_inside_delivery(tmp_path: Path) -> None:
    src = _delivery(tmp_path)
    (tmp_path / "busy").mkdir()
    (tmp_path / "busy" / "x").write_text("x")
    with pytest.raises(FileExistsError):
        scrub_tree(src, tmp_path / "busy")
    with pytest.raises(ValueError):
        scrub_tree(src, src / "anon")


def test_age_under_two_years_is_in_months() -> None:
    ds = Dataset()
    ds.PatientBirthDate = "20250901"
    ds.StudyDate = "20261128"
    assert age_from_dates(ds) == "014M"
    ds.PatientAge = "001Y"
    assert age_from_dates(ds) is None  # a stated age wins
