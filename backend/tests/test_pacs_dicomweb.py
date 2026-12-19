"""PACS connection: DICOMweb STOW-RS receive, inbox, study merging, keys."""

from __future__ import annotations

import base64
import io

import pydicom
import pytest
from fastapi.testclient import TestClient

from app.dicom.fixtures import brain_mri_study_files
from app.integrations.pacs import (
    PacsAuthError,
    PacsTokenService,
    StowFormatError,
    _pet_name,
    _species,
    parse_stow_body,
    token_from_headers,
)
from app.schemas.enums import Species
from app.services.app_settings_store import InMemoryAppSettingsStore

BOUNDARY = "vetmind-test-boundary"


def _stow_body(instances: list[bytes]) -> bytes:
    out = b"preamble ignored\r\n"
    for data in instances:
        out += f"--{BOUNDARY}\r\nContent-Type: application/dicom\r\n\r\n".encode() + data + b"\r\n"
    return out + f"--{BOUNDARY}--\r\n".encode()


def _headers(token: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {token}",
        "Content-Type": f'multipart/related; type="application/dicom"; boundary={BOUNDARY}',
        "Accept": "application/dicom+json",
    }


def _vet_named(data: bytes, patient: str = "YILMAZ^PAX", species: str = "Canine") -> bytes:
    ds = pydicom.dcmread(io.BytesIO(data), force=True)
    ds.PatientName = patient
    ds.PatientSpeciesDescription = species
    ds.PatientBreedDescription = "Beagle"
    buf = io.BytesIO()
    ds.save_as(buf, enforce_file_format=True)
    return buf.getvalue()


@pytest.fixture
def token(client: TestClient) -> str:
    res = client.post("/api/v1/pacs/connection/token")
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["configured"] is True and body["token"].startswith("vmp.")
    assert body["stow_url"].endswith("/api/v1/dicomweb")
    return body["token"]


# ------------------------------------------------------------------------ unit


def test_multipart_parser_reads_dicom_parts_and_rejects_other_types() -> None:
    body = _stow_body([b"DICM-one", b"DICM-two\r\nwith newline"])
    ct = f'multipart/related; type="application/dicom"; boundary="{BOUNDARY}"'
    assert parse_stow_body(ct, body) == [b"DICM-one", b"DICM-two\r\nwith newline"]
    with pytest.raises(StowFormatError):
        parse_stow_body("application/json", body)
    with pytest.raises(StowFormatError):
        parse_stow_body(f'multipart/related; type="application/dicom+json"; boundary={BOUNDARY}', body)
    with pytest.raises(StowFormatError):
        parse_stow_body(f"multipart/related; boundary={BOUNDARY}", b"--" + BOUNDARY.encode() + b"--")


def test_tokens_verify_rotate_and_revoke() -> None:
    svc = PacsTokenService(InMemoryAppSettingsStore())
    first = svc.create("clinic-a", actor="owner@a")
    assert svc.verify(first) == "clinic-a"
    assert svc.status("clinic-a")["last_used_at"] is not None
    second = svc.create("clinic-a", actor="owner@a")
    with pytest.raises(PacsAuthError):
        svc.verify(first)  # replaced
    assert svc.verify(second) == "clinic-a"
    svc.revoke("clinic-a", actor="owner@a")
    with pytest.raises(PacsAuthError):
        svc.verify(second)
    default = svc.create(None, actor="admin")
    assert svc.verify(default) is None
    for bad in (None, "", "vmp.x", "vmp.!!!.y", "other.abc.def"):
        with pytest.raises(PacsAuthError):
            svc.verify(bad)
    # A key for one clinic cannot be re-labelled as another clinic's.
    forged = "vmp." + second.split(".")[1].replace("Y2xpbmljLWE", "Y2xpbmljLWI") + "." + second.split(".")[2]
    with pytest.raises(PacsAuthError):
        svc.verify(forged)


def test_basic_auth_password_is_the_key() -> None:
    raw = base64.b64encode(b"orthanc:vmp.abc.def").decode()
    assert token_from_headers(f"Basic {raw}") == "vmp.abc.def"
    assert token_from_headers("Bearer vmp.x.y") == "vmp.x.y"
    assert token_from_headers("Digest abc") is None


def test_patient_name_and_species_from_vet_dicom() -> None:
    assert _pet_name("YILMAZ^PAX") == "Pax"
    assert _pet_name("BONCUK") == "Boncuk"
    assert _species("Canine") == Species.CANINE
    assert _species("Felis catus") == Species.FELINE
    assert _species("Equine") == Species.OTHER


# ------------------------------------------------------------------- endpoints


def test_stow_requires_a_valid_key(client: TestClient) -> None:
    files = brain_mri_study_files(1)
    body = _stow_body([files[0][1]])
    res = client.post("/api/v1/dicomweb/studies", content=body, headers=_headers("vmp.bm9wZQ.wrong"))
    assert res.status_code == 401
    no_auth = {k: v for k, v in _headers("x").items() if k != "Authorization"}
    assert client.post("/api/v1/dicomweb/studies", content=body, headers=no_auth).status_code == 401


def test_stow_lands_in_inbox_and_merges_later_parts(client: TestClient, token: str) -> None:
    files = [_vet_named(data) for _, data in brain_mri_study_files(4)]

    first = client.post("/api/v1/dicomweb/studies", content=_stow_body(files[:2]), headers=_headers(token))
    assert first.status_code == 200, first.text
    assert first.headers["content-type"].startswith("application/dicom+json")
    assert len(first.json()["00081199"]["Value"]) == 2

    inbox = client.get("/api/v1/pacs/inbox").json()
    assert len(inbox) == 1
    item = inbox[0]
    assert (item["patient_name"], item["species"], item["breed"]) == ("Pax", "canine", "Beagle")
    assert item["instance_count"] == 2 and item["received_parts"] == 1
    assert item["modality"] == "MR"

    # Second request: two new instances plus one already received (PACS retry).
    second = client.post("/api/v1/dicomweb/studies", content=_stow_body(files[1:]), headers=_headers(token))
    assert second.status_code == 200, second.text
    inbox = client.get("/api/v1/pacs/inbox").json()
    assert len(inbox) == 1 and inbox[0]["ingest_id"] == item["ingest_id"]
    assert inbox[0]["instance_count"] == 4 and inbox[0]["received_parts"] == 2

    record = client.get(f"/api/v1/dicom/ingestions/{item['ingest_id']}").json()
    assert record["source"] == "pacs" and len(record["quarantined_files"]) == 4


def test_confirmed_or_dismissed_studies_leave_the_inbox(client: TestClient, token: str) -> None:
    a = [_vet_named(d) for _, d in brain_mri_study_files(2)]
    b = [_vet_named(d, patient="KAYA^BONCUK", species="Feline") for _, d in brain_mri_study_files(2)]
    client.post("/api/v1/dicomweb/studies", content=_stow_body(a), headers=_headers(token))
    client.post("/api/v1/dicomweb/studies", content=_stow_body(b), headers=_headers(token))
    inbox = client.get("/api/v1/pacs/inbox").json()
    assert {i["patient_name"] for i in inbox} == {"Pax", "Boncuk"}

    pax = next(i for i in inbox if i["patient_name"] == "Pax")
    confirmed = client.post(
        f"/api/v1/dicom/ingestions/{pax['ingest_id']}/confirm",
        json={
            "accept_suggestion": True,
            "owner_name": "Demo Owner",
            "owner_email": "owner@demo.local",
            "owner_email_consent": True,
        },
    )
    assert confirmed.status_code == 200, confirmed.text
    boncuk = next(i for i in inbox if i["patient_name"] == "Boncuk")
    assert client.post(f"/api/v1/pacs/inbox/{boncuk['ingest_id']}/dismiss").status_code == 204
    assert client.get("/api/v1/pacs/inbox").json() == []


def test_browser_uploads_are_not_in_the_inbox(client: TestClient) -> None:
    res = client.post("/api/v1/dicom/demo/brain_mri", data={"patient_name": "Pax", "species": "canine"})
    assert res.status_code == 201
    assert client.get("/api/v1/pacs/inbox").json() == []


def test_non_dicom_part_is_reported_failed(client: TestClient, token: str) -> None:
    res = client.post("/api/v1/dicomweb/studies", content=_stow_body([b"not a dicom file"]), headers=_headers(token))
    assert res.status_code == 409
    assert "00081198" in res.json()


def test_connection_status_and_revoke(client: TestClient, token: str) -> None:
    status = client.get("/api/v1/pacs/connection").json()
    assert status["configured"] is True and status["token"] is None and status["key_hint"] == token[-4:]
    assert client.delete("/api/v1/pacs/connection/token").json()["configured"] is False
    body = _stow_body([brain_mri_study_files(1)[0][1]])
    assert client.post("/api/v1/dicomweb/studies", content=body, headers=_headers(token)).status_code == 401


def test_clinic_vet_cannot_replace_the_clinic_key() -> None:
    from app.api.pacs import require_key_manager
    from app.auth.principal import AuthPrincipal

    with pytest.raises(Exception) as exc:
        require_key_manager(AuthPrincipal(subject="vet@a", role="vet", via="jwt", clinic_id="clinic-a"))
    assert getattr(exc.value, "status_code", None) == 403
    owner = AuthPrincipal(subject="owner@a", role="clinic_owner", via="jwt", clinic_id="clinic-a")
    assert require_key_manager(owner) is owner
    solo = AuthPrincipal(subject="vet@solo", role="vet", via="jwt", clinic_id=None)
    assert require_key_manager(solo) is solo


def test_vets_see_connection_status_and_last_send(client: TestClient) -> None:
    assert client.get("/api/v1/pacs/status").json() == {"configured": False, "last_used_at": None}
    token = client.post("/api/v1/pacs/connection/token").json()["token"]
    body = _stow_body([_vet_named(brain_mri_study_files(1)[0][1])])
    assert client.post("/api/v1/dicomweb/studies", content=body, headers=_headers(token)).status_code == 200
    status = client.get("/api/v1/pacs/status").json()
    assert status["configured"] is True and status["last_used_at"]
    assert "token" not in status and "key_hint" not in status


# ---------------------------------------------------------------- merge safety / scope


def _pending(container) -> list:
    return [r for r in container.repo.list_ingestions(limit=500) if r.source == "pacs" and not r.dismissed]


def _receive(container, instances: list[bytes], scope: str | None = None, **limits):
    from app.integrations.pacs import receive_instances

    return receive_instances(
        instances=instances,
        clinic_id=scope,
        dicom_service=container.dicom,
        repo=container.repo,
        quarantine=container.quarantine,
        **limits,
    )


def test_parallel_parts_of_one_study_end_in_one_complete_entry(container) -> None:
    from concurrent.futures import ThreadPoolExecutor

    files = [_vet_named(d) for _, d in brain_mri_study_files(6)]
    parts = [files[0:2], files[2:4], files[4:6]]
    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(lambda p: _receive(container, p), parts))
    pending = _pending(container)
    assert len(pending) == 1
    assert pending[0].study.instance_count == 6 and pending[0].received_parts == 3


def test_part_that_would_exceed_the_study_limit_keeps_what_was_received(container) -> None:
    files = [_vet_named(d) for _, d in brain_mri_study_files(4)]
    _receive(container, files[:3], max_files=3)
    result = _receive(container, files[3:], max_files=3)
    assert result.status_code() == 409 and not result.stored
    (entry,) = _pending(container)
    assert entry.study.instance_count == 3 and entry.received_parts == 1
    assert len(entry.quarantined_files) == 3


def test_failed_merge_keeps_the_entry_and_a_retry_completes_it(container, monkeypatch: pytest.MonkeyPatch) -> None:
    files = [_vet_named(d) for _, d in brain_mri_study_files(4)]
    _receive(container, files[:2])
    real_save = container.repo.save_ingestion
    calls = {"n": 0}

    def failing_save(record):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("database unavailable")  # after the new files were written
        return real_save(record)

    monkeypatch.setattr(container.repo, "save_ingestion", failing_save)
    with pytest.raises(RuntimeError):
        _receive(container, files[2:])
    (entry,) = _pending(container)
    assert entry.study.instance_count == 2 and entry.received_parts == 1
    for ref in entry.quarantined_files:
        container.quarantine.read_file(ref.relative_path)

    _receive(container, files[2:])  # the PACS retries the part
    (entry,) = _pending(container)
    assert entry.study.instance_count == 4 and entry.received_parts == 2
    paths = [i.quarantine_relative_path for s in entry.study.series for i in s.instances]
    assert len(set(paths)) == 4 and all(paths)


def test_later_parts_only_process_their_own_files(container, monkeypatch: pytest.MonkeyPatch) -> None:
    import app.services.dicom_service as svc_module

    files = [_vet_named(d) for _, d in brain_mri_study_files(6)]
    _receive(container, files[:2])
    parsed_sizes: list[int] = []
    real_parse = svc_module.parse_dicom_bytes
    monkeypatch.setattr(
        svc_module, "parse_dicom_bytes", lambda data, name: parsed_sizes.append(1) or real_parse(data, name)
    )
    real_store = container.quarantine.store_files
    stored_counts: list[int] = []

    def counting_store(ingest_id, files, **kw):
        stored_counts.append(len(files))
        return real_store(ingest_id, files, **kw)

    monkeypatch.setattr(container.quarantine, "store_files", counting_store)
    _receive(container, files[2:4])
    _receive(container, files[4:6])
    assert stored_counts == [2, 2] and len(parsed_sizes) == 4  # never the earlier files again
    (entry,) = _pending(container)
    assert entry.study.instance_count == 6 and len(entry.quarantined_files) == 6
    by_uid = {i.sop_instance_uid: i.quarantine_relative_path for s in entry.study.series for i in s.instances}
    for data in files:
        uid = str(pydicom.dcmread(io.BytesIO(data), stop_before_pixels=True).SOPInstanceUID)
        _, stored = container.quarantine.read_file(by_uid[uid])
        assert pydicom.dcmread(io.BytesIO(stored), stop_before_pixels=True).SOPInstanceUID == uid


def test_clinicless_vet_gets_a_key_and_inbox_of_their_own() -> None:
    from app.auth.principal import AuthPrincipal
    from app.integrations.pacs import pacs_scope

    solo = AuthPrincipal(subject="vet@solo", role="vet", via="jwt", clinic_id=None)
    other = AuthPrincipal(subject="vet@other", role="vet", via="jwt", clinic_id=None)
    admin = AuthPrincipal(subject="admin@x", role="admin", via="jwt", clinic_id=None)
    clinic_vet = AuthPrincipal(subject="vet@a", role="vet", via="jwt", clinic_id="clinic-a")
    assert pacs_scope(solo, isolation=True) == "user:vet@solo"
    assert pacs_scope(other, isolation=True) != pacs_scope(solo, isolation=True)
    assert pacs_scope(clinic_vet, isolation=True) == "clinic-a"
    assert pacs_scope(admin, isolation=True) is None
    assert pacs_scope(solo, isolation=False) is None

    svc = PacsTokenService(InMemoryAppSettingsStore())
    mine = svc.create(pacs_scope(solo, isolation=True), actor="vet@solo")
    theirs = svc.create(pacs_scope(other, isolation=True), actor="vet@other")
    assert svc.verify(mine) == "user:vet@solo"  # the other vet's key did not replace it
    assert svc.verify(theirs) == "user:vet@other"


def test_user_scoped_study_belongs_to_that_vet_only(container) -> None:
    from app.auth.principal import AuthPrincipal
    from app.auth.tenancy import can_access_owned

    files = [_vet_named(d) for _, d in brain_mri_study_files(3)]
    _receive(container, files[:2], scope="user:vet@solo")
    (entry,) = _pending(container)
    assert entry.owner_subject == "vet@solo" and entry.clinic_id is None
    solo = AuthPrincipal(subject="vet@solo", role="vet", via="jwt", clinic_id=None)
    other = AuthPrincipal(subject="vet@other", role="vet", via="jwt", clinic_id=None)
    assert can_access_owned(solo, entry, isolation=True)
    assert not can_access_owned(other, entry, isolation=True)
    # A second part merges into the same vet's entry, not a clinic-less shared one.
    _receive(container, files[2:], scope="user:vet@solo")
    assert len(_pending(container)) == 1


def test_late_parts_of_a_confirmed_study_point_to_its_case(client: TestClient, token: str) -> None:
    files = [_vet_named(d) for _, d in brain_mri_study_files(3)]
    client.post("/api/v1/dicomweb/studies", content=_stow_body(files[:2]), headers=_headers(token))
    (item,) = client.get("/api/v1/pacs/inbox").json()
    assert item["related_case_id"] is None
    confirmed = client.post(
        f"/api/v1/dicom/ingestions/{item['ingest_id']}/confirm",
        json={"accept_suggestion": True, "owner_name": "Demo Owner", "owner_email": "owner@demo.local",
              "owner_email_consent": True},
    )
    assert confirmed.status_code == 200, confirmed.text
    case_id = confirmed.json()["case_id"]

    late = client.post("/api/v1/dicomweb/studies", content=_stow_body(files[2:]), headers=_headers(token))
    assert late.status_code == 200, late.text
    (new_item,) = client.get("/api/v1/pacs/inbox").json()
    assert new_item["ingest_id"] != item["ingest_id"] and new_item["related_case_id"] == case_id


def test_every_late_part_keeps_pointing_to_the_case(container) -> None:
    files = [_vet_named(d) for _, d in brain_mri_study_files(4)]
    _receive(container, files[:2])
    (entry,) = _pending(container)
    case = _confirm(container, entry.ingest_id)
    for count, part in enumerate((files[2:3], files[3:]), start=1):
        _receive(container, part)
        (late,) = [r for r in _pending(container) if not r.accepted]
        assert late.received_parts == count and late.related_case_id == case.case_id


# ------------------------------------------------------- a part and the vet at the same moment


def _meanwhile(monkeypatch: pytest.MonkeyPatch, target, name: str, action):
    """Run ``action`` in another thread in the middle of the first ``target.name`` call.

    It gets time to finish there. When it has to wait for the running request instead, it
    finishes afterwards. The returned function waits for it and gives its result.
    """
    from concurrent.futures import Future, ThreadPoolExecutor, wait

    pool = ThreadPoolExecutor(1)
    started: list[Future] = []
    real = getattr(target, name)

    def patched(*args, **kwargs):
        if not started:
            started.append(pool.submit(action))
            wait(started, timeout=1)
        return real(*args, **kwargs)

    monkeypatch.setattr(target, name, patched)

    def result():
        assert started, f"{name} was never called"
        try:
            return started[0].result(timeout=10)
        finally:
            pool.shutdown()

    return result


def _confirm(container, ingest_id: str):
    from app.schemas.dicom import ConfirmClassificationRequest

    return container.dicom.confirm(ingest_id, ConfirmClassificationRequest(accept_suggestion=True))


def _held_files(container) -> int:
    return sum(len(r.quarantined_files) for r in container.repo.list_ingestions(limit=500))


def test_a_part_arriving_while_the_vet_confirms_is_not_lost(container, monkeypatch: pytest.MonkeyPatch) -> None:
    files = [_vet_named(d) for _, d in brain_mri_study_files(3)]
    _receive(container, files[:2])
    (entry,) = _pending(container)
    late = _meanwhile(monkeypatch, container.repo, "save_case", lambda: _receive(container, files[2:]))
    case = _confirm(container, entry.ingest_id)
    assert late().stored  # the PACS was told the image is safe, so it has to be somewhere
    assert _held_files(container) == 3
    (waiting,) = [r for r in _pending(container) if not r.accepted]
    assert waiting.related_case_id == case.case_id


def test_a_confirmation_during_a_part_is_kept_and_has_every_image(container, monkeypatch: pytest.MonkeyPatch) -> None:
    files = [_vet_named(d) for _, d in brain_mri_study_files(3)]
    _receive(container, files[:2])
    (entry,) = _pending(container)
    confirmed = _meanwhile(
        monkeypatch, container.quarantine, "store_files", lambda: _confirm(container, entry.ingest_id)
    )
    _receive(container, files[2:])
    case = confirmed()
    record = container.repo.get_ingestion(entry.ingest_id)
    assert record.accepted and record.case_id == case.case_id
    assert case.dicom_study.instance_count == 3


def test_two_confirmations_at_once_make_one_case(container, monkeypatch: pytest.MonkeyPatch) -> None:
    _receive(container, [_vet_named(d) for _, d in brain_mri_study_files(2)])
    (entry,) = _pending(container)
    second = _meanwhile(monkeypatch, container.repo, "save_case", lambda: _confirm(container, entry.ingest_id))
    first = _confirm(container, entry.ingest_id)
    assert second().case_id == first.case_id
    assert [c.case_id for c in container.repo.list_cases()] == [first.case_id]


def test_a_study_dismissed_during_a_part_stays_dismissed(
    client: TestClient, container, monkeypatch: pytest.MonkeyPatch
) -> None:
    files = [_vet_named(d) for _, d in brain_mri_study_files(3)]
    _receive(container, files[:2])
    (entry,) = _pending(container)
    dismissed = _meanwhile(
        monkeypatch,
        container.quarantine,
        "store_files",
        lambda: client.post(f"/api/v1/pacs/inbox/{entry.ingest_id}/dismiss"),
    )
    _receive(container, files[2:])
    assert dismissed().status_code == 204
    assert container.repo.get_ingestion(entry.ingest_id).dismissed
    assert _held_files(container) == 3


def test_another_study_does_not_wait_for_a_busy_one(container, monkeypatch: pytest.MonkeyPatch) -> None:
    """#345: the inbox lock is per study: a slow part of one study holds up only that study."""
    import threading
    from concurrent.futures import ThreadPoolExecutor

    study_a = [_vet_named(d) for _, d in brain_mri_study_files(2)]
    study_b = [_vet_named(d) for _, d in brain_mri_study_files(2)]
    uid_a = pydicom.dcmread(io.BytesIO(study_a[0]), force=True).StudyInstanceUID
    inside, release = threading.Event(), threading.Event()
    real = container.dicom.upload

    def slow_for_a(**kwargs):
        if any(uid_a.encode() in data for _, data in kwargs["files"]):
            inside.set()
            release.wait(10)  # study A is busy (a slow classification, say)
        return real(**kwargs)

    monkeypatch.setattr(container.dicom, "upload", slow_for_a)
    with ThreadPoolExecutor(max_workers=2) as pool:
        busy = pool.submit(_receive, container, study_a)
        assert inside.wait(5)
        other = pool.submit(_receive, container, study_b)
        try:
            assert other.result(timeout=5).stored  # study B went through while A was busy
        finally:
            release.set()
        assert busy.result(timeout=10).stored


def test_slow_malware_scan_does_not_hold_up_a_confirmation(container) -> None:
    """#345: the scan of a new part runs before the study's lock is taken, so the vet's
    confirmation of what already arrived is not kept waiting by it."""
    import threading
    from concurrent.futures import ThreadPoolExecutor

    from app.storage.malware_scan import ScanResult

    files = [_vet_named(d) for _, d in brain_mri_study_files(3)]
    _receive(container, files[:2])
    (entry,) = _pending(container)
    scanning, release = threading.Event(), threading.Event()

    class _SlowScanner:
        def scan(self, data: bytes, *, filename: str = "") -> ScanResult:
            scanning.set()
            release.wait(10)
            return ScanResult(clean=True, engine="test", detail="")

    container.dicom._malware_scanner = _SlowScanner()
    with ThreadPoolExecutor(max_workers=2) as pool:
        late = pool.submit(_receive, container, files[2:])
        assert scanning.wait(5)
        confirmed = pool.submit(_confirm, container, entry.ingest_id)
        try:
            assert confirmed.result(timeout=5).case_id  # not blocked by the scan
        finally:
            release.set()
        assert late.result(timeout=10).stored
    assert _held_files(container) == 3  # the late part is kept (next to the case)


def test_slow_classification_does_not_hold_up_a_confirmation(container, monkeypatch) -> None:
    """#345: a new part is read and classified before the study's lock is taken, so the
    vet's confirmation of what already arrived is not kept waiting by a slow classifier."""
    import threading
    from concurrent.futures import ThreadPoolExecutor

    import app.services.dicom_service as dicom_service_module

    files = [_vet_named(d) for _, d in brain_mri_study_files(3)]
    _receive(container, files[:2])
    (entry,) = _pending(container)
    classifying, release = threading.Event(), threading.Event()
    real = dicom_service_module.ingest_parsed

    def slow_ingest(parsed, **kwargs):
        classifying.set()
        release.wait(10)
        return real(parsed, **kwargs)

    monkeypatch.setattr(dicom_service_module, "ingest_parsed", slow_ingest)
    with ThreadPoolExecutor(max_workers=2) as pool:
        late = pool.submit(_receive, container, files[2:])
        assert classifying.wait(5)
        confirmed = pool.submit(_confirm, container, entry.ingest_id)
        try:
            assert confirmed.result(timeout=5).case_id  # not blocked by the classification
        finally:
            release.set()
        assert late.result(timeout=10).stored
    assert _held_files(container) == 3  # the late part is kept (next to the case)
    case_id = confirmed.result().case_id
    (late_entry,) = [r for r in _pending(container) if r.ingest_id != entry.ingest_id]
    assert late_entry.related_case_id == case_id  # classified again for the entry it became


def test_part_classified_against_a_changed_entry_is_classified_again(container, monkeypatch) -> None:
    """A part classified outside the lock is not merged with a stale result: when another part
    reached the entry first, the late part is classified again and the entry holds all of them."""
    import app.integrations.pacs as pacs_module

    files = [_vet_named(d) for _, d in brain_mri_study_files(4)]
    _receive(container, files[:1])
    real = container.dicom.classify_part
    calls = {"n": 0}

    def racing(part_files, **kwargs):
        calls["n"] += 1
        out = real(part_files, **kwargs)
        if calls["n"] == 1:  # another worker adds its part while this one classifies
            _receive(container, files[1:2])
        return out

    monkeypatch.setattr(container.dicom, "classify_part", racing)
    stow = _receive(container, files[2:])
    assert stow.stored and not stow.failed
    assert calls["n"] >= 2  # the first result did not fit the changed entry
    (entry,) = _pending(container)
    assert sum(len(s.instances) for s in entry.study.series) == 4
    assert entry.received_parts == 3
    assert pacs_module._CLASSIFY_ATTEMPTS >= 2


# ------------------------------------------- "already in a case" beyond the merge window (P3)


def test_a_late_part_after_the_merge_window_still_points_to_the_case(container) -> None:
    from datetime import timedelta

    from app.integrations.pacs import MERGE_WINDOW

    files = [_vet_named(d) for _, d in brain_mri_study_files(3)]
    _receive(container, files[:2])
    (entry,) = _pending(container)
    case = _confirm(container, entry.ingest_id)
    accepted = container.repo.get_ingestion(entry.ingest_id)
    old = accepted.created_at - MERGE_WINDOW - timedelta(hours=1)
    accepted.created_at, accepted.last_received_at = old, old
    container.repo.save_ingestion(accepted)

    _receive(container, files[2:])
    (late,) = [r for r in _pending(container) if not r.accepted]
    assert late.related_case_id == case.case_id


def _hand_upload_and_confirm(container, files: list[bytes], clinic: str):
    from app.auth.principal import AuthPrincipal
    from app.schemas.enums import Species

    vet = AuthPrincipal(subject="vet@demo.local", role="vet", via="jwt", clinic_id=clinic)
    up = container.dicom.upload(
        files=[(f"im{i}.dcm", d) for i, d in enumerate(files)], patient_name="Pax", species=Species.CANINE, principal=vet
    )
    return _confirm(container, up.ingest_id)


def test_a_pacs_part_of_a_study_uploaded_by_hand_points_to_its_case(container) -> None:
    files = [_vet_named(d) for _, d in brain_mri_study_files(3)]
    case = _hand_upload_and_confirm(container, files[:2], "clinic-a")
    _receive(container, files[2:], scope="clinic-a")
    (late,) = [r for r in _pending(container) if not r.accepted]
    assert late.related_case_id == case.case_id


def test_the_same_study_in_another_clinic_is_not_linked(container) -> None:
    files = [_vet_named(d) for _, d in brain_mri_study_files(3)]
    _hand_upload_and_confirm(container, files[:2], "clinic-a")
    _receive(container, files[2:], scope="clinic-b")
    (late,) = [r for r in _pending(container) if not r.accepted]
    assert late.related_case_id is None
