"""#357: a damaged upload manifest does not stop the report PDF, and is logged as an error."""

import logging
from pathlib import Path

import pytest

from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, Modality, Species
from app.services.pdf_report import collect_report_image_pngs
from app.storage.quarantine import QuarantineStore


def test_pdf_images_skip_a_damaged_upload_and_log_it_as_an_error(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    store = QuarantineStore(tmp_path / "q")
    store.store_files("dicom-broken", [("a.dcm", b"a")])
    (tmp_path / "q" / "dicom-broken" / "manifest.json").write_text('{"files": [', encoding="utf-8")
    case = CaseRecord(
        case_id="case-pdf-broken",
        patient_name="Demo",
        species=Species.CANINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
        dicom_ingest_id="dicom-broken",
    )
    with caplog.at_level(logging.WARNING, logger="app.services.pdf_report"):
        assert collect_report_image_pngs(case, store) == []
    errors = [r for r in caplog.records if r.levelno >= logging.ERROR]
    assert errors and "dicom-broken" in errors[0].getMessage()
    assert "Demo" not in errors[0].getMessage()
