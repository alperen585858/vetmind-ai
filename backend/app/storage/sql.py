"""One relational database for every store (#102): PostgreSQL by default, SQLite for local dev.

Stores keep writing plain SQL with ``?`` placeholders and ``ON CONFLICT ... DO UPDATE``
(valid in both). ``SqlConnection`` hides the driver: it turns ``?`` into ``%s`` for psycopg,
returns rows that support ``row["col"]`` and ``dict(row)``, and reads JSONB back as text so
``Model.model_validate_json(row["payload"])`` works on both.

The schema is not created by the stores: Alembic migrations (``backend/migrations``) build it,
once per database per process, when ``Database.connect`` is first called.
"""

from __future__ import annotations

import queue
import sqlite3
import threading
from pathlib import Path
from typing import Any, Iterable, Sequence

BACKEND_ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS_DIR = BACKEND_ROOT / "migrations"

_migrated: set[str] = set()
_migrate_lock = threading.Lock()


def _integrity_errors() -> tuple[type[BaseException], ...]:
    errors: list[type[BaseException]] = [sqlite3.IntegrityError]
    try:
        import psycopg

        errors.append(psycopg.IntegrityError)
    except ImportError:  # pragma: no cover
        pass
    return tuple(errors)


IntegrityError = _integrity_errors()


def sqlalchemy_url(url: str) -> str:
    """Alembic/SQLAlchemy URL for a postgres://, postgresql:// or sqlite:/// URL."""
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://") :]
    if url.startswith("postgresql://"):
        return "postgresql+psycopg://" + url[len("postgresql://") :]
    return url


def sqlite_url(path: Path | str) -> str:
    return f"sqlite:///{Path(path)}"


class DatabaseUnavailableError(RuntimeError):
    """Postgres is not reachable; say how to fix it instead of a bare driver error."""

    def __init__(self, url: str, exc: BaseException) -> None:
        safe = url.split("@", 1)[-1] if "@" in url else url
        super().__init__(
            f"Cannot connect to PostgreSQL at {safe}: {exc}. Start it with `docker compose up -d db`, "
            "set VETMIND_DATABASE_URL, or use VETMIND_STORAGE=sqlite for a single local file."
        )


class _Result:
    """The part of a DB-API cursor the stores use."""

    def __init__(self, rows: list[Any] | None, rowcount: int) -> None:
        self._rows = rows or []
        self.rowcount = rowcount

    def fetchone(self) -> Any:
        return self._rows[0] if self._rows else None

    def fetchall(self) -> list[Any]:
        return list(self._rows)


class SqlConnection:
    """One connection, used under the store's own lock (like the old sqlite3 connections)."""

    def __init__(self, url: str) -> None:
        self.url = url
        self.dialect = "sqlite" if url.startswith("sqlite") else "postgres"
        self.IntegrityError = IntegrityError
        self._conn: Any = None
        self._open()

    def _open(self) -> None:
        if self.dialect == "sqlite":
            path = Path(self.url.split("sqlite:///", 1)[1])
            path.parent.mkdir(parents=True, exist_ok=True)
            conn = sqlite3.connect(path, check_same_thread=False, timeout=30)
            conn.row_factory = sqlite3.Row
            # DELETE is more portable than WAL (some sandboxed/tmp FS reject -wal/-shm sidecars).
            conn.execute("PRAGMA journal_mode=DELETE;")
            conn.execute("PRAGMA foreign_keys=ON;")
            self._conn = conn
            return
        import psycopg
        from psycopg.rows import dict_row
        from psycopg.types.string import TextLoader

        try:
            pg_conn = psycopg.connect(self.url, row_factory=dict_row, autocommit=False, connect_timeout=10)
        except psycopg.OperationalError as exc:
            raise DatabaseUnavailableError(self.url, exc) from exc
        # Payload columns are JSONB; the stores parse JSON themselves.
        pg_conn.adapters.register_loader("jsonb", TextLoader)
        pg_conn.adapters.register_loader("json", TextLoader)
        self._conn = pg_conn

    @property
    def login_password(self) -> str | None:
        """The password PostgreSQL was reached with, wherever libpq found it."""
        return self._conn.info.password if self.dialect == "postgres" else None

    def _sql(self, sql: str) -> str:
        return sql.replace("?", "%s") if self.dialect == "postgres" else sql

    def _ensure_open(self) -> None:
        # A Postgres restart closes the connection; open a new one instead of failing forever.
        if self.dialect == "postgres" and (self._conn.closed or self._conn.broken):
            self._open()

    def execute(self, sql: str, params: Sequence[Any] = ()) -> _Result:
        self._ensure_open()
        if self.dialect == "sqlite":
            cur = self._conn.execute(sql, tuple(params))
            rows = cur.fetchall() if cur.description else None
            return _Result(rows, cur.rowcount)
        from psycopg.pq import TransactionStatus

        idle_before = self._conn.info.transaction_status == TransactionStatus.IDLE
        try:
            cur = self._conn.execute(self._sql(sql), tuple(params))
        except Exception:
            # Leave no aborted transaction behind; the caller sees the original error.
            self._conn.rollback()
            raise
        rows = cur.fetchall() if cur.description else None
        if idle_before and rows is not None and sql.lstrip()[:6].upper() == "SELECT":
            # A lone read must not leave the connection "idle in transaction" (holds locks).
            self._conn.commit()
        return _Result(rows, cur.rowcount)

    def executemany(self, sql: str, seq: Iterable[Sequence[Any]]) -> None:
        self._ensure_open()
        if self.dialect == "sqlite":
            self._conn.executemany(sql, [tuple(p) for p in seq])
            return
        with self._conn.cursor() as cur:
            try:
                cur.executemany(self._sql(sql), [tuple(p) for p in seq])
            except Exception:
                self._conn.rollback()
                raise

    def in_transaction(self) -> bool:
        if self._conn is None:
            return False
        if self.dialect == "sqlite":
            return bool(self._conn.in_transaction)
        from psycopg.pq import TransactionStatus

        return bool(self._conn.info.transaction_status != TransactionStatus.IDLE)

    def commit(self) -> None:
        self._conn.commit()

    def rollback(self) -> None:
        self._conn.rollback()

    def close(self) -> None:
        self._conn.close()


class ConnectionPool:
    """A few connections to one database, handed to one thread at a time.

    ``with pool:`` gives the calling thread a connection until the block ends (it waits if all
    are busy); nested blocks on the same thread share it, so a store method may call another
    one, as with the ``RLock`` this replaces. ``pool.current`` is that connection.

    SQLite stores use one connection (a single writer, as before). PostgreSQL stores use
    ``size`` (``VETMIND_DB_POOL_SIZE``): requests no longer queue behind each other's queries.
    Consistency across connections comes from the database (row versions on cases), not from
    a process lock, so it also holds with several worker processes.

    A connection goes back without an open transaction: if a block ended mid-transaction (an
    exception between two writes) it is rolled back, so the next user never commits it.
    """

    def __init__(self, first: SqlConnection, size: int = 1) -> None:
        self.url = first.url
        self.dialect = first.dialect
        self.size = max(1, int(size))
        self._idle: queue.LifoQueue[SqlConnection] = queue.LifoQueue()
        self._idle.put(first)
        self._all = [first]
        self._grow = threading.Lock()
        self._local = threading.local()

    @property
    def current(self) -> SqlConnection:
        conn = getattr(self._local, "conn", None)
        if conn is None:
            raise RuntimeError("database connection used outside `with <pool>:`")
        return conn

    def _checkout(self) -> SqlConnection:
        try:
            return self._idle.get_nowait()
        except queue.Empty:
            pass
        with self._grow:
            if len(self._all) < self.size:
                conn = SqlConnection(self.url)
                self._all.append(conn)
                return conn
        return self._idle.get()

    def __enter__(self) -> SqlConnection:
        depth = getattr(self._local, "depth", 0)
        if depth == 0:
            self._local.conn = self._checkout()
        self._local.depth = depth + 1
        return self._local.conn

    def __exit__(self, *exc: object) -> None:
        self._local.depth -= 1
        if self._local.depth:
            return
        conn = self._local.conn
        self._local.conn = None
        try:
            if conn.in_transaction():
                conn.rollback()
        except Exception:  # a broken connection is reopened on its next use
            pass
        self._idle.put(conn)

    def close(self) -> None:
        for conn in self._all:
            try:
                conn.close()
            except Exception:
                pass


# Session advisory lock around migrations (one key for the whole schema).
MIGRATE_LOCK_KEY = "vetmind:alembic-upgrade"
_MIGRATE_LOCK = "SELECT pg_advisory_lock(hashtextextended(%s, 0))"
_MIGRATE_UNLOCK = "SELECT pg_advisory_unlock(hashtextextended(%s, 0))"


class Database:
    """A database URL plus its migrations; hands out connections to the stores."""

    def __init__(self, url: str) -> None:
        if url.startswith("postgres://"):
            url = "postgresql://" + url[len("postgres://") :]
        self.url = url
        self.dialect = "sqlite" if url.startswith("sqlite") else "postgres"

    @classmethod
    def sqlite(cls, path: Path | str) -> "Database":
        return cls(sqlite_url(path))

    def migrate(self) -> None:
        """``alembic upgrade head`` (once per URL per process).

        With PostgreSQL the upgrade runs under a session advisory lock: two replicas, or the API
        and a worker starting together, never run the same migration (some rewrite rows) at once.
        The second one waits, then finds the schema at head and does nothing.
        """
        with _migrate_lock:
            if self.url in _migrated:
                return
            if self.dialect == "postgres":
                SqlConnection(self.url).close()  # clear error if the server is down
                import psycopg

                with psycopg.connect(self.url, autocommit=True, connect_timeout=10) as lock_conn:
                    lock_conn.execute(_MIGRATE_LOCK, (MIGRATE_LOCK_KEY,))
                    try:
                        run_migrations(self.url)
                    finally:
                        lock_conn.execute(_MIGRATE_UNLOCK, (MIGRATE_LOCK_KEY,))
            else:
                run_migrations(self.url)
            _migrated.add(self.url)

    def connect(self) -> SqlConnection:
        self.migrate()
        return SqlConnection(self.url)


def run_migrations(url: str, revision: str = "head") -> None:
    from alembic import command
    from alembic.config import Config

    if url.startswith("sqlite:///"):
        Path(url.split("sqlite:///", 1)[1]).parent.mkdir(parents=True, exist_ok=True)
    cfg = Config()
    cfg.set_main_option("script_location", str(MIGRATIONS_DIR))
    # ConfigParser interpolation: a literal % in a password must be doubled.
    cfg.set_main_option("sqlalchemy.url", sqlalchemy_url(url).replace("%", "%%"))
    command.upgrade(cfg, revision)


def database_from_settings(settings: Any) -> Database:
    """Postgres when ``storage_backend == "postgres"``, else the single SQLite file."""
    if settings.storage_backend == "postgres":
        if not settings.database_url:
            raise RuntimeError("VETMIND_STORAGE=postgres requires VETMIND_DATABASE_URL (or DATABASE_URL).")
        return Database(settings.database_url)
    return Database.sqlite(settings.sqlite_path)


def refuse_public_password(settings: Any) -> None:
    """Protected mode: stop before the migrations if the server is reached with the public password.

    ``validate_security_settings`` sees the address and ``PGPASSWORD``; libpq also reads ``.pgpass``
    and service files, so the open connection is asked which password it used.
    """
    from app.settings import DEFAULT_DATABASE_PASSWORD, PUBLIC_DATABASE_PASSWORD

    if settings.deployment_mode != "protected" or settings.storage_backend != "postgres":
        return
    conn = SqlConnection(database_from_settings(settings).url)
    try:
        used = conn.login_password
    finally:
        conn.close()
    if used == DEFAULT_DATABASE_PASSWORD:
        raise RuntimeError(PUBLIC_DATABASE_PASSWORD)


def connect_from_settings(settings: Any) -> SqlConnection:
    return database_from_settings(settings).connect()
