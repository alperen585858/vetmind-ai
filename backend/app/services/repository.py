import threading
from dataclasses import replace
from typing import Any, Callable, Iterator, Optional, Protocol

from app.schemas.case import CaseRecord
from app.schemas.dicom import DicomIngestionRecord
from app.schemas.documents import DocumentIngestionRecord
from app.schemas.enums import JobStatus
from app.schemas.jobs import OPEN_JOB_STATUSES, AnalysisJob
from app.schemas.model_decisions import ModelDecision
from app.schemas.model_runs import ModelRun
from app.services.case_columns import (
    GROUP_COLUMNS,
    CaseQuery,
    GroupColumn,
    apply_query,
    case_columns,
    case_matches,
    summary_projection,
    unread_in_projection,
)
from app.services.ingestion_columns import IngestionQuery, ingestion_matches, touched_at
from app.settings import Settings, load_settings


class CaseRepository(Protocol):
    """Storage interface. In-memory, SQLite, or PostgreSQL implement the same contract."""

    def save_case(self, case: CaseRecord) -> CaseRecord: ...

    def get_case(self, case_id: str) -> Optional[CaseRecord]: ...

    def list_cases(self) -> list[CaseRecord]:
        """Every case of every clinic. Avoid on request paths: use ``query_cases``."""
        ...

    def query_cases(self, query: CaseQuery) -> list[CaseRecord]:
        """Cases matching ``query`` (filtered and paged in the store, newest first by default)."""
        ...

    def count_cases(self, query: CaseQuery) -> int: ...

    def count_by_reviewer(self, query: CaseQuery) -> dict[str, int]:
        """Matching cases per assigned radiologist (lowercased e-mail); unassigned left out."""
        ...

    def query_summaries(self, query: CaseQuery) -> list[dict[str, Any]]:
        """List rows (``case_columns.summary_projection``) of matching cases, in query order."""
        ...

    def count_by_status_priority(self, query: CaseQuery) -> dict[tuple[str, str], int]: ...

    def count_by_column(self, query: CaseQuery, column: GroupColumn) -> dict[str | None, int]:
        """Matching cases per value of one index column (``GROUP_COLUMNS``)."""
        ...

    def created_status_rows(self, query: CaseQuery) -> list[tuple[str, str]]:
        """``(created_at ISO, status)`` of matching cases: a chart's input without the payloads."""
        ...

    def workload_rows(self, query: CaseQuery) -> list[tuple[str | None, str | None, str, str | None]]:
        """``(reviewer, sender, status, review_due_at ISO)`` of matching cases, reviewer lowercased (#368)."""
        ...

    def count_unread_messages(self, query: CaseQuery, subject: str) -> int: ...

    def save_job(self, job: AnalysisJob) -> AnalysisJob: ...

    def get_job(self, job_id: str) -> Optional[AnalysisJob]: ...

    def change_job(
        self, job_id: str, *, when: Callable[[AnalysisJob], bool], change: Callable[[AnalysisJob], None]
    ) -> Optional[AnalysisJob]:
        """Read, check and write as one step: of several processes only one gets the changed job.
        None: ``when`` does not hold, or somebody else wrote it first."""
        ...

    def list_open_jobs(self) -> list[AnalysisJob]:
        """Jobs still queued, running or cancel-requested (startup recovery, #118/#342)."""
        ...

    def recent_real_jobs(self, query: CaseQuery, *, limit: int) -> list[AnalysisJob]:
        """Completed analyses by real models, of cases matching ``query``, newest first."""
        ...

    def list_model_runs(self, case_id: str) -> dict[str, list[ModelRun]]:
        """job_id → per-model records of every analysis of the case (saved with ``save_job``)."""
        ...

    def add_model_decision(self, decision: ModelDecision) -> None:
        """Append only: a decision is never updated."""
        ...

    def list_model_reviews(self) -> dict[str, tuple[dict[str, list[ModelRun]], list[ModelDecision]]]:
        """Per case with model runs: its runs (job_id → runs) and decisions, read in bulk."""
        ...

    def list_model_decisions(self, case_id: str) -> list[ModelDecision]: ...

    def save_ingestion(self, record: DicomIngestionRecord) -> DicomIngestionRecord: ...

    def get_ingestion(self, ingest_id: str) -> Optional[DicomIngestionRecord]: ...

    def list_ingestions(self, *, limit: int = 500) -> list[DicomIngestionRecord]:
        """Newest DICOM ingestions first."""
        ...

    def query_ingestions(self, query: IngestionQuery) -> list[DicomIngestionRecord]:
        """DICOM ingestions matching ``query``, newest activity first (indexed in SQL)."""
        ...

    def save_document_ingestion(self, record: DocumentIngestionRecord) -> DocumentIngestionRecord: ...

    def get_document_ingestion(self, ingest_id: str) -> Optional[DocumentIngestionRecord]: ...

    def list_document_ingestions(self, *, created_before: str) -> list[DocumentIngestionRecord]:
        """Document ingestions created before an ISO-8601 UTC time (retention)."""
        ...

    def delete_case(self, case_id: str) -> bool:
        """Remove a case and its analysis jobs. Used only by demo seed cleanup."""
        ...

    def delete_ingestion(self, ingest_id: str) -> None:
        """Remove a DICOM or document ingestion record (whichever exists)."""
        ...


def iter_cases(repo: CaseRepository, query: CaseQuery | None = None, *, page_size: int = 500) -> Iterator[CaseRecord]:
    """Every case matching ``query`` in query order, loaded ``page_size`` documents at a time:
    the whole table is never in memory at once (#342). Default order is newest first, the
    order ``list_cases`` had.

    The matching ids are read first from the list rows (no case documents), so cases that
    change while iterating are neither skipped nor repeated; one deleted meanwhile is left out.
    """
    base = replace(query or CaseQuery(), limit=None, offset=0)
    ids = [row["case_id"] for row in repo.query_summaries(base)]
    for start in range(0, len(ids), page_size):
        chunk = ids[start : start + page_size]
        page = {c.case_id: c for c in repo.query_cases(CaseQuery(case_ids=frozenset(chunk)))}
        yield from (page[case_id] for case_id in chunk if case_id in page)


class InMemoryCaseRepository:
    def __init__(self) -> None:
        self._change_lock = threading.Lock()
        self._cases: dict[str, CaseRecord] = {}
        self._jobs: dict[str, AnalysisJob] = {}
        self._model_runs: dict[str, list[ModelRun]] = {}
        self._model_decisions: list[ModelDecision] = []
        self._ingestions: dict[str, DicomIngestionRecord] = {}
        self._document_ingestions: dict[str, DocumentIngestionRecord] = {}

    def save_case(self, case: CaseRecord) -> CaseRecord:
        self._cases[case.case_id] = case
        return case

    def get_case(self, case_id: str) -> Optional[CaseRecord]:
        return self._cases.get(case_id)

    def list_cases(self) -> list[CaseRecord]:
        return sorted(self._cases.values(), key=lambda c: c.created_at, reverse=True)

    def query_cases(self, query: CaseQuery) -> list[CaseRecord]:
        return apply_query(query, self._cases.values())

    def count_cases(self, query: CaseQuery) -> int:
        return sum(1 for c in self._cases.values() if case_matches(query, c))

    def count_by_reviewer(self, query: CaseQuery) -> dict[str, int]:
        counts: dict[str, int] = {}
        for c in self._cases.values():
            reviewer = case_columns(c)["assigned_reviewer"]
            if reviewer and case_matches(query, c):
                counts[reviewer] = counts.get(reviewer, 0) + 1
        return counts

    def query_summaries(self, query: CaseQuery) -> list[dict[str, Any]]:
        return [summary_projection(c) for c in apply_query(query, self._cases.values())]

    def count_by_status_priority(self, query: CaseQuery) -> dict[tuple[str, str], int]:
        out: dict[tuple[str, str], int] = {}
        for c in apply_query(query.unpaged(), self._cases.values()):
            key = (getattr(c.status, "value", c.status), getattr(c, "priority", None) or "normal")
            out[key] = out.get(key, 0) + 1
        return out

    def created_status_rows(self, query: CaseQuery) -> list[tuple[str, str]]:
        return [
            (c.created_at.isoformat(), str(getattr(c.status, "value", c.status)))
            for c in apply_query(query.unpaged(), self._cases.values())
        ]

    def workload_rows(self, query: CaseQuery) -> list[tuple[str | None, str | None, str, str | None]]:
        return [
            (
                (c.assigned_reviewer_id or "").strip().lower() or None,
                c.owner_subject,
                str(getattr(c.status, "value", c.status)),
                c.review_due_at.isoformat() if c.review_due_at else None,
            )
            for c in apply_query(query.unpaged(), self._cases.values())
        ]

    def count_by_column(self, query: CaseQuery, column: GroupColumn) -> dict[str | None, int]:
        if column not in GROUP_COLUMNS:
            raise ValueError(f"cannot group by {column!r}")
        out: dict[str | None, int] = {}
        for c in apply_query(query.unpaged(), self._cases.values()):
            key = case_columns(c)[column]
            out[key] = out.get(key, 0) + 1
        return out

    def count_unread_messages(self, query: CaseQuery, subject: str) -> int:
        return sum(
            unread_in_projection(summary_projection(c), subject)
            for c in apply_query(query.unpaged(), self._cases.values())
        )

    def save_job(self, job: AnalysisJob) -> AnalysisJob:
        self._jobs[job.job_id] = job
        if job.model_runs:
            self._model_runs[job.job_id] = list(job.model_runs)
        return job

    def get_job(self, job_id: str) -> Optional[AnalysisJob]:
        return self._jobs.get(job_id)

    def change_job(
        self, job_id: str, *, when: Callable[[AnalysisJob], bool], change: Callable[[AnalysisJob], None]
    ) -> Optional[AnalysisJob]:
        with self._change_lock:
            job = self._jobs.get(job_id)
            if job is None or not when(job):
                return None
            job = job.model_copy(deep=True)
            change(job)
            self._jobs[job_id] = job
            return job

    def list_open_jobs(self) -> list[AnalysisJob]:
        return [j for j in self._jobs.values() if j.status.value in OPEN_JOB_STATUSES]

    def recent_real_jobs(self, query: CaseQuery, *, limit: int) -> list[AnalysisJob]:
        cases = {c.case_id for c in apply_query(query.unpaged(), self._cases.values())}
        found = [
            j
            for j in self._jobs.values()
            if j.case_id in cases and j.status == JobStatus.COMPLETED and j.analysis_mode == "real" and j.started_at
        ]
        return sorted(found, key=lambda j: str(j.started_at), reverse=True)[:limit]

    def list_model_runs(self, case_id: str) -> dict[str, list[ModelRun]]:
        return {jid: list(r) for jid, r in self._model_runs.items() if r and r[0].case_id == case_id}

    def add_model_decision(self, decision: ModelDecision) -> None:
        self._model_decisions.append(decision)

    def list_model_reviews(self) -> dict[str, tuple[dict[str, list[ModelRun]], list[ModelDecision]]]:
        out: dict[str, tuple[dict[str, list[ModelRun]], list[ModelDecision]]] = {}
        for jid, runs in self._model_runs.items():
            if runs and runs[0].case_id in self._cases:
                out.setdefault(runs[0].case_id, ({}, []))[0][jid] = list(runs)
        for d in self._model_decisions:
            if d.case_id in out:
                out[d.case_id][1].append(d)
        return out

    def list_model_decisions(self, case_id: str) -> list[ModelDecision]:
        return [d for d in self._model_decisions if d.case_id == case_id]

    def save_ingestion(self, record: DicomIngestionRecord) -> DicomIngestionRecord:
        self._ingestions[record.ingest_id] = record
        return record

    def get_ingestion(self, ingest_id: str) -> Optional[DicomIngestionRecord]:
        return self._ingestions.get(ingest_id)

    def list_ingestions(self, *, limit: int = 500) -> list[DicomIngestionRecord]:
        records = sorted(self._ingestions.values(), key=lambda r: r.created_at, reverse=True)
        return records[: max(1, limit)]

    def query_ingestions(self, query: IngestionQuery) -> list[DicomIngestionRecord]:
        rows = [r for r in self._ingestions.values() if ingestion_matches(query, r)]
        rows.sort(key=lambda r: (touched_at(r), r.ingest_id), reverse=True)
        return rows if query.limit is None else rows[: query.limit]

    def save_document_ingestion(self, record: DocumentIngestionRecord) -> DocumentIngestionRecord:
        self._document_ingestions[record.ingest_id] = record
        return record

    def get_document_ingestion(self, ingest_id: str) -> Optional[DocumentIngestionRecord]:
        return self._document_ingestions.get(ingest_id)

    def list_document_ingestions(self, *, created_before: str) -> list[DocumentIngestionRecord]:
        rows = [r for r in self._document_ingestions.values() if r.created_at.isoformat() < created_before]
        return sorted(rows, key=lambda r: (r.created_at, r.ingest_id))

    def delete_case(self, case_id: str) -> bool:
        existed = self._cases.pop(case_id, None) is not None
        for job_id in [j.job_id for j in self._jobs.values() if j.case_id == case_id]:
            del self._jobs[job_id]
            self._model_runs.pop(job_id, None)
        self._model_decisions = [d for d in self._model_decisions if d.case_id != case_id]
        return existed

    def delete_ingestion(self, ingest_id: str) -> None:
        self._ingestions.pop(ingest_id, None)
        self._document_ingestions.pop(ingest_id, None)


def build_repository(settings: Settings | None = None) -> CaseRepository:
    """Factory: memory (tests) or the SQL database (postgres / sqlite) behind the same Protocol."""
    cfg = settings or load_settings()
    if cfg.storage_backend == "memory":
        return InMemoryCaseRepository()
    from app.services.sqlite_repository import SqlCaseRepository
    from app.storage.sql import connect_from_settings

    # Postgres (default) or the single SQLite file: same SQL, schema from migrations (#102).
    return SqlCaseRepository(connect_from_settings(cfg), pool_size=cfg.db_pool_size)
