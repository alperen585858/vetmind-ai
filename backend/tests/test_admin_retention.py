"""Admin retention dry-run / apply with temp quarantine."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi.testclient import TestClient

from app.container import AppContainer
from app.main import create_app
from app.schemas.case import CaseRecord
from app.schemas.enums import AnatomicalRegion, Modality, Species
from app.services.repository import InMemoryCaseRepository
from app.settings import Settings
from app.storage.quarantine import QuarantineStore


def _client(tmp_path: Path) -> TestClient:
    settings = Settings(
        storage_backend="memory",
        sqlite_path=tmp_path / "unused.sqlite3",
        quarantine_root=tmp_path / "q",
        retention_dicom_days=1,
        auth_enabled=True,
        jwt_secret="retention-test-secret",
        async_analyze_delay_ms=0,
    )
    return TestClient(create_app(AppContainer(repo=InMemoryCaseRepository(), settings=settings)))


def _admin_token(client: TestClient) -> str:
    res = client.post(
        "/api/v1/auth/login",
        json={"email": "admin@demo.local", "password": "demo1234"},
    )
    assert res.status_code == 200
    return res.json()["access_token"]


def test_retention_dry_run_and_apply(tmp_path: Path) -> None:
    q = QuarantineStore(tmp_path / "q")
    ingest_id = "dicom-retention-test"
    q.store_files(ingest_id, [("a.dcm", b"DICM" + b"\x00" * 128)])

    repo = InMemoryCaseRepository()
    old = datetime.now(timezone.utc) - timedelta(days=30)
    repo.save_case(
        CaseRecord(
            case_id="case-ret",
            created_at=old,
            patient_name="P",
            species=Species.CANINE,
            modality=Modality.MR,
            anatomical_region=AnatomicalRegion.BRAIN,
            dicom_ingest_id=ingest_id,
        )
    )
    settings = Settings(
        storage_backend="memory",
        sqlite_path=tmp_path / "unused.sqlite3",
        quarantine_root=tmp_path / "q",
        retention_dicom_days=1,
        auth_enabled=True,
        jwt_secret="retention-test-secret",
    )
    client = TestClient(create_app(AppContainer(repo=repo, settings=settings)))
    token = _admin_token(client)
    headers = {"Authorization": f"Bearer {token}"}

    plan = client.get("/api/v1/admin/retention/plan", headers=headers)
    assert plan.status_code == 200
    body = plan.json()
    assert body["dry_run"] is True
    assert any(i["kind"] == "dicom_ingest" for i in body["planned"])

    ingest_path = tmp_path / "q" / ingest_id
    assert ingest_path.is_dir()
    applied = client.post("/api/v1/admin/retention/apply", headers=headers)
    assert applied.status_code == 200
    body_apply = applied.json()
    assert body_apply["dry_run"] is False
    assert any(a.startswith("deleted:dicom_ingest:") for a in body_apply["applied"])
    assert not ingest_path.exists()


def test_unconfirmed_uploads_are_planned_and_deleted(tmp_path: Path) -> None:
    from app.dicom.fixtures import brain_mri_study_files
    from app.schemas.documents import DocumentIngestionRecord

    client = _client(tmp_path)
    container: AppContainer = client.app.state.container
    old = datetime.now(timezone.utc) - timedelta(days=45)

    def upload(name: str):
        res = container.dicom.upload(files=brain_mri_study_files(2), patient_name=name, species=Species.CANINE)
        return container.repo.get_ingestion(res.ingest_id)

    stale = upload("Stale")
    stale.created_at = old
    container.repo.save_ingestion(stale)
    dismissed = upload("Dismissed")
    dismissed.created_at, dismissed.dismissed = old, True
    container.repo.save_ingestion(dismissed)
    kept_case = upload("InACase")
    kept_case.created_at, kept_case.accepted, kept_case.case_id = old, True, "VM-1"
    container.repo.save_ingestion(kept_case)
    fresh = upload("Fresh")
    doc = DocumentIngestionRecord(ingest_id="doc-old000001", patient_name="Doc", species=Species.FELINE)
    doc.created_at = old
    container.repo.save_document_ingestion(doc)

    headers = {"Authorization": f"Bearer {_admin_token(client)}"}
    plan = client.get("/api/v1/admin/retention/plan", headers=headers).json()
    targets = {i["target"] for i in plan["unconfirmed_uploads"]["planned"]}
    assert targets == {stale.ingest_id, dismissed.ingest_id, "doc-old000001"}
    assert plan["policy"]["unconfirmed_days"] == 30
    assert container.repo.get_ingestion(stale.ingest_id) is not None  # dry run changed nothing

    applied = client.post("/api/v1/admin/retention/apply", headers=headers).json()
    assert len(applied["unconfirmed_uploads"]["applied"]) == 3
    assert container.repo.get_ingestion(stale.ingest_id) is None
    assert container.repo.get_ingestion(dismissed.ingest_id) is None
    assert container.repo.get_document_ingestion("doc-old000001") is None
    assert not (container.quarantine.root / stale.ingest_id).exists()
    assert container.repo.get_ingestion(kept_case.ingest_id) is not None
    assert (container.quarantine.root / kept_case.ingest_id).exists()
    assert container.repo.get_ingestion(fresh.ingest_id) is not None


def test_unconfirmed_retention_can_be_turned_off(monkeypatch) -> None:
    from app.settings import load_settings

    monkeypatch.setenv("VETMIND_RETENTION_UNCONFIRMED_DAYS", "0")
    assert load_settings().retention_unconfirmed_days is None
    monkeypatch.setenv("VETMIND_RETENTION_UNCONFIRMED_DAYS", "")
    assert load_settings().retention_unconfirmed_days == 30


def test_upload_touched_after_planning_is_not_deleted(tmp_path: Path, monkeypatch) -> None:
    """#355: a PACS part merged (or a confirm) between planning and deleting keeps the upload,
    and the deletion itself runs under the study's inbox lock (#345)."""
    from app.dicom.fixtures import brain_mri_study_files
    from app.security import retention
    from app.security.retention import RetentionPlanItem, RetentionPolicy, apply_unconfirmed_retention
    from app.storage.key_lock import record_inbox_key

    client = _client(tmp_path)
    container: AppContainer = client.app.state.container
    old = datetime.now(timezone.utc) - timedelta(days=45)

    def upload(name: str):
        res = container.dicom.upload(files=brain_mri_study_files(2), patient_name=name, species=Species.CANINE)
        record = container.repo.get_ingestion(res.ingest_id)
        record.created_at = old
        container.repo.save_ingestion(record)
        return record

    stale, revived = upload("Stale"), upload("Revived")
    planned = retention.plan_unconfirmed_ingestions(container.repo, RetentionPolicy(unconfirmed_days=30))
    assert {i.target for i in planned} >= {stale.ingest_id, revived.ingest_id}
    # A late PACS part arrives after the plan was made.
    revived.last_received_at = datetime.now(timezone.utc)
    container.repo.save_ingestion(revived)
    monkeypatch.setattr(retention, "plan_unconfirmed_ingestions", lambda *a, **k: [
        RetentionPlanItem(kind="unconfirmed_dicom", target=r.ingest_id, reason="test") for r in (stale, revived)
    ])
    held: list[bool] = []
    remove = container.quarantine.remove_ingest
    monkeypatch.setattr(container.quarantine, "remove_ingest", lambda i: (held.append(container.dicom.inbox_lock.is_held(record_inbox_key(container.repo.get_ingestion(i), i))), remove(i)))

    out = apply_unconfirmed_retention(
        container.repo, RetentionPolicy(unconfirmed_days=30), quarantine=container.quarantine, dry_run=False,
        inbox_lock=container.dicom.inbox_lock,
    )

    assert container.repo.get_ingestion(stale.ingest_id) is None
    assert container.repo.get_ingestion(revived.ingest_id) is not None
    assert (container.quarantine.root / revived.ingest_id).exists()
    assert out.skipped_blocked == [f"changed:unconfirmed_dicom:{revived.ingest_id}"]
    assert held == [True]
