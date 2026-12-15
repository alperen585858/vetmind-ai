"""Quarantine store + DICOM upload path retention."""

from pathlib import Path

from fastapi.testclient import TestClient

from app.dicom.fixtures import brain_mri_study_files
from app.schemas.enums import Species
from app.storage.quarantine import QuarantineStore


def test_quarantine_store_writes_manifest(tmp_path: Path) -> None:
    store = QuarantineStore(tmp_path / "q")
    refs = store.store_files("ingest-1", [("a.dcm", b"hello"), ("b.dcm", b"world")], content_kinds=["dicom", "dicom"])
    assert len(refs) == 2
    assert (tmp_path / "q" / "ingest-1" / "manifest.json").is_file()
    assert Path(refs[0].absolute_path).read_bytes() == b"hello"


def test_api_upload_retains_quarantine(client: TestClient) -> None:
    files = brain_mri_study_files(2)
    upload = client.post(
        "/api/v1/dicom/upload",
        data={"patient_name": "Quarantine Demo", "species": Species.CANINE.value},
        files=[("files", (name, data, "application/dicom")) for name, data in files],
    )
    assert upload.status_code == 201, upload.text
    body = upload.json()
    assert body["quarantined_file_count"] == 2
    assert body["quarantine_dir"]
    qdir = Path(body["quarantine_dir"])
    assert qdir.is_dir()
    assert (qdir / "manifest.json").is_file()

    confirmed = client.post(
        f"/api/v1/dicom/ingestions/{body['ingest_id']}/confirm",
        json={"accept_suggestion": True, "owner_name": "Demo Owner", "owner_email": "owner@demo.local", "owner_email_consent": True},
    )
    assert confirmed.status_code == 200
    case = confirmed.json()
    assert case["quarantine_dir"]
    assert case["model_input"]["quarantined_instance_count"] == 2
    assert any(f.get("quarantine_relative_path") for s in case["model_input"]["series"] for f in s["frames"])


def test_manifest_holds_no_owner_and_leaves_no_temp_file(tmp_path: Path) -> None:
    import json

    store = QuarantineStore(tmp_path / "q")
    store.store_files("ingest-2", [("a.dcm", b"x")])
    folder = tmp_path / "q" / "ingest-2"
    raw = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    assert "owner_subject" not in raw and "clinic_id" not in raw  # manifest is plain text
    assert not [p for p in folder.iterdir() if p.name.endswith(".tmp")]


def test_list_files_sees_appended_parts(tmp_path: Path) -> None:
    store = QuarantineStore(tmp_path / "q")
    store.store_files("ingest-3", [("a.dcm", b"a")])
    assert len(store.list_files("ingest-3")) == 1  # now cached
    store.store_files("ingest-3", [("b.dcm", b"b")], append=True)
    assert [r.original_filename for r in store.list_files("ingest-3")] == ["a.dcm", "b.dcm"]


def test_damaged_manifest_is_a_clear_error(tmp_path: Path) -> None:
    import pytest

    from app.storage.quarantine import DamagedManifestError

    store = QuarantineStore(tmp_path / "q")
    store.store_files("ingest-4", [("a.dcm", b"a")])
    (tmp_path / "q" / "ingest-4" / "manifest.json").write_text('{"files": [', encoding="utf-8")
    with pytest.raises(DamagedManifestError):
        store.list_files("ingest-4")


def test_reading_a_sidecar_does_not_create_the_ingest_folder(tmp_path: Path) -> None:
    store = QuarantineStore(tmp_path / "q")
    assert store.load_sidecar("ingest-none", "parsed") is None
    assert not (tmp_path / "q" / "ingest-none").exists()


def test_damaged_manifest_is_reported_by_the_api(client: TestClient) -> None:
    from tests.test_phase6_e2e_journey import _demo_upload_confirm_analyze

    cid = _demo_upload_confirm_analyze(client)
    container = client.app.state.container  # type: ignore[attr-defined]
    ingest_id = container.repo.get_case(cid).dicom_ingest_id
    (container.quarantine.root / ingest_id / "manifest.json").write_text('{"files": [', encoding="utf-8")
    res = client.get(f"/api/v1/cases/{cid}/dicom/files")
    assert res.status_code == 503
    assert res.json()["detail"]["code"] == "quarantine_manifest_damaged"
