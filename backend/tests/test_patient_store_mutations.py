"""Patient edits and identifier writes must not overwrite each other across connections."""

import os
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from app.schemas.patient import PatientRecord
from app.services.patient_store import InMemoryPatientStore, PatientStore, SqlPatientStore
from app.storage.sql import Database


@pytest.fixture(params=["memory", "sqlite", pytest.param("postgres", marks=pytest.mark.postgres)])
def stores(request: pytest.FixtureRequest, tmp_path: Path) -> tuple[PatientStore, PatientStore]:
    if request.param == "memory":
        store = InMemoryPatientStore()
        return store, store
    if request.param == "sqlite":
        database = Database.sqlite(tmp_path / "patients.sqlite3")
    else:
        url = os.getenv("VETMIND_TEST_DATABASE_URL")
        if not url:
            pytest.skip("Set VETMIND_TEST_DATABASE_URL for PostgreSQL")
        database = Database(url)
    return SqlPatientStore(database.connect()), SqlPatientStore(database.connect())


def test_mutations_serialize_across_connections(stores: tuple[PatientStore, PatientStore]) -> None:
    first, second = stores
    patient = first.save(PatientRecord(name="Before", species="feline"))
    held = threading.Event()
    second_started = threading.Event()
    release = threading.Event()

    def edit(current: PatientRecord) -> PatientRecord:
        held.set()
        assert release.wait(10), "Timed out waiting to finish first mutation"
        return current.model_copy(update={"name": "Updated", "microchip": "TEST-CHIP"})

    def remember() -> PatientRecord | None:
        assert held.wait(10)
        second_started.set()
        return second.mutate(patient.patient_id, lambda current: current.model_copy(
            update={"dicom_patient_ids": [*current.dicom_patient_ids, "SYNTHETIC-UID"]},
        ))

    try:
        with ThreadPoolExecutor(max_workers=2) as executor:
            editing = executor.submit(first.mutate, patient.patient_id, edit)
            try:
                assert held.wait(10)
                remembering = executor.submit(remember)
                assert second_started.wait(10)
            finally:
                release.set()
            assert editing.result(timeout=10) is not None
            assert remembering.result(timeout=10) is not None
        current = first.get(patient.patient_id)
        assert current is not None
        assert current.name == "Updated"
        assert current.microchip == "TEST-CHIP"
        assert current.dicom_patient_ids == ["SYNTHETIC-UID"]
    finally:
        first.delete(patient.patient_id)


def test_failed_mutation_rolls_back_and_connection_remains_usable(
    stores: tuple[PatientStore, PatientStore],
) -> None:
    first, second = stores
    patient = first.save(PatientRecord(name="Before", species="feline"))

    def fail(_current: PatientRecord) -> PatientRecord:
        raise RuntimeError("deliberate failure")

    try:
        with pytest.raises(RuntimeError, match="deliberate failure"):
            first.mutate(patient.patient_id, fail)
        updated = second.mutate(patient.patient_id, lambda current: current.model_copy(update={"breed": "Updated"}))
        assert updated is not None and updated.breed == "Updated"
        current = first.get(patient.patient_id)
        assert current is not None and current.name == "Before" and current.breed == "Updated"
        assert first.mutate("missing-patient-id", fail) is None
        assert first.mutate(patient.patient_id, lambda current: current) == current
    finally:
        first.delete(patient.patient_id)
