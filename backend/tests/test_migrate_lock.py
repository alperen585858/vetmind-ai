"""Migrations run under a PostgreSQL advisory lock: a second process starting at the same time
waits for the first instead of running the same upgrade alongside it."""

from __future__ import annotations

import os
import threading
import time

import pytest

PG_URL = os.getenv("VETMIND_TEST_DATABASE_URL")


@pytest.mark.postgres
def test_migrate_waits_while_another_session_holds_the_migration_lock(monkeypatch) -> None:
    if not PG_URL:
        pytest.skip("Set VETMIND_TEST_DATABASE_URL to run the Postgres tests.")
    import psycopg

    from app.storage import sql

    monkeypatch.setattr(sql, "_migrated", set())  # this process has not migrated yet
    with psycopg.connect(PG_URL, autocommit=True) as other:  # stands for another replica
        other.execute(sql._MIGRATE_LOCK, (sql.MIGRATE_LOCK_KEY,))
        done = threading.Event()
        worker = threading.Thread(target=lambda: (sql.Database(PG_URL).migrate(), done.set()))
        worker.start()
        time.sleep(1.0)
        assert not done.is_set(), "migrate ran while another session held the migration lock"
        other.execute(sql._MIGRATE_UNLOCK, (sql.MIGRATE_LOCK_KEY,))
        worker.join(timeout=60)
    assert done.is_set()


def test_sqlite_migrations_take_no_postgres_lock(tmp_path) -> None:
    from app.storage import sql

    db = sql.Database.sqlite(tmp_path / "x.sqlite3")
    db.migrate()  # no psycopg connection is attempted for SQLite
    assert db.url in sql._migrated
