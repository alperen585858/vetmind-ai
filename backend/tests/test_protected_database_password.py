"""The database password of docker-compose.yml is public: protected mode does not start with it."""

from __future__ import annotations

from pathlib import Path

import pytest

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
