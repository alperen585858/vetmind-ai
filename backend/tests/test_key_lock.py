"""#345: the inbox lock is per key and, with PostgreSQL, holds across processes."""

from __future__ import annotations

import os
import threading
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout

import pytest

from app.storage.key_lock import KeyLock, inbox_key, record_inbox_key

PG_URL = os.getenv("VETMIND_TEST_DATABASE_URL")


def _waits(other: KeyLock, key: str, holder: KeyLock) -> None:
    """``other`` cannot take ``key`` while ``holder`` has it, and takes it once released."""
    entered = threading.Event()

    def take() -> None:
        with other.hold(key):
            entered.set()

    with ThreadPoolExecutor(max_workers=1) as pool:
        with holder.hold(key):
            pending = pool.submit(take)
            with pytest.raises(FutureTimeout):
                pending.result(timeout=0.5)
            assert not entered.is_set()
        pending.result(timeout=10)
    assert entered.is_set()


def test_same_key_waits_other_key_does_not_and_nothing_is_left_behind() -> None:
    lock = KeyLock()
    _waits(lock, "pacs:c:-:1.2.3", lock)

    def other_key() -> bool:
        with lock.hold("pacs:c:-:9.9.9"):
            return True

    with lock.hold("pacs:c:-:1.2.3"), ThreadPoolExecutor(max_workers=1) as pool:
        assert pool.submit(other_key).result(timeout=2)
    lock2 = KeyLock()
    with lock2.hold("a"):
        assert lock2.is_held("a")
    assert not lock2.is_held("a")  # no table of every key ever locked


def test_keys_follow_the_study_and_scope() -> None:
    class _Study:
        study_instance_uid = "1.2.3"

    class _Record:
        clinic_id = "clinic-a"
        owner_subject = None
        study = _Study()

    assert record_inbox_key(_Record(), "dicom-1") == inbox_key(
        clinic_id="clinic-a", owner=None, study_uid="1.2.3", ingest_id=None
    )
    assert record_inbox_key(None, "dicom-1") == "ingest:dicom-1"
    assert inbox_key(clinic_id="clinic-a", owner=None, study_uid="1.2.3", ingest_id=None) != inbox_key(
        clinic_id="clinic-b", owner=None, study_uid="1.2.3", ingest_id=None
    )


@pytest.mark.postgres
def test_two_processes_share_the_lock_through_postgres() -> None:
    """Two KeyLocks with their own sessions stand for two API processes: the advisory lock
    makes the second wait for the same study, never for another one."""
    if not PG_URL:
        pytest.skip("Set VETMIND_TEST_DATABASE_URL to run the Postgres tests.")
    first, second = KeyLock(PG_URL), KeyLock(PG_URL)
    assert first.across_processes
    _waits(second, "pacs:clinic-a:-:1.2.3", first)
    with first.hold("pacs:clinic-a:-:1.2.3"):
        with ThreadPoolExecutor(max_workers=1) as pool:

            def other_study() -> bool:
                with second.hold("pacs:clinic-a:-:4.5.6"):
                    return True

            assert pool.submit(other_study).result(timeout=5)


@pytest.mark.postgres
def test_two_api_processes_merge_parts_of_one_study_without_losing_any(tmp_path, monkeypatch) -> None:
    """Two app containers on one PostgreSQL database stand for two API workers: each has its
    own KeyLock, so only the advisory lock keeps their parts of one study apart. While the
    first worker is inside the study's merge, the second waits; at the end every image is in
    one inbox entry."""
    if not PG_URL:
        pytest.skip("Set VETMIND_TEST_DATABASE_URL to run the Postgres tests.")
    from app.container import AppContainer
    from app.dicom.fixtures import brain_mri_study_files
    from app.integrations.pacs import receive_instances
    from app.settings import Settings
    from app.storage import sql
    from tests.test_sql_stores import _reset_postgres

    _reset_postgres(PG_URL)
    sql._migrated.discard(sql.Database(PG_URL).url)

    def worker() -> AppContainer:
        return AppContainer(settings=Settings(
            storage_backend="postgres", database_url=PG_URL,
            sqlite_path=tmp_path / "unused.sqlite3", quarantine_root=tmp_path / "quarantine",
            analyze_gate_path=tmp_path / "gate.count", rag_backend="lexical", async_analyze_delay_ms=0,
        ))

    one, two = worker(), worker()
    assert one.dicom.inbox_lock is not two.dicom.inbox_lock and one.dicom.inbox_lock.across_processes
    files = [data for _, data in brain_mri_study_files(4)]
    inside, release = threading.Event(), threading.Event()
    real = one.dicom.upload

    def slow(**kwargs):
        inside.set()
        release.wait(10)
        return real(**kwargs)

    monkeypatch.setattr(one.dicom, "upload", slow)

    def send(box: AppContainer, part: list[bytes]):
        return receive_instances(instances=part, clinic_id=None, dicom_service=box.dicom, repo=box.repo, quarantine=box.quarantine)

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(send, one, files[:2])
        assert inside.wait(10)
        second = pool.submit(send, two, files[2:])
        with pytest.raises(FutureTimeout):
            second.result(timeout=0.5)  # the other worker waits for the study's lock
        release.set()
        assert first.result(timeout=20).stored and second.result(timeout=20).stored
    pending = [r for r in two.repo.list_ingestions(limit=50) if r.source == "pacs"]
    assert len(pending) == 1 and pending[0].study.instance_count == 4
