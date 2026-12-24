"""SQL CaseRepository (Postgres by default, SQLite for local dev) using versioned JSON
document payloads. Not a full relational clinical schema."""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any, Callable, Optional

from app.schemas.case import CaseRecord
from app.schemas.dicom import DicomIngestionRecord
from app.schemas.documents import DocumentIngestionRecord
from app.schemas.jobs import OPEN_JOB_STATUSES, AnalysisJob
from app.schemas.model_decisions import ModelDecision
from app.schemas.model_runs import ModelRun, StoredModelRuns
from app.services.case_columns import (
    COLUMN_NAMES,
    DESC_ORDERS,
    GROUP_COLUMNS,
    SUMMARY_VERSION,
    CaseQuery,
    GroupColumn,
    case_columns,
    like_escape,
    message_rows,
    order_by,
    row_sort_key,
    sql_where,
    sql_where_parts,
    summary_projection,
)
from app.services.case_errors import ConcurrentCaseUpdate
from app.services.ingestion_columns import COLUMN_NAMES as INGESTION_COLUMNS
from app.services.ingestion_columns import IngestionQuery, ingestion_columns
from app.services.ingestion_columns import sql_where as ingestion_sql_where
from app.storage.sql import ConnectionPool, Database, SqlConnection

# Model runs live in their own row of ``jobs`` ("runs:<job_id>") instead of a new table or a new
# job field: code from before model runs can open the same database. It would stop at an unknown
# Alembic revision and reject an unknown job field, but never asks for this row. Deleting a case
# deletes it too (same case_id).
_RUNS_ROW_PREFIX = "runs:"
# One row per radiologist decision, for the same reason.
_DECISION_ROW_PREFIX = "decision:"
_log = logging.getLogger(__name__)


class SqlCaseRepository:
    """Cases, jobs and ingestions in the shared VetMind database (Postgres, or SQLite for local
    dev). Versioned JSON documents (JSONB on Postgres); schema from Alembic migrations (#102)."""

    def __init__(self, conn: SqlConnection, *, pool_size: int = 1) -> None:
        # FastAPI's threadpool calls in parallel. Each ``with self._lock:`` block gets a
        # connection of its own for its thread (re-entrant), so a connection is never shared
        # between threads (that raised sqlite3.InterfaceError / read back None). SQLite: one
        # connection, i.e. serialized as before. PostgreSQL: ``pool_size`` run in parallel;
        # concurrent writes to one case are caught by its row version (phase C).
        self._lock = ConnectionPool(conn, size=pool_size if conn.dialect == "postgres" else 1)

    @property
    def _conn(self) -> SqlConnection:
        return self._lock.current

    def close(self) -> None:
        self._lock.close()

    _UPSERT = (
        f"INSERT INTO cases (case_id, created_at, payload, {', '.join(COLUMN_NAMES)}) "
        f"VALUES (?, ?, ?, {', '.join('?' for _ in COLUMN_NAMES)}) "
        "ON CONFLICT(case_id) DO UPDATE SET created_at = excluded.created_at, payload = excluded.payload, "
        + ", ".join(f"{n} = excluded.{n}" for n in COLUMN_NAMES)
        + ", row_version = cases.row_version + 1"
    )
    # Version-checked write of a case that was read from the store.
    _UPDATE = (
        "UPDATE cases SET created_at = ?, payload = ?, "
        + ", ".join(f"{n} = ?" for n in COLUMN_NAMES)
        + ", row_version = row_version + 1 WHERE case_id = ? AND row_version = ?"
    )

    @staticmethod
    def _row(case: CaseRecord) -> tuple:
        cols = case_columns(case)
        return (case.case_id, case.created_at.isoformat(), case.model_dump_json(), *(cols[n] for n in COLUMN_NAMES))

    # Unchanged message rows are not rewritten: most case saves touch no message at all.
    _MESSAGE_UPSERT = (
        "INSERT INTO case_messages (case_id, message_id, author_id, read_by) VALUES (?, ?, ?, ?) "
        "ON CONFLICT(case_id, message_id) DO UPDATE SET author_id = excluded.author_id, "
        "read_by = excluded.read_by "
        "WHERE case_messages.author_id <> excluded.author_id OR case_messages.read_by <> excluded.read_by"
    )
    _MESSAGES_PER_DIFF = 500  # placeholders per NOT IN; above it the rows are replaced whole

    def _write_messages(self, cases: list[CaseRecord], *, whole: bool = False) -> None:
        """Bring the message rows of ``cases`` in line (caller holds the lock and commits).

        ``whole`` replaces every row in a few statements (bulk imports of many cases)."""
        replace_whole = [c.case_id for c in cases if whole or len(c.messages) > self._MESSAGES_PER_DIFF]
        for i in range(0, len(replace_whole), 500):
            chunk = replace_whole[i : i + 500]
            self._conn.execute(
                f"DELETE FROM case_messages WHERE case_id IN ({', '.join('?' for _ in chunk)})", tuple(chunk)
            )
        for c in cases:
            if whole or len(c.messages) > self._MESSAGES_PER_DIFF:
                continue
            ids = [m.message_id for m in c.messages]
            if ids:
                self._conn.execute(
                    f"DELETE FROM case_messages WHERE case_id = ? AND message_id NOT IN ({', '.join('?' for _ in ids)})",
                    (c.case_id, *ids),
                )
            else:
                self._conn.execute("DELETE FROM case_messages WHERE case_id = ?", (c.case_id,))
        msgs = [row for c in cases for row in message_rows(c)]
        if msgs:
            self._conn.executemany(self._MESSAGE_UPSERT, msgs)

    def save_case(self, case: CaseRecord) -> CaseRecord:
        """Insert, or update. A case read from the store is only written if nobody changed it
        since (row version); otherwise ``ConcurrentCaseUpdate`` and nothing is written."""
        row = self._row(case)
        expected = case._row_version
        with self._lock:
            try:
                if expected is None:
                    # New case (or one built outside the store): plain upsert.
                    self._conn.execute(self._UPSERT, row)
                    got = self._conn.execute(
                        "SELECT row_version FROM cases WHERE case_id = ?", (case.case_id,)
                    ).fetchone()
                    version = int(got["row_version"]) if got is not None else 0
                else:
                    cur = self._conn.execute(self._UPDATE, (*row[1:], case.case_id, expected))
                    if cur.rowcount != 1:
                        raise ConcurrentCaseUpdate(case.case_id)
                    version = expected + 1
                self._write_messages([case])
                self._conn.commit()
            except Exception:
                self._conn.rollback()
                raise
        case._row_version = version
        return case

    def save_cases(self, cases: list[CaseRecord]) -> int:
        """Bulk upsert in one transaction (imports, backfills, benchmarks). Not version-checked."""
        with self._lock:
            try:
                for i in range(0, len(cases), 1000):
                    chunk = cases[i : i + 1000]
                    self._conn.executemany(self._UPSERT, [self._row(c) for c in chunk])
                    self._write_messages(chunk, whole=True)
                self._conn.commit()
            except Exception:
                self._conn.rollback()
                raise
        return len(cases)

    @staticmethod
    def _load(row: Any) -> CaseRecord:
        case = CaseRecord.model_validate_json(row["payload"])
        case._row_version = int(row["row_version"]) if row["row_version"] is not None else 0
        return case

    def get_case(self, case_id: str) -> Optional[CaseRecord]:
        with self._lock:
            row = self._conn.execute(
                "SELECT payload, row_version FROM cases WHERE case_id = ?",
                (case_id,),
            ).fetchone()
            if row is None:
                return None
            return self._load(row)

    def list_cases(self) -> list[CaseRecord]:
        with self._lock:
            rows = self._conn.execute("SELECT payload, row_version FROM cases ORDER BY created_at DESC").fetchall()
            return [self._load(r) for r in rows]

    def query_cases(self, query: CaseQuery) -> list[CaseRecord]:
        """Filtered, ordered, paged read; only matching rows are loaded and parsed."""
        if query.limit is not None:
            return [self._load(r) for r in self._paged_rows(query, "payload, row_version")]
        where, args = sql_where(query)
        sql = f"SELECT payload, row_version FROM cases WHERE {where} ORDER BY {order_by(query.order)}"
        if query.limit is not None or query.offset:
            # SQLite and Postgres both accept LIMIT -1/ALL-free form with a huge limit.
            sql += " LIMIT ? OFFSET ?"
            args = [*args, int(query.limit) if query.limit is not None else 2**62, int(query.offset)]
        with self._lock:
            rows = self._conn.execute(sql, tuple(args)).fetchall()
        return [self._load(r) for r in rows]

    def query_summaries(self, query: CaseQuery) -> list[dict[str, Any]]:
        """List rows (``summary_projection``) of matching cases, without parsing payloads.

        Rows saved before the projection existed (or with an older version) are rebuilt from
        the payload once and written back.
        """
        rows = self._paged_rows(query, "case_id, summary, summary_version")
        out: list[dict[str, Any]] = []
        stale: list[int] = []
        for r in rows:
            if r["summary"] is not None and r["summary_version"] == SUMMARY_VERSION:
                out.append(json.loads(r["summary"]))
            else:
                stale.append(len(out))
                out.append({"case_id": r["case_id"]})
        if stale:
            self._rebuild_summaries(out, stale)
        return out

    def _paged_rows(self, query: CaseQuery, columns: str) -> list[Any]:
        """Rows of ``query`` in order. Paged reads of a multi-term tenant scope run one
        index-ordered, LIMITed read per term and merge them (see ``sql_where_parts``)."""
        parts = sql_where_parts(query) if query.limit is not None else [sql_where(query)]
        order = order_by(query.order)
        if len(parts) == 1:
            where, args = parts[0]
            sql = f"SELECT {columns} FROM cases WHERE {where} ORDER BY {order}"
            if query.limit is not None or query.offset:
                sql += " LIMIT ? OFFSET ?"
                args = [*args, int(query.limit) if query.limit is not None else 2**62, int(query.offset)]
            with self._lock:
                return list(self._conn.execute(sql, tuple(args)).fetchall())
        need = int(query.offset) + int(query.limit or 0)
        keys = "case_id, created_at, updated_at, priority_rank, review_due_at"
        merged: list[Any] = []
        with self._lock:
            for where, args in parts:
                merged += self._conn.execute(
                    f"SELECT {columns}, {keys} FROM cases WHERE {where} ORDER BY {order} LIMIT ?", (*args, need)
                ).fetchall()
        merged.sort(key=lambda r: row_sort_key(query.order, r), reverse=query.order in DESC_ORDERS)
        return merged[query.offset : need]

    def _rebuild_summaries(self, out: list[dict[str, Any]], positions: list[int]) -> None:
        ids = [out[i]["case_id"] for i in positions]
        rebuilt: dict[str, dict[str, Any]] = {}
        with self._lock:
            for i in range(0, len(ids), 500):
                chunk = ids[i : i + 500]
                rows = self._conn.execute(
                    f"SELECT payload FROM cases WHERE case_id IN ({', '.join('?' for _ in chunk)})", tuple(chunk)
                ).fetchall()
                for r in rows:
                    case = CaseRecord.model_validate_json(r["payload"])
                    proj = summary_projection(case)
                    rebuilt[case.case_id] = proj
                    # Only fill a missing/old projection; never overwrite a newer save.
                    self._conn.execute(
                        "UPDATE cases SET summary = ?, summary_version = ? WHERE case_id = ? "
                        "AND (summary_version IS NULL OR summary_version <> ?)",
                        (json.dumps(proj, separators=(",", ":")), SUMMARY_VERSION, case.case_id, SUMMARY_VERSION),
                    )
            self._conn.commit()
        _log.info("case summaries rebuilt: %d", len(rebuilt))
        for i in positions:
            out[i] = rebuilt.get(out[i]["case_id"], out[i])
        # A row deleted in between is dropped rather than returned half-empty.
        out[:] = [o for o in out if "status" in o]

    def count_by_status_priority(self, query: CaseQuery) -> dict[tuple[str, str], int]:
        where, args = sql_where(query.unpaged())
        with self._lock:
            rows = self._conn.execute(
                f"SELECT status, priority, COUNT(*) AS n FROM cases WHERE {where} GROUP BY status, priority",
                tuple(args),
            ).fetchall()
        return {(r["status"], r["priority"] or "normal"): int(r["n"]) for r in rows}

    def created_status_rows(self, query: CaseQuery) -> list[tuple[str, str]]:
        return [
            (r["created_at"], r["status"]) for r in self._paged_rows(query.unpaged(), "case_id, created_at, status")
        ]

    def workload_rows(self, query: CaseQuery) -> list[tuple[str | None, str | None, str, str | None]]:
        cols = "case_id, assigned_reviewer, owner_subject, status, review_due_at"
        return [
            (r["assigned_reviewer"], r["owner_subject"], r["status"], r["review_due_at"])
            for r in self._paged_rows(query.unpaged(), cols)
        ]

    def count_by_column(self, query: CaseQuery, column: GroupColumn) -> dict[str | None, int]:
        if column not in GROUP_COLUMNS:  # never interpolate anything else into SQL
            raise ValueError(f"cannot group by {column!r}")
        where, args = sql_where(query.unpaged())
        with self._lock:
            rows = self._conn.execute(
                f"SELECT {column} AS v, COUNT(*) AS n FROM cases WHERE {where} GROUP BY {column}",
                tuple(args),
            ).fetchall()
        return {r["v"]: int(r["n"]) for r in rows}

    def count_unread_messages(self, query: CaseQuery, subject: str) -> int:
        """Messages in matching cases that ``subject`` neither wrote nor read."""
        where, args = sql_where(query.unpaged(), prefix="cases.")
        with self._lock:
            row = self._conn.execute(
                "SELECT COUNT(*) AS n FROM case_messages m JOIN cases ON cases.case_id = m.case_id "
                f"WHERE {where} AND m.author_id <> ? AND m.read_by NOT LIKE ? ESCAPE '\\'",
                (*args, subject, f"%|{like_escape(subject)}|%"),
            ).fetchone()
        return int(row["n"] if row is not None else 0)

    def count_cases(self, query: CaseQuery) -> int:
        where, args = sql_where(query.unpaged())
        with self._lock:
            row = self._conn.execute(f"SELECT COUNT(*) AS n FROM cases WHERE {where}", tuple(args)).fetchone()
        return int(row["n"] if row is not None else 0)

    def count_by_reviewer(self, query: CaseQuery) -> dict[str, int]:
        """One ``GROUP BY`` instead of loading every matching case (assignment load)."""
        where, args = sql_where(query.unpaged())
        with self._lock:
            rows = self._conn.execute(
                f"SELECT assigned_reviewer, COUNT(*) AS n FROM cases WHERE ({where}) "
                "AND assigned_reviewer IS NOT NULL GROUP BY assigned_reviewer",
                tuple(args),
            ).fetchall()
        return {r["assigned_reviewer"]: int(r["n"]) for r in rows}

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

    def change_job(
        self, job_id: str, *, when: Callable[[AnalysisJob], bool], change: Callable[[AnalysisJob], None]
    ) -> Optional[AnalysisJob]:
        with self._lock:
            row = self._conn.execute("SELECT payload FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
            job = AnalysisJob.model_validate_json(row["payload"]) if row is not None else None
            if job is None or not when(job):
                self._conn.rollback()
                return None
            change(job)
            cur = self._conn.execute(
                "UPDATE jobs SET payload = ? WHERE job_id = ? AND payload = ?",
                (job.model_dump_json(), job_id, row["payload"]),
            )
            self._conn.commit()
            return job if cur.rowcount == 1 else None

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

    def list_open_jobs(self) -> list[AnalysisJob]:
        """Filtered on the payload's status in SQL: finished jobs are not loaded."""
        status = "payload->>'status'" if self._lock.dialect == "postgres" else "json_extract(payload, '$.status')"
        statuses = sorted(OPEN_JOB_STATUSES)
        with self._lock:
            rows = self._conn.execute(
                f"SELECT payload FROM jobs WHERE SUBSTR(job_id, 1, ?) <> ? AND SUBSTR(job_id, 1, ?) <> ? "
                f"AND {status} IN ({', '.join('?' for _ in statuses)})",
                (
                    len(_RUNS_ROW_PREFIX),
                    _RUNS_ROW_PREFIX,
                    len(_DECISION_ROW_PREFIX),
                    _DECISION_ROW_PREFIX,
                    *statuses,
                ),
            ).fetchall()
        return [AnalysisJob.model_validate_json(r["payload"]) for r in rows]

    def recent_real_jobs(self, query: CaseQuery, *, limit: int) -> list[AnalysisJob]:
        def field(name: str) -> str:  # fixed names below, never input
            if self._lock.dialect == "postgres":
                return f"jobs.payload->>'{name}'"
            return f"json_extract(jobs.payload, '$.{name}')"

        where, args = sql_where(query.unpaged(), prefix="cases.")
        with self._lock:
            rows = self._conn.execute(
                "SELECT jobs.payload AS payload FROM jobs JOIN cases ON cases.case_id = jobs.case_id "
                f"WHERE {where} AND SUBSTR(jobs.job_id, 1, ?) <> ? AND SUBSTR(jobs.job_id, 1, ?) <> ? "
                f"AND {field('status')} = ? AND {field('analysis_mode')} = ? AND {field('started_at')} IS NOT NULL "
                f"ORDER BY {field('started_at')} DESC LIMIT ?",
                (
                    *args,
                    len(_RUNS_ROW_PREFIX),
                    _RUNS_ROW_PREFIX,
                    len(_DECISION_ROW_PREFIX),
                    _DECISION_ROW_PREFIX,
                    "completed",
                    "real",
                    limit,
                ),
            ).fetchall()
        return [AnalysisJob.model_validate_json(r["payload"]) for r in rows]

    def list_model_runs(self, case_id: str) -> dict[str, list[ModelRun]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT payload FROM jobs WHERE case_id = ? AND SUBSTR(job_id, 1, ?) = ?",
                (case_id, len(_RUNS_ROW_PREFIX), _RUNS_ROW_PREFIX),
            ).fetchall()
        stored = [StoredModelRuns.model_validate_json(r["payload"]) for r in rows]
        return {s.job_id: list(s.runs) for s in stored}

    def list_model_reviews(self) -> dict[str, tuple[dict[str, list[ModelRun]], list[ModelDecision]]]:
        """Two reads of the jobs table instead of two per case (#342)."""
        with self._lock:
            run_rows = self._conn.execute(
                "SELECT case_id, payload FROM jobs WHERE SUBSTR(job_id, 1, ?) = ? "
                "AND case_id IN (SELECT case_id FROM cases)",
                (len(_RUNS_ROW_PREFIX), _RUNS_ROW_PREFIX),
            ).fetchall()
            decision_rows = self._conn.execute(
                "SELECT case_id, payload FROM jobs WHERE SUBSTR(job_id, 1, ?) = ?",
                (len(_DECISION_ROW_PREFIX), _DECISION_ROW_PREFIX),
            ).fetchall()
        out: dict[str, tuple[dict[str, list[ModelRun]], list[ModelDecision]]] = {}
        for r in run_rows:
            stored = StoredModelRuns.model_validate_json(r["payload"])
            out.setdefault(r["case_id"], ({}, []))[0][stored.job_id] = list(stored.runs)
        for r in decision_rows:
            if r["case_id"] in out:
                out[r["case_id"]][1].append(ModelDecision.model_validate_json(r["payload"]))
        for _, decisions in out.values():
            decisions.sort(key=lambda d: (d.created_at, d.decision_id))
        return out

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
            cols = ingestion_columns(record)
            self._conn.execute(
                f"INSERT INTO ingestions (ingest_id, created_at, payload, {', '.join(INGESTION_COLUMNS)}) "
                f"VALUES (?, ?, ?, {', '.join('?' for _ in INGESTION_COLUMNS)}) "
                "ON CONFLICT(ingest_id) DO UPDATE SET created_at = excluded.created_at, "
                "payload = excluded.payload, " + ", ".join(f"{n} = excluded.{n}" for n in INGESTION_COLUMNS),
                (record.ingest_id, created, payload, *(cols[n] for n in INGESTION_COLUMNS)),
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

    def query_ingestions(self, query: IngestionQuery) -> list[DicomIngestionRecord]:
        where, args = ingestion_sql_where(query)
        sql = f"SELECT payload FROM ingestions WHERE {where} ORDER BY touched_at DESC, ingest_id DESC"
        if query.limit is not None:
            sql += " LIMIT ?"
            args = [*args, max(1, query.limit)]
        with self._lock:
            rows = self._conn.execute(sql, tuple(args)).fetchall()
        return [DicomIngestionRecord.model_validate_json(r["payload"]) for r in rows]

    def list_document_ingestions(self, *, created_before: str) -> list[DocumentIngestionRecord]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT payload FROM document_ingestions WHERE created_at < ? ORDER BY created_at, ingest_id",
                (created_before,),
            ).fetchall()
        return [DocumentIngestionRecord.model_validate_json(r["payload"]) for r in rows]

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
            self._conn.execute("DELETE FROM case_messages WHERE case_id = ?", (case_id,))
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
