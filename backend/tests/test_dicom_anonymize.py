"""P0.5 — DICOM identity scrub."""

from __future__ import annotations

from io import BytesIO
from pathlib import Path

from pydicom import dcmread

from app.dicom.anonymize import scrub_dicom_bytes
from app.dicom.fixtures import brain_mri_study_files
from app.storage.quarantine import QuarantineStore


def test_scrub_clears_patient_name() -> None:
    _name, data = brain_mri_study_files(1)[0]
    ds0 = dcmread(BytesIO(data))
    assert str(ds0.PatientName)
    scrubbed = scrub_dicom_bytes(data)
    ds = dcmread(BytesIO(scrubbed))
    assert str(ds.PatientName) in {"ANONYMIZED", ""}
    assert str(ds.PatientID) == "ANON"


def test_quarantine_scrub_on_store(tmp_path: Path) -> None:
    store = QuarantineStore(tmp_path / "q", scrub_identity=True)
    files = brain_mri_study_files(1)
    refs = store.store_files("dicom-anon", files, content_kinds=["dicom"])
    _n, data = store.read_file(refs[0].relative_path)
    ds = dcmread(BytesIO(data))
    assert str(ds.PatientName) in {"ANONYMIZED", ""}


# ── Complete scrub (owner tags, nested sequences, private tags) and fail-closed storage ──

import pytest  # noqa: E402
from pydicom.dataset import Dataset  # noqa: E402
from pydicom.sequence import Sequence  # noqa: E402


def _with_identity(data: bytes) -> bytes:
    ds = dcmread(BytesIO(data))
    ds.ResponsiblePerson = "Elif Kaya"  # veterinary: the owner
    ds.ResponsibleOrganization = "Kaya Çiftliği"
    ds.AccessionNumber = "ACC-99812"
    ds.NameOfPhysiciansReadingStudy = "Dr Okuyan"
    ds.RequestingPhysician = "Dr Isteyen"
    ds.ImageComments = "Sahibi Elif Kaya, tel 0532 111 22 33"
    item = Dataset()
    item.PatientName = "Elif Kaya"
    item.ReferringPhysicianName = "Dr Gonderen"
    ds.ReferencedPatientSequence = Sequence([item])
    block = ds.private_block(0x0011, "VENDOR X", create=True)
    block.add_new(0x01, "LO", "Elif Kaya 0532 111 22 33")
    buf = BytesIO()
    ds.save_as(buf, enforce_file_format=True)
    return buf.getvalue()


def test_scrub_removes_owner_tags_nested_identity_and_private_tags() -> None:
    _name, data = brain_mri_study_files(1)[0]
    scrubbed = dcmread(BytesIO(scrub_dicom_bytes(_with_identity(data))))
    for tag in ("ResponsiblePerson", "ResponsibleOrganization", "AccessionNumber",
                "NameOfPhysiciansReadingStudy", "RequestingPhysician", "ImageComments"):
        assert tag not in scrubbed, tag
    for item in scrubbed.get("ReferencedPatientSequence", []):
        assert "Elif" not in str(item.get("PatientName", ""))
        assert "ReferringPhysicianName" not in item
    assert not any(el.tag.is_private for el in scrubbed.iterall())
    # What the study needs is kept: UIDs, dates, the series description and the pixels.
    original = dcmread(BytesIO(data))
    assert scrubbed.StudyInstanceUID == original.StudyInstanceUID
    assert scrubbed.SOPInstanceUID == original.SOPInstanceUID
    assert scrubbed.get("SeriesDescription") == original.get("SeriesDescription")
    assert scrubbed.PixelData == original.PixelData


def test_scrub_handles_a_dataset_without_the_part10_preamble() -> None:
    _name, data = brain_mri_study_files(1)[0]
    from pydicom.dataset import FileMetaDataset

    ds = dcmread(BytesIO(_with_identity(data)))
    ds.file_meta = FileMetaDataset()  # a bare dataset: no preamble, no file meta
    ds.preamble = None
    raw = BytesIO()
    ds.save_as(raw, enforce_file_format=False, implicit_vr=True, little_endian=True)
    bare = raw.getvalue()
    assert bare[128:132] != b"DICM"
    out = scrub_dicom_bytes(bare, strict=True)
    assert b"Elif Kaya" not in out


def test_scrub_keeps_a_part10_file_whose_file_meta_lacks_the_sop_class() -> None:
    # Some devices (and the browser's synthetic upload) write a preamble but an incomplete
    # file meta: the scrub must still store it, not refuse the whole upload.
    _name, data = brain_mri_study_files(1)[0]
    ds = dcmread(BytesIO(_with_identity(data)))
    del ds.file_meta.MediaStorageSOPClassUID
    del ds.SOPClassUID
    raw = BytesIO()
    ds.save_as(raw, enforce_file_format=False)
    partial = raw.getvalue()
    assert partial[128:132] == b"DICM"
    out = scrub_dicom_bytes(partial, strict=True)
    assert out[128:132] == b"DICM"
    assert b"Elif Kaya" not in out
    assert dcmread(BytesIO(out)).SOPInstanceUID == ds.SOPInstanceUID


def test_scrub_removes_station_names_from_the_file_meta() -> None:
    # The file meta (group 0002) can name the sending station or site; it is written
    # before the dataset, so the dataset scrub alone never reaches it.
    _name, data = brain_mri_study_files(1)[0]
    ds = dcmread(BytesIO(data))
    ds.file_meta.SourceApplicationEntityTitle = "PATI_KLINIK_MR"
    ds.file_meta.SendingApplicationEntityTitle = "PATI_KLINIK_PACS"
    ds.file_meta.ReceivingApplicationEntityTitle = "PATI_KLINIK_RX"
    ds.file_meta.PrivateInformationCreatorUID = "1.2.3.4"
    ds.file_meta.PrivateInformation = b"PATI KLINIK"
    raw = BytesIO()
    ds.save_as(raw, enforce_file_format=True)
    out = scrub_dicom_bytes(raw.getvalue(), strict=True)
    assert b"PATI" not in out
    meta = dcmread(BytesIO(out)).file_meta
    assert meta.MediaStorageSOPInstanceUID == ds.file_meta.MediaStorageSOPInstanceUID
    assert meta.TransferSyntaxUID == ds.file_meta.TransferSyntaxUID


def test_strict_scrub_refuses_what_it_cannot_scrub() -> None:
    from app.dicom.anonymize import ScrubError

    with pytest.raises(ScrubError):
        scrub_dicom_bytes(b"not a dicom file at all" * 20, strict=True)


def test_quarantine_never_stores_an_unscrubbable_dicom_when_scrub_is_on(tmp_path: Path) -> None:
    store = QuarantineStore(tmp_path / "q", scrub_identity=True)
    with pytest.raises(ValueError):
        store.store_files("dicom-bad", [("x.dcm", b"Elif Kaya " * 50)], content_kinds=["dicom"])
    assert not any((tmp_path / "q").rglob("x*"))


def test_quarantine_scrub_removes_the_owner(tmp_path: Path) -> None:
    store = QuarantineStore(tmp_path / "q", scrub_identity=True)
    _n, data = brain_mri_study_files(1)[0]
    refs = store.store_files("dicom-owner", [("img", _with_identity(data))], content_kinds=["dicom"])
    _n, stored = store.read_file(refs[0].relative_path)
    assert b"Elif Kaya" not in stored


def test_upload_with_scrub_keeps_no_raw_identity_in_the_header_cache(tmp_path: Path) -> None:
    import json as _json

    from fastapi.testclient import TestClient

    from app.container import AppContainer
    from app.main import create_app
    from app.services.repository import InMemoryCaseRepository
    from app.settings import Settings

    container = AppContainer(repo=InMemoryCaseRepository(), settings=Settings(
        storage_backend="memory", sqlite_path=tmp_path / "u", quarantine_root=tmp_path / "q",
        analyze_gate_path=tmp_path / "g", dicom_identity_scrub=True))
    client = TestClient(create_app(container))
    files = [(n, _with_identity(d)) for n, d in brain_mri_study_files(2)]
    up = client.post("/api/v1/dicom/upload", data={"patient_name": "Sentetik", "species": "canine"},
                     files=[("files", (n, d, "application/dicom")) for n, d in files])
    assert up.status_code == 201, up.text
    rows = container.quarantine.load_sidecar(up.json()["ingest_id"], "parsed_headers")
    assert rows and "Elif" not in _json.dumps(rows, ensure_ascii=False)
    original_name = str(dcmread(BytesIO(files[0][1])).PatientName)
    assert original_name and original_name not in _json.dumps(rows, ensure_ascii=False)


def _without_media_storage_meta(data: bytes) -> bytes:
    """Part-10 file whose file meta has only the transfer syntax (as some devices and the e2e
    fixture write it): no MediaStorageSOPClassUID / MediaStorageSOPInstanceUID."""
    ds = dcmread(BytesIO(data))
    for tag in ("MediaStorageSOPClassUID", "MediaStorageSOPInstanceUID"):
        if tag in ds.file_meta:
            delattr(ds.file_meta, tag)
    buf = BytesIO()
    ds.save_as(buf, enforce_file_format=False)
    out = buf.getvalue()
    assert out[128:132] == b"DICM"
    return out


def test_upload_of_a_file_without_media_storage_meta_is_accepted(tmp_path: Path) -> None:
    from fastapi.testclient import TestClient

    from app.container import AppContainer
    from app.main import create_app
    from app.services.repository import InMemoryCaseRepository
    from app.settings import Settings

    container = AppContainer(repo=InMemoryCaseRepository(), settings=Settings(
        storage_backend="memory", sqlite_path=tmp_path / "u", quarantine_root=tmp_path / "q",
        analyze_gate_path=tmp_path / "g", dicom_identity_scrub=True))
    client = TestClient(create_app(container), raise_server_exceptions=False)
    name, data = brain_mri_study_files(1)[0]
    up = client.post("/api/v1/dicom/upload", data={"patient_name": "Sentetik", "species": "canine"},
                     files=[("files", ("IM0001.dcm", _without_media_storage_meta(data), "application/dicom"))])
    assert up.status_code == 201, up.text


def test_an_unscrubbable_upload_is_a_clear_client_error_not_a_500(tmp_path: Path) -> None:
    from fastapi.testclient import TestClient

    from app.container import AppContainer
    from app.main import create_app
    from app.services.repository import InMemoryCaseRepository
    from app.settings import Settings

    container = AppContainer(repo=InMemoryCaseRepository(), settings=Settings(
        storage_backend="memory", sqlite_path=tmp_path / "u", quarantine_root=tmp_path / "q",
        analyze_gate_path=tmp_path / "g", dicom_identity_scrub=True))
    client = TestClient(create_app(container), raise_server_exceptions=False)
    import app.dicom.anonymize as anonymize

    def cannot_scrub(*_a, **_k):
        raise anonymize.ScrubError("synthetic failure")

    _n, data = brain_mri_study_files(1)[0]
    original = anonymize.scrub_dicom_bytes
    anonymize.scrub_dicom_bytes = cannot_scrub
    try:
        up = client.post("/api/v1/dicom/upload", data={"patient_name": "Sentetik", "species": "canine"},
                         files=[("files", ("IM0001.dcm", data, "application/dicom"))])
    finally:
        anonymize.scrub_dicom_bytes = original
    assert up.status_code == 422, (up.status_code, up.text)
    assert up.json()["detail"]["code"] == "dicom_not_deidentifiable"
    assert not any((tmp_path / "q").rglob("IM0001*"))
