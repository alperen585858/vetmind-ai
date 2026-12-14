"""Queryable columns of a DICOM ingestion row (migration 0009) and the queries over them.

The JSON payload stays the source of truth; ``ingestion_columns`` is what the SQL
repository writes next to it on every save, and ``ingestion_matches`` is the same query
in Python (in-memory repository, tests). Used by the PACS inbox, STOW-RS part merging and
retention of uploads that never became a case.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

from app.schemas.dicom import DicomIngestionRecord

COLUMN_NAMES = ("source", "state", "clinic_id", "owner_subject", "study_uid", "case_id", "touched_at")

PENDING = "pending"
ACCEPTED = "accepted"
DISMISSED = "dismissed"


def ingestion_state(record: DicomIngestionRecord) -> str:
    if record.accepted:
        return ACCEPTED
    if record.dismissed:
        return DISMISSED
    return PENDING


def touched_at(record: DicomIngestionRecord) -> str:
    """Last activity: the newest PACS part, else the upload time (ISO-8601, UTC)."""
    return (record.last_received_at or record.created_at).isoformat()


def ingestion_columns(record: DicomIngestionRecord) -> dict[str, Optional[str]]:
    return {
        "source": record.source or "upload",
        "state": ingestion_state(record),
        "clinic_id": record.clinic_id,
        "owner_subject": record.owner_subject,
        "study_uid": (record.study.study_instance_uid if record.study else None) or None,
        "case_id": record.case_id,
        "touched_at": touched_at(record),
    }


@dataclass(frozen=True)
class IngestionQuery:
    """All set fields must match. ``scoped`` compares clinic_id/owner_subject exactly,
    NULL included (a PACS study of the default clinic has neither)."""

    source: Optional[str] = None
    states: Optional[frozenset[str]] = None
    scoped: bool = False
    clinic_id: Optional[str] = None
    owner_subject: Optional[str] = None
    study_uid: Optional[str] = None
    touched_before: Optional[str] = None  # ISO-8601 UTC, exclusive
    limit: Optional[int] = None


def ingestion_matches(query: IngestionQuery, record: DicomIngestionRecord) -> bool:
    cols = ingestion_columns(record)
    return all(
        (
            query.source is None or cols["source"] == query.source,
            query.states is None or cols["state"] in query.states,
            not query.scoped or (cols["clinic_id"] == query.clinic_id and cols["owner_subject"] == query.owner_subject),
            query.study_uid is None or cols["study_uid"] == query.study_uid,
            query.touched_before is None or (cols["touched_at"] or "") < query.touched_before,
        )
    )


def sql_where(query: IngestionQuery) -> tuple[str, list[object]]:
    parts: list[str] = []
    args: list[object] = []
    if query.source is not None:
        parts.append("source = ?")
        args.append(query.source)
    if query.states is not None:
        if not query.states:
            parts.append("1=0")
        else:
            states = sorted(query.states)
            parts.append(f"state IN ({', '.join('?' for _ in states)})")
            args.extend(states)
    if query.scoped:
        for column, value in (("clinic_id", query.clinic_id), ("owner_subject", query.owner_subject)):
            if value is None:
                parts.append(f"{column} IS NULL")
            else:
                parts.append(f"{column} = ?")
                args.append(value)
    if query.study_uid is not None:
        parts.append("study_uid = ?")
        args.append(query.study_uid)
    if query.touched_before is not None:
        parts.append("touched_at < ?")
        args.append(query.touched_before)
    return (" AND ".join(parts) or "1=1"), args
