import contextlib
import gc
import os
import threading
import weakref
from collections.abc import Callable, Iterator

# app.main builds an app at import time; tests never touch the real database (#102).
# Postgres-specific tests set VETMIND_TEST_DATABASE_URL and build their own stores.
os.environ.setdefault("VETMIND_STORAGE", "memory")
# Never read backend/.env in tests: a local .env (e.g. VETMIND_VLM_ENABLED=1 with a real LLM)
# would otherwise leak into every test via load_settings() and make CI-green tests fail locally.
os.environ.setdefault("VETMIND_SKIP_DOTENV", "1")
# Protected-mode tests run with the always-clean scanner; outside tests protected mode
# refuses it (ClamAV required).
os.environ.setdefault("VETMIND_ALLOW_TEST_SCANNER", "1")

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.container import AppContainer
from app.main import create_app
from app.schemas.case import CaseCreate
from app.schemas.enums import AnatomicalRegion, MockScenario, Modality, Species
from app.services.repository import InMemoryCaseRepository
from app.settings import Settings
from app.storage.sql import SqlConnection
from app.workers.job_backend import ThreadJobBackend


@pytest.fixture(autouse=True)
def _release_postgres_connections(request: pytest.FixtureRequest):
    """App containers and connection pools hold PostgreSQL connections that tests never close;
    close every one this test opened so the shared CI server (max_connections=100) is not
    exhausted. A closed connection reopens on next use, so nothing that outlives a test breaks."""
    if request.node.get_closest_marker("postgres") is None:
        yield
        return
    opened: weakref.WeakSet[SqlConnection] = weakref.WeakSet()
    original_open = SqlConnection._open

    def _tracking_open(self: SqlConnection) -> None:
        original_open(self)
        if self.dialect == "postgres":
            opened.add(self)

    SqlConnection._open = _tracking_open  # type: ignore[method-assign]
    try:
        yield
    finally:
        SqlConnection._open = original_open  # type: ignore[method-assign]
        for conn in list(opened):
            with contextlib.suppress(Exception):
                conn.close()
        gc.collect()


@pytest.fixture(autouse=True)
def _hash_embeddings_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    """bge-m3 is the app default (#101); tests stay deterministic and offline with hash
    embeddings unless a test opts in."""
    monkeypatch.setenv("VETMIND_RAG_EMBEDDING", "hash")


@pytest.fixture
def container(tmp_path: Path) -> AppContainer:
    # Tests always use in-memory storage for isolation and speed.
    return AppContainer(
        repo=InMemoryCaseRepository(),
        settings=Settings(
            storage_backend="memory",
            sqlite_path=Path("unused-memory.sqlite3"),
            quarantine_root=tmp_path / "quarantine",
            async_analyze_delay_ms=50,
            analyze_gate_path=tmp_path / "analyze_gate.count",
        ),
    )


@pytest.fixture
def client(container: AppContainer) -> TestClient:
    return TestClient(create_app(container))


class HeldJobs:
    """Background analyses that wait until the test lets them run."""

    def __init__(self) -> None:
        self._go = threading.Event()
        self._threads: list[threading.Thread] = []
        self._errors: list[Exception] = []

    def start(self, work: Callable[[], None]) -> None:
        def run() -> None:
            self._go.wait()
            try:
                work()
            except Exception as exc:  # raised again in release(), where the test sees it
                self._errors.append(exc)

        thread = threading.Thread(target=run, daemon=True)
        self._threads.append(thread)
        thread.start()

    def release(self) -> None:
        """Let them run and wait until they are done; an error in one fails the test."""
        self._go.set()
        for thread in self._threads:
            thread.join(timeout=30)
            assert not thread.is_alive(), "the analysis did not finish"
        if self._errors:
            raise self._errors.pop()


@pytest.fixture
def held_jobs(monkeypatch: pytest.MonkeyPatch) -> Iterator[HeldJobs]:
    """For tests that act while an analysis is in flight, or need it finished: a delay in milliseconds is a race
    that a slow machine loses."""
    jobs = HeldJobs()
    monkeypatch.setattr(ThreadJobBackend, "enqueue_analyze", lambda _self, _case_id, _job_id, work: jobs.start(work))
    yield jobs
    jobs.release()


def make_payload(**kwargs) -> CaseCreate:
    data = dict(
        patient_name="Pax",
        species=Species.CANINE,
        breed="Golden Retriever",
        modality=Modality.MR,
        anatomical_region=AnatomicalRegion.BRAIN,
        clinical_history="Synthetic demo case. Not a real patient.",
        scenario=MockScenario.BRAIN_MRI_SUSPECTED,
        owner_name="Demo Owner",
        owner_email="owner@demo.local",
        owner_email_consent=True,
        pet_owner_subject="owner@demo.local",
    )
    data.update(kwargs)
    return CaseCreate(**data)
