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
