"""SQL CaseRepository (Postgres by default, SQLite for local dev) using versioned JSON
document payloads. Not a full relational clinical schema."""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Optional

from app.schemas.case import CaseRecord
from app.schemas.dicom import DicomIngestionRecord
from app.schemas.documents import DocumentIngestionRecord
from app.schemas.jobs import AnalysisJob
from app.schemas.model_decisions import ModelDecision
from app.schemas.model_runs import ModelRun, StoredModelRuns
from app.services.case_columns import COLUMN_NAMES, CaseQuery, case_columns, sql_where
from app.storage.sql import Database, SqlConnection

# Model runs live in their own row of ``jobs`` ("runs:<job_id>") instead of a new table or a new
# job field: code from before model runs can open the same database. It would stop at an unknown
# Alembic revision and reject an unknown job field, but never asks for this row. Deleting a case
# deletes it too (same case_id).
_RUNS_ROW_PREFIX = "runs:"
# One row per radiologist decision, for the same reason.
_DECISION_ROW_PREFIX = "decision:"


class SqlCaseRepository:
    """Cases, jobs and ingestions in the shared VetMind database (Postgres, or SQLite for local
    dev). Versioned JSON documents (JSONB on Postgres); schema from Alembic migrations (#102)."""

    def __init__(self, conn: SqlConnection) -> None:
        self._conn = conn
        # One connection is shared by FastAPI's threadpool: serialize every use of it.
        # Without this, parallel requests (the workspace fires several at once) raised
        # sqlite3.InterfaceError or read back None for existing rows.
        self._lock = threading.RLock()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def save_case(self, case: CaseRecord) -> CaseRecord:
        with self._lock:
            payload = case.model_dump_json()
            created = case.created_at.isoformat()
            cols = case_columns(case)
            names = ", ".join(COLUMN_NAMES)
            marks = ", ".join("?" for _ in COLUMN_NAMES)
            updates = ", ".join(f"{n} = excluded.{n}" for n in COLUMN_NAMES)
            self._conn.execute(
                f"""
                INSERT INTO cases (case_id, created_at, payload, {names})
                VALUES (?, ?, ?, {marks})
                ON CONFLICT(case_id) DO UPDATE SET
                    created_at = excluded.created_at,
                    payload = excluded.payload,
                    {updates}
                """,
                (case.case_id, created, payload, *(cols[n] for n in COLUMN_NAMES)),
            )
            self._conn.commit()
            return case

    def get_case(self, case_id: str) -> Optional[CaseRecord]:
        with self._lock:
            row = self._conn.execute(
                "SELECT payload FROM cases WHERE case_id = ?",
                (case_id,),
            ).fetchone()
            if row is None:
                return None
            return CaseRecord.model_validate_json(row["payload"])

    def list_cases(self) -> list[CaseRecord]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT payload FROM cases ORDER BY created_at DESC"
            ).fetchall()
            return [CaseRecord.model_validate_json(r["payload"]) for r in rows]

    def query_cases(self, query: CaseQuery) -> list[CaseRecord]:
        """Filtered, ordered, paged read; only matching rows are loaded and parsed."""
        where, args = sql_where(query)
        direction = "ASC" if query.order == "created_asc" else "DESC"
        sql = f"SELECT payload FROM cases WHERE {where} ORDER BY created_at {direction}, case_id {direction}"
        if query.limit is not None or query.offset:
            # SQLite and Postgres both accept LIMIT -1/ALL-free form with a huge limit.
            sql += " LIMIT ? OFFSET ?"
            args = [*args, int(query.limit) if query.limit is not None else 2**62, int(query.offset)]
        with self._lock:
            rows = self._conn.execute(sql, tuple(args)).fetchall()
        return [CaseRecord.model_validate_json(r["payload"]) for r in rows]

    def count_cases(self, query: CaseQuery) -> int:
        where, args = sql_where(query.unpaged())
        with self._lock:
            row = self._conn.execute(f"SELECT COUNT(*) AS n FROM cases WHERE {where}", tuple(args)).fetchone()
        return int(row["n"] if row is not None else 0)

    def save_job(self, job: AnalysisJob) -> AnalysisJob:
        with self._lock:
            rows = [(job.job_id, job.case_id, job.model_dump_json())]
            if job.model_runs:
                stored = StoredModelRuns(job_id=job.job_id, runs=job.model_runs)
                rows.append((_RUNS_ROW_PREFIX + job.job_id, job.case_id, stored.model_dump_json()))
            for row in rows:
                self._conn.execute(
                    """
                    INSERT INTO jobs (job_id, case_id, payload)
                    VALUES (?, ?, ?)
                    ON CONFLICT(job_id) DO UPDATE SET
                        case_id = excluded.case_id,
                        payload = excluded.payload
                    """,
                    row,
                )
            self._conn.commit()
            return job

    def get_job(self, job_id: str) -> Optional[AnalysisJob]:
        if job_id.startswith((_RUNS_ROW_PREFIX, _DECISION_ROW_PREFIX)):
            return None
        with self._lock:
            row = self._conn.execute(
                "SELECT payload FROM jobs WHERE job_id = ?",
                (job_id,),
            ).fetchone()
            if row is None:
                return None
            return AnalysisJob.model_validate_json(row["payload"])

    def list_model_runs(self, case_id: str) -> dict[str, list[ModelRun]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT payload FROM jobs WHERE case_id = ? AND SUBSTR(job_id, 1, ?) = ?",
                (case_id, len(_RUNS_ROW_PREFIX), _RUNS_ROW_PREFIX),
            ).fetchall()
        stored = [StoredModelRuns.model_validate_json(r["payload"]) for r in rows]
        return {s.job_id: list(s.runs) for s in stored}

    def add_model_decision(self, decision: ModelDecision) -> None:
        # Plain INSERT: an existing decision can never be overwritten.
        with self._lock:
            try:
                self._conn.execute(
                    "INSERT INTO jobs (job_id, case_id, payload) VALUES (?, ?, ?)",
                    (_DECISION_ROW_PREFIX + decision.decision_id, decision.case_id, decision.model_dump_json()),
                )
            except Exception:
                self._conn.rollback()  # a refused insert must not keep the database locked
                raise
            self._conn.commit()

    def list_model_decisions(self, case_id: str) -> list[ModelDecision]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT payload FROM jobs WHERE case_id = ? AND SUBSTR(job_id, 1, ?) = ?",
                (case_id, len(_DECISION_ROW_PREFIX), _DECISION_ROW_PREFIX),
            ).fetchall()
        found = [ModelDecision.model_validate_json(r["payload"]) for r in rows]
        return sorted(found, key=lambda d: (d.created_at, d.decision_id))

    def save_ingestion(self, record: DicomIngestionRecord) -> DicomIngestionRecord:
        with self._lock:
            payload = record.model_dump_json()
            created = record.created_at.isoformat()
            self._conn.execute(
                """
                INSERT INTO ingestions (ingest_id, created_at, payload)
                VALUES (?, ?, ?)
                ON CONFLICT(ingest_id) DO UPDATE SET
                    created_at = excluded.created_at,
                    payload = excluded.payload
                """,
                (record.ingest_id, created, payload),
            )
            self._conn.commit()
            return record

    def get_ingestion(self, ingest_id: str) -> Optional[DicomIngestionRecord]:
        with self._lock:
            row = self._conn.execute(
                "SELECT payload FROM ingestions WHERE ingest_id = ?",
                (ingest_id,),
            ).fetchone()
            if row is None:
                return None
            return DicomIngestionRecord.model_validate_json(row["payload"])

    def list_ingestions(self, *, limit: int = 500) -> list[DicomIngestionRecord]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT payload FROM ingestions ORDER BY created_at DESC LIMIT ?",
                (max(1, limit),),
            ).fetchall()
        return [DicomIngestionRecord.model_validate_json(r["payload"]) for r in rows]

    def save_document_ingestion(self, record: DocumentIngestionRecord) -> DocumentIngestionRecord:
        with self._lock:
            payload = record.model_dump_json()
            created = record.created_at.isoformat()
            self._conn.execute(
                """
                INSERT INTO document_ingestions (ingest_id, created_at, payload)
                VALUES (?, ?, ?)
                ON CONFLICT(ingest_id) DO UPDATE SET
                    created_at = excluded.created_at,
                    payload = excluded.payload
                """,
                (record.ingest_id, created, payload),
            )
            self._conn.commit()
            return record

    def get_document_ingestion(self, ingest_id: str) -> Optional[DocumentIngestionRecord]:
        with self._lock:
            row = self._conn.execute(
                "SELECT payload FROM document_ingestions WHERE ingest_id = ?",
                (ingest_id,),
            ).fetchone()
            if row is None:
                return None
            return DocumentIngestionRecord.model_validate_json(row["payload"])

    def delete_case(self, case_id: str) -> bool:
        with self._lock:
            cur = self._conn.execute("DELETE FROM cases WHERE case_id = ?", (case_id,))
            self._conn.execute("DELETE FROM jobs WHERE case_id = ?", (case_id,))
            self._conn.commit()
            return cur.rowcount > 0

    def delete_ingestion(self, ingest_id: str) -> None:
        with self._lock:
            self._conn.execute("DELETE FROM ingestions WHERE ingest_id = ?", (ingest_id,))
            self._conn.execute("DELETE FROM document_ingestions WHERE ingest_id = ?", (ingest_id,))
            self._conn.commit()


class SqliteCaseRepository(SqlCaseRepository):
    """Same repository on one SQLite file (tests, local dev, old-data migration)."""

    def __init__(self, db_path: Path | str) -> None:
        super().__init__(Database.sqlite(db_path).connect())
