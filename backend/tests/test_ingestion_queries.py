"""Queryable DICOM ingestion columns (migration 0009): SQL and memory agree, no size cap."""

from __future__ import annotations

import json
import os
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from app.schemas.dicom import DicomIngestionRecord, DicomStudyMeta
from app.schemas.enums import Species
from app.services.ingestion_columns import ACCEPTED, DISMISSED, PENDING, IngestionQuery
from app.services.repository import InMemoryCaseRepository
from app.services.sqlite_repository import SqlCaseRepository, SqliteCaseRepository
from app.storage.sql import Database, run_migrations, sqlite_url

PG_URL = os.getenv("VETMIND_TEST_DATABASE_URL")
BASE = datetime(2026, 11, 1, tzinfo=timezone.utc)


def _record(i: int, *, source: str = "upload", clinic: str | None = "clinic-a", owner: str | None = None,
            state: str = PENDING, study: str | None = None, minutes: int | None = None) -> DicomIngestionRecord:
    rec = DicomIngestionRecord(
        ingest_id=f"dicom-{i:06d}",
        patient_name="Pax",
        species=Species.CANINE,
        clinic_id=clinic,
        owner_subject=owner,
        source=source,
        accepted=state == ACCEPTED,
        case_id="VM-1" if state == ACCEPTED else None,
        dismissed=state == DISMISSED,
    )
    rec.created_at = BASE + timedelta(minutes=minutes if minutes is not None else i)
    if study:
        rec.study = DicomStudyMeta(study_instance_uid=study)
    return rec


def _records() -> list[DicomIngestionRecord]:
    out = [_record(i) for i in range(20)]
    out += [
        _record(100, source="pacs", study="1.2.3"),
        _record(101, source="pacs", study="1.2.3", state=ACCEPTED),
        _record(102, source="pacs", clinic=None, owner="vet@solo", study="1.2.3"),
        _record(103, source="pacs", clinic=None, owner=None, study="9.9"),
        _record(104, source="pacs", clinic="clinic-b", study="1.2.3", state=DISMISSED),
    ]
    return out


QUERIES = [
    IngestionQuery(),
    IngestionQuery(source="pacs", states=frozenset({PENDING})),
    IngestionQuery(source="pacs", states=frozenset({PENDING}), scoped=True, clinic_id="clinic-a"),
    IngestionQuery(source="pacs", scoped=True, clinic_id=None, owner_subject="vet@solo"),
    IngestionQuery(source="pacs", scoped=True, clinic_id=None, owner_subject=None),
    IngestionQuery(study_uid="1.2.3", states=frozenset({ACCEPTED, DISMISSED})),
    IngestionQuery(states=frozenset({PENDING}), touched_before=(BASE + timedelta(minutes=5)).isoformat()),
    IngestionQuery(states=frozenset()),
    IngestionQuery(limit=3),
]


@pytest.fixture(params=["sqlite", pytest.param("postgres", marks=pytest.mark.postgres)])
def sql_repo(request, tmp_path: Path) -> SqlCaseRepository:
    if request.param == "postgres":
        if not PG_URL:
            pytest.skip("Set VETMIND_TEST_DATABASE_URL to run the Postgres parity tests.")
        import psycopg

        with psycopg.connect(PG_URL, autocommit=True) as conn:
            conn.execute("DROP SCHEMA public CASCADE")
            conn.execute("CREATE SCHEMA public")
        db = Database(PG_URL)
        run_migrations(db.url)
        return SqlCaseRepository(db.connect())
    return SqliteCaseRepository(tmp_path / "ing.sqlite3")


@pytest.mark.parametrize("query", QUERIES, ids=lambda q: repr(q)[:90])
def test_sql_and_memory_agree(sql_repo: SqlCaseRepository, query: IngestionQuery) -> None:
    mem = InMemoryCaseRepository()
    for rec in _records():
        mem.save_ingestion(rec)
        sql_repo.save_ingestion(rec)
    expected = [r.ingest_id for r in mem.query_ingestions(query)]
    assert [r.ingest_id for r in sql_repo.query_ingestions(query)] == expected


def test_columns_follow_later_saves(sql_repo: SqlCaseRepository) -> None:
    rec = _record(1, source="pacs", study="4.5")
    sql_repo.save_ingestion(rec)
    pending = IngestionQuery(source="pacs", states=frozenset({PENDING}))
    assert [r.ingest_id for r in sql_repo.query_ingestions(pending)] == [rec.ingest_id]
    rec.dismissed = True
    sql_repo.save_ingestion(rec)
    assert sql_repo.query_ingestions(pending) == []


def test_waiting_pacs_study_is_found_behind_many_newer_uploads(tmp_path: Path) -> None:
    repo = SqliteCaseRepository(tmp_path / "many.sqlite3")
    repo.save_ingestion(_record(0, source="pacs", study="1.2.840.1", minutes=0))
    for i in range(1, 601):
        repo.save_ingestion(_record(i, minutes=i))
    assert all(r.source == "upload" for r in repo.list_ingestions(limit=500))  # the old window missed it
    found = repo.query_ingestions(IngestionQuery(source="pacs", states=frozenset({PENDING})))
    assert [r.ingest_id for r in found] == ["dicom-000000"]


def test_migration_fills_columns_of_existing_rows(tmp_path: Path) -> None:
    path = tmp_path / "old.sqlite3"
    url = sqlite_url(path)
    run_migrations(url, "0008_case_projection")
    rec = _record(7, source="pacs", clinic=None, owner="vet@solo", study="7.7", state=ACCEPTED)
    rec.last_received_at = BASE + timedelta(days=1)
    with sqlite3.connect(path) as conn:
        conn.execute(
            "INSERT INTO ingestions (ingest_id, created_at, payload) VALUES (?, ?, ?)",
            (rec.ingest_id, rec.created_at.isoformat(), rec.model_dump_json()),
        )
    run_migrations(url)
    with sqlite3.connect(path) as conn:
        conn.row_factory = sqlite3.Row
        row = dict(conn.execute("SELECT * FROM ingestions").fetchone())
    assert json.loads(row["payload"])["ingest_id"] == rec.ingest_id
    assert (row["source"], row["state"], row["clinic_id"], row["owner_subject"]) == ("pacs", ACCEPTED, None, "vet@solo")
    assert (row["study_uid"], row["case_id"]) == ("7.7", "VM-1")
    assert row["touched_at"] == rec.last_received_at.isoformat()
