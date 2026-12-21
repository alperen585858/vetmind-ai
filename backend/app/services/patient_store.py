"""Patient records (issue #108): memory for tests, the shared SQL database otherwise."""

from __future__ import annotations

import threading
from collections.abc import Callable
from typing import Protocol

from app.schemas.patient import PatientRecord
from app.storage.sql import SqlConnection, connect_from_settings


PatientMutation = Callable[[PatientRecord], PatientRecord]


class PatientStore(Protocol):
    def save(self, patient: PatientRecord) -> PatientRecord: ...

    def get(self, patient_id: str) -> PatientRecord | None: ...

    def mutate(self, patient_id: str, change: PatientMutation) -> PatientRecord | None: ...

    def list(self) -> list[PatientRecord]: ...

    def delete(self, patient_id: str) -> None: ...


class InMemoryPatientStore:
    def __init__(self) -> None:
        self._rows: dict[str, PatientRecord] = {}
        self._lock = threading.RLock()

    def save(self, patient: PatientRecord) -> PatientRecord:
        with self._lock:
            self._rows[patient.patient_id] = patient
        return patient

    def get(self, patient_id: str) -> PatientRecord | None:
        with self._lock:
            return self._rows.get(patient_id)

    def mutate(self, patient_id: str, change: PatientMutation) -> PatientRecord | None:
        with self._lock:
            current = self._rows.get(patient_id)
            if current is None:
                return None
            updated = change(current)
            self._rows[patient_id] = updated
            return updated

    def list(self) -> list[PatientRecord]:
        with self._lock:
            return sorted(self._rows.values(), key=lambda p: p.created_at)

    def delete(self, patient_id: str) -> None:
        with self._lock:
            self._rows.pop(patient_id, None)


class SqlPatientStore:
    """Rows in the shared VetMind database (Postgres, or SQLite for local dev); schema from
    Alembic migration 0003."""

    def __init__(self, conn: SqlConnection) -> None:
        self._conn = conn
        # One connection shared by FastAPI's threadpool: serialize every use of it (#36).
        self._lock = threading.RLock()

    def save(self, patient: PatientRecord) -> PatientRecord:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO patients (patient_id, clinic_id, created_at, payload)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(patient_id) DO UPDATE SET
                    clinic_id=excluded.clinic_id, payload=excluded.payload
                """,
                (patient.patient_id, patient.clinic_id, patient.created_at.isoformat(), patient.model_dump_json()),
            )
            self._conn.commit()
        return patient

    def get(self, patient_id: str) -> PatientRecord | None:
        with self._lock:
            row = self._conn.execute("SELECT payload FROM patients WHERE patient_id=?", (patient_id,)).fetchone()
        return PatientRecord.model_validate_json(row["payload"]) if row else None

    def mutate(self, patient_id: str, change: PatientMutation) -> PatientRecord | None:
        """Read and replace one patient under a database write lock.

        The process lock alone cannot protect against another API worker using
        a different connection. SQLite reserves the write transaction before
        reading; PostgreSQL locks the selected row until commit.
        """
        with self._lock:
            try:
                sqlite = self._conn.dialect == "sqlite"
                self._conn.execute("BEGIN IMMEDIATE" if sqlite else "BEGIN")
                query = "SELECT payload FROM patients WHERE patient_id=?"
                row = self._conn.execute(query if sqlite else query + " FOR UPDATE", (patient_id,)).fetchone()
                if row is None:
                    self._conn.commit()
                    return None
                current = PatientRecord.model_validate_json(row["payload"])
                updated = change(current)
                if updated is not current:
                    self._conn.execute(
                        "UPDATE patients SET clinic_id=?, payload=? WHERE patient_id=?",
                        (updated.clinic_id, updated.model_dump_json(), patient_id),
                    )
                self._conn.commit()
                return updated
            except Exception:
                self._conn.rollback()
                raise

    def list(self) -> list[PatientRecord]:
        with self._lock:
            rows = self._conn.execute("SELECT payload FROM patients ORDER BY created_at").fetchall()
        return [PatientRecord.model_validate_json(r["payload"]) for r in rows]

    def delete(self, patient_id: str) -> None:
        with self._lock:
            self._conn.execute("DELETE FROM patients WHERE patient_id=?", (patient_id,))
            self._conn.commit()


def build_patient_store(settings) -> PatientStore:
    if settings.storage_backend == "memory":
        return InMemoryPatientStore()
    return SqlPatientStore(connect_from_settings(settings))
