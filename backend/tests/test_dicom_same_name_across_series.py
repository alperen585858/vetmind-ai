"""#204: two series may both hold IM000001.dcm; each SOP must keep its own quarantined bytes."""

from __future__ import annotations

import io
from pathlib import Path

import pydicom

from app.dicom.fixtures import brain_mri_multisequence_files
from app.schemas.enums import Species
from app.services.dicom_service import DicomService
from app.services.repository import InMemoryCaseRepository
from app.storage.quarantine import QuarantineStore


def test_same_file_name_in_two_series_maps_each_sop_to_its_own_file(tmp_path: Path) -> None:
    files = brain_mri_multisequence_files(t2_instances=2, flair_instances=2)
    # Per-series numbering, as scanners export: both series use IM000001.dcm, IM000002.dcm.
    seen: dict[str, int] = {}
    renamed = []
    for _name, data in files:
        series = pydicom.dcmread(io.BytesIO(data), stop_before_pixels=True).SeriesInstanceUID
        seen[series] = seen.get(series, 0) + 1
        renamed.append((f"IM{seen[series]:06d}.dcm", data))
    assert len({n for n, _ in renamed}) == 2  # names repeat across the two series

    quarantine = QuarantineStore(tmp_path)
    service = DicomService(InMemoryCaseRepository(), quarantine)
    resp = service.upload(files=renamed, patient_name="Test", species=Species.CANINE)
    assert resp.study is not None and resp.study.instance_count == 4

    paths = set()
    for series in resp.study.series:
        for inst in series.instances:
            assert inst.quarantine_relative_path, inst.filename
            _name, data = quarantine.read_file(inst.quarantine_relative_path)
            stored = pydicom.dcmread(io.BytesIO(data), stop_before_pixels=True)
            assert stored.SOPInstanceUID == inst.sop_instance_uid
            assert stored.SeriesInstanceUID == series.series_instance_uid
            paths.add(inst.quarantine_relative_path)
    assert len(paths) == 4
