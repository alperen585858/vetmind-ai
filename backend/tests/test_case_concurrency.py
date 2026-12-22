"""Initiative 1 phase C: concurrent writes to one case never lose data.

Before row versions, two requests that read-modify-wrote the same case at once silently lost
one change (6 users posting 90 messages kept 46). Now an outdated write is refused, and the
busy paths re-read and retry.
"""

from __future__ import annotations

import os
import threading
from pathlib import Path
from typing import Iterator

import pytest
from fastapi.testclient import TestClient

from app.container import AppContainer
from app.main import create_app
from app.schemas.case import CaseMessage, CaseRecord
from app.schemas.enums import AnatomicalRegion, CaseLifecycleStatus, Modality, Species
from app.services.case_columns import CaseQuery
from app.services.case_errors import ConcurrentCaseUpdate
from app.services.sqlite_repository import SqlCaseRepository, SqliteCaseRepository
from app.settings import Settings
from app.storage.sql import Database, run_migrations
from tests.test_phase6_e2e_journey import _demo_upload_confirm_analyze, _hdr, _token

PG_URL = os.getenv("VETMIND_TEST_DATABASE_URL")


@pytest.fixture(params=["sqlite", pytest.param("postgres", marks=pytest.mark.postgres)])
def repo(request, tmp_path: Path) -> Iterator[SqlCaseRepository]:
    store = _open(request.param, tmp_path)
    yield store
    for extra in _opened:
        extra.close()
    _opened.clear()
    store.close()  # CI's shared PostgreSQL has a connection limit


_opened: list[SqlCaseRepository] = []


def _open(kind: str, tmp_path: Path) -> SqlCaseRepository:
    if kind == "sqlite":
        return SqliteCaseRepository(tmp_path / "c.sqlite3")
    if not PG_URL:
        pytest.skip("Set VETMIND_TEST_DATABASE_URL to run the Postgres tests.")
    import psycopg

    with psycopg.connect(PG_URL, autocommit=True) as conn:
        conn.execute("DROP SCHEMA public CASCADE")
        conn.execute("CREATE SCHEMA public")
    run_migrations(Database(PG_URL).url)
    return SqlCaseRepository(Database(PG_URL).connect())


def _case() -> CaseRecord:
    return CaseRecord(
        case_id="case-concurrent1",
        patient_name="Pamuk",
        species=Species.FELINE,
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
        status=CaseLifecycleStatus.AWAITING_REVIEW,
        clinic_id="clinic-a",
    )


def test_outdated_write_is_refused_and_nothing_is_lost(repo: SqlCaseRepository) -> None:
    repo.save_case(_case())
    a = repo.get_case("case-concurrent1")
    b = repo.get_case("case-concurrent1")
    assert a is not None and b is not None
    a.messages.append(CaseMessage(case_id=a.case_id, author_id="vet@a.local", author_role="vet", body="from A"))
    repo.save_case(a)
    b.messages.append(CaseMessage(case_id=b.case_id, author_id="exp@a.local", author_role="expert", body="from B"))
    with pytest.raises(ConcurrentCaseUpdate):
        repo.save_case(b)
    stored = repo.get_case("case-concurrent1")
    assert stored is not None and [m.body for m in stored.messages] == ["from A"]
    # The refused write left no partial state behind (message side table included).
    assert repo.count_unread_messages(CaseQuery(), "someone@else") == 1
    # Re-reading and re-applying succeeds.
    b = repo.get_case("case-concurrent1")
    assert b is not None
    b.messages.append(CaseMessage(case_id=b.case_id, author_id="exp@a.local", author_role="expert", body="from B"))
    repo.save_case(b)
    stored = repo.get_case("case-concurrent1")
    assert stored is not None and [m.body for m in stored.messages] == ["from A", "from B"]


def test_saving_the_same_object_twice_is_fine(repo: SqlCaseRepository) -> None:
    case = repo.save_case(_case())
    case.patient_name = "Pamuk II"
    repo.save_case(case)  # version followed the first save
    case.patient_name = "Pamuk III"
    repo.save_case(case)
    stored = repo.get_case(case.case_id)
    assert stored is not None and stored.patient_name == "Pamuk III"
    assert [c.case_id for c in repo.query_cases(CaseQuery(limit=5))] == [case.case_id]


def _auth_sqlite_app(tmp_path: Path) -> tuple[TestClient, AppContainer]:
    settings = Settings(
        storage_backend="sqlite",
        sqlite_path=tmp_path / "s.sqlite3",
        quarantine_root=tmp_path / "q",
        async_analyze_delay_ms=0,
        rag_backend="embedding",
        auth_enabled=True,
        jwt_secret="concurrency-test-secret-1234567890",
        auth_api_key="concurrency-key",
        tenant_isolation=True,
        malware_scan_required=False,
        audit_log_path=tmp_path / "audit.jsonl",
        analyze_gate_path=tmp_path / "gate.count",
    )
    container = AppContainer(repo=SqliteCaseRepository(tmp_path / "s.sqlite3"), settings=settings)
    return TestClient(create_app(container)), container


def test_simultaneous_messages_notes_and_reads_are_all_kept(tmp_path: Path) -> None:
    client, _container = _auth_sqlite_app(tmp_path)
    app = client.app
    vet, exp = _hdr(_token(client, "vet@demo.local")), _hdr(_token(client, "expert@demo.local"))
    cid = _demo_upload_confirm_analyze(client, headers=vet)
    per_thread, threads = 6, 6
    errors: list[str] = []

    def run(i: int) -> None:
        c = TestClient(app)
        hdr = vet if i % 2 else exp
        for n in range(per_thread):
            r = c.post(f"/api/v1/cases/{cid}/messages", json={"body": f"t{i}-{n}"}, headers=hdr)
            if r.status_code != 201:
                errors.append(f"message {r.status_code}")
            if n % 3 == 0:
                r = c.post(f"/api/v1/cases/{cid}/clinical-notes", json={"body": f"note t{i}-{n}"}, headers=hdr)
                if r.status_code != 200:
                    errors.append(f"note {r.status_code}")
            r = c.post(f"/api/v1/cases/{cid}/messages/read", headers=hdr)
            if r.status_code != 200:
                errors.append(f"read {r.status_code}")

    pool = [threading.Thread(target=run, args=(i,)) for i in range(threads)]
    for t in pool:
        t.start()
    for t in pool:
        t.join()
    assert errors == []
    bodies = {m["body"] for m in client.get(f"/api/v1/cases/{cid}/messages", headers=vet).json()}
    assert bodies == {f"t{i}-{n}" for i in range(threads) for n in range(per_thread)}
    case = client.get(f"/api/v1/cases/{cid}", headers=vet).json()
    notes = {n["body"] for n in case["clinical_notes_log"]}
    assert notes == {f"note t{i}-{n}" for i in range(threads) for n in range(0, per_thread, 3)}


def test_message_during_analysis_result_is_kept(tmp_path: Path) -> None:
    """An analysis finishing while a vet writes must keep both (the merge is re-done)."""
    client, container = _auth_sqlite_app(tmp_path)
    vet = _hdr(_token(client, "vet@demo.local"))
    cid = _demo_upload_confirm_analyze(client, headers=vet)
    svc = container.cases.analysis
    original = svc._persist_pipeline_result_once
    raced = {"done": False}

    def racing(case_id, working, result):  # type: ignore[no-untyped-def]
        if not raced["done"]:
            raced["done"] = True
            # Someone saves the case between the job's read and its write.
            assert client.post(f"/api/v1/cases/{cid}/messages", json={"body": "while analysing"}, headers=vet).status_code == 201
            latest = container.repo.get_case(case_id)
            stale = latest.model_copy(deep=True)
            stale._row_version = (latest._row_version or 0) - 1  # what the job had read
            with pytest.raises(ConcurrentCaseUpdate):
                container.repo.save_case(stale)
            raise ConcurrentCaseUpdate(case_id)
        return original(case_id, working, result)

    svc._persist_pipeline_result_once = racing  # type: ignore[method-assign]
    res = client.post(f"/api/v1/cases/{cid}/analyze", headers=vet)
    assert res.status_code == 200, res.text
    case = client.get(f"/api/v1/cases/{cid}", headers=vet).json()
    assert "while analysing" in [m["body"] for m in client.get(f"/api/v1/cases/{cid}/messages", headers=vet).json()]
    assert raced["done"]
    assert case["latest_job_id"] == res.json()["job"]["job_id"]


def test_unretried_path_answers_409_instead_of_overwriting(tmp_path: Path) -> None:
    client, container = _auth_sqlite_app(tmp_path)
    vet = _hdr(_token(client, "vet@demo.local"))
    cid = _demo_upload_confirm_analyze(client, headers=vet)
    real_get = container.repo.get_case

    def stale_get(case_id: str):  # type: ignore[no-untyped-def]
        case = real_get(case_id)
        if case is not None:
            case._row_version = (case._row_version or 0) - 1  # as if read before another save
        return case

    container.repo.get_case = stale_get  # type: ignore[method-assign]
    try:
        res = client.post(f"/api/v1/cases/{cid}/hide", headers=vet)
    finally:
        container.repo.get_case = real_get  # type: ignore[method-assign]
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "case_conflict"


def _pooled(repo: SqlCaseRepository) -> SqlCaseRepository:
    """The same database through a 4-connection repository (SQLite stays at one)."""
    with repo._lock as conn:
        pooled = SqlCaseRepository(type(conn)(conn.url), pool_size=4)
    _opened.append(pooled)
    return pooled


def test_pool_gives_each_thread_its_own_connection_and_nests(repo: SqlCaseRepository) -> None:
    pooled = _pooled(repo)
    pool = pooled._lock
    expected = 4 if pool.dialect == "postgres" else 1
    assert pool.size == expected
    with pool as outer:
        with pool as inner:
            assert inner is outer  # nested store calls share the thread's connection
    seen: list[int] = []
    inside = threading.Barrier(2) if expected > 1 else None

    def hold() -> None:
        with pool as conn:
            seen.append(id(conn))
            if inside is not None:
                inside.wait(timeout=5)  # both threads hold a connection at the same time

    threads = [threading.Thread(target=hold) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert len(set(seen)) == min(expected, 2)


def test_a_half_finished_write_is_rolled_back_not_handed_on(repo: SqlCaseRepository) -> None:
    pooled = _pooled(repo)
    pooled.save_case(_case())
    with pytest.raises(RuntimeError):
        with pooled._lock as conn:
            conn.execute("UPDATE cases SET status = ? WHERE case_id = ?", ("cancelled", "case-concurrent1"))
            raise RuntimeError("crashed between two writes")
    # The next user of that connection commits its own work; the stray UPDATE must not ride along.
    case = pooled.get_case("case-concurrent1")
    assert case is not None
    case.patient_name = "Pamuk II"
    pooled.save_case(case)
    with pooled._lock as conn:
        row = conn.execute("SELECT status FROM cases WHERE case_id = ?", ("case-concurrent1",)).fetchone()
    assert row["status"] == "awaiting_review"


def test_withdrawing_an_urgent_flag_survives_a_message_saved_in_between(tmp_path: Path) -> None:
    client, container = _auth_sqlite_app(tmp_path)
    vet, exp = (_hdr(_token(client, e)) for e in ("vet@demo.local", "expert@demo.local"))
    cid = _demo_upload_confirm_analyze(client, headers=vet)
    res = client.post(
        f"/api/v1/cases/{cid}/review",
        json={"reviewer_id": "x", "action": "approve", "critical_note": "Yanlış acil not."},
        headers=exp,
    )
    assert res.status_code == 200, res.text
    real_save, raced = container.repo.save_case, {"done": False}

    def racing(case):  # type: ignore[no-untyped-def]
        if not raced["done"] and case.critical_finding is None:
            raced["done"] = True
            res = client.post(f"/api/v1/cases/{cid}/messages", json={"body": "arada"}, headers=vet)
            assert res.status_code == 201, res.text
        return real_save(case)  # refused the first time: the message was saved after the read

    container.repo.save_case = racing  # type: ignore[method-assign]
    res = client.post(
        f"/api/v1/care/cases/{cid}/critical/withdraw", json={"reason": "Yanlış vakaya verildi."}, headers=exp
    )
    assert res.status_code == 200, res.text
    assert raced["done"]
    case = container.repo.get_case(cid)
    assert case.critical_finding is None
    assert [cf.withdrawn_reason for cf in case.earlier_critical_findings] == ["Yanlış vakaya verildi."]
    assert "arada" in [m.body for m in case.messages]
