"""The database password of docker-compose.yml is public: protected mode does not start with it."""

from __future__ import annotations

import os
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.container import AppContainer
from app.settings import DEFAULT_DATABASE_URL, Settings, validate_security_settings


@pytest.fixture(autouse=True)
def scanner(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VETMIND_MALWARE_SCANNER", "clamav")
    monkeypatch.delenv("PGPASSWORD", raising=False)


def _settings(tmp_path: Path, url: str | None, **overrides: object) -> Settings:
    values: dict = {
        "storage_backend": "postgres",
        "sqlite_path": tmp_path / "x",
        "quarantine_root": tmp_path / "q",
        "database_url": url,
        "deployment_mode": "protected",
        "auth_enabled": True,
        "jwt_secret": "x" * 64,
        "malware_scan_required": True,
        "dicom_identity_scrub": True,
        "self_registration_enabled": False,
        **overrides,
    }
    return Settings(**values)


@pytest.mark.parametrize(
    "url",
    [
        DEFAULT_DATABASE_URL,
        "postgresql://vetmind:vetmind@db:5432/vetmind",
        "postgresql://other:vet%6Dind@db/vetmind",
        "postgresql://vetmind@db/vetmind?password=vetmind",
        "host=db user=vetmind password=vetmind dbname=vetmind",
    ],
)
def test_protected_refuses_the_public_password(tmp_path: Path, url: str) -> None:
    with pytest.raises(RuntimeError, match="public default database password"):
        validate_security_settings(_settings(tmp_path, url))


def test_protected_refuses_the_public_password_from_the_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PGPASSWORD", "vetmind")
    with pytest.raises(RuntimeError, match="public default database password"):
        validate_security_settings(_settings(tmp_path, "postgresql://vetmind@db/vetmind"))
    # A password in the address wins over PGPASSWORD, as in libpq.
    validate_security_settings(_settings(tmp_path, "postgresql://vetmind:own-value@db/vetmind"))


@pytest.mark.parametrize(
    "url",
    ["postgresql://vetmind:own-value@db:5432/vetmind", "postgresql://vetmind@db/vetmind"],
)
def test_protected_starts_with_an_own_password_or_none_in_the_address(tmp_path: Path, url: str) -> None:
    validate_security_settings(_settings(tmp_path, url))


def test_other_modes_and_stores_keep_starting(tmp_path: Path) -> None:
    validate_security_settings(_settings(tmp_path, DEFAULT_DATABASE_URL, deployment_mode="demo"))
    validate_security_settings(_settings(tmp_path, DEFAULT_DATABASE_URL, storage_backend="sqlite"))


# --- a password that is not in the settings (.pgpass, service file) --------------


def _connects_with(monkeypatch: pytest.MonkeyPatch, password: str) -> None:
    from app.storage import sql

    def connect(_url: str, **_kwargs: object) -> SimpleNamespace:
        return SimpleNamespace(
            info=SimpleNamespace(password=password),
            adapters=SimpleNamespace(register_loader=lambda *_a: None),
            close=lambda: None,
        )

    monkeypatch.setattr("psycopg.connect", connect)
    # The next step of a start; reached only when the password was accepted.
    monkeypatch.setattr(sql, "run_migrations", lambda *_a, **_k: pytest.fail("migrated before the check"))


def test_a_start_is_refused_when_the_connection_uses_the_public_password(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _connects_with(monkeypatch, "vetmind")
    with pytest.raises(RuntimeError, match="public default database password"):
        AppContainer(settings=_settings(tmp_path, "postgresql://vetmind@db/vetmind"))


def test_the_connection_is_checked_only_in_protected_mode_with_postgres(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.storage.sql import refuse_public_password

    url = "postgresql://vetmind@db/vetmind"
    _connects_with(monkeypatch, "own-value")
    refuse_public_password(_settings(tmp_path, url))
    monkeypatch.setattr("psycopg.connect", lambda *_a, **_k: pytest.fail("connected without need"))
    refuse_public_password(_settings(tmp_path, url, deployment_mode="demo"))
    refuse_public_password(_settings(tmp_path, url, storage_backend="sqlite"))


@pytest.mark.postgres
@pytest.mark.skipif(not os.getenv("VETMIND_TEST_DATABASE_URL"), reason="Set VETMIND_TEST_DATABASE_URL.")
def test_a_password_file_is_seen_on_a_real_server(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from psycopg.conninfo import conninfo_to_dict, make_conninfo

    parts = conninfo_to_dict(os.environ["VETMIND_TEST_DATABASE_URL"])
    if parts.pop("password") != "vetmind":
        pytest.skip("The test server has its own password.")
    passfile = tmp_path / "pgpass"
    passfile.write_text("*:*:*:*:vetmind\n", encoding="utf-8")
    passfile.chmod(0o600)
    monkeypatch.setenv("PGPASSFILE", str(passfile))
    settings = _settings(tmp_path, make_conninfo(**parts))
    validate_security_settings(settings)  # the address itself shows nothing
    with pytest.raises(RuntimeError, match="public default database password"):
        AppContainer(settings=settings)
