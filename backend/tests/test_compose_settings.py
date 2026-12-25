"""Settings the documents tell an operator to put in ``.env`` must reach its container."""

from __future__ import annotations

from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]


@pytest.mark.parametrize(
    ("file", "setting"),
    [
        ("docker-compose.yml", "VETMIND_MAX_CONCURRENT_ANALYZE"),
        ("docker-compose.yml", "VETMIND_TRUSTED_PROXY"),
        ("docker-compose.protected.example.yml", "VETMIND_API_KEY"),
        ("docker-compose.protected.example.yml", "VETMIND_MFA_ENCRYPTION_KEY"),
        ("docker-compose.protected.example.yml", "VETMIND_SMTP_STARTTLS"),
    ],
)
def test_compose_passes_the_setting_on(file: str, setting: str) -> None:
    assert f"{setting}: ${{{setting}:-" in (ROOT / file).read_text(encoding="utf-8")


def test_a_protected_install_starts_without_an_ai_setting() -> None:
    """A provider that needs a model id or a key stops the backend at start when they are missing."""
    overlay = (ROOT / "docker-compose.protected.example.yml").read_text(encoding="utf-8")
    assert "VETMIND_LLM_PROVIDER: ${VETMIND_LLM_PROVIDER:-mock}" in overlay


def test_the_overlay_is_never_documented_alone() -> None:
    """It names no image: ``docker compose`` refuses it without docker-compose.yml."""
    for file in ("docs/OPERASYON_RUNBOOK.md", "scripts/backup.sh"):
        text = (ROOT / file).read_text(encoding="utf-8")
        assert "docker-compose.yml:docker-compose.protected.yml" in text
        assert "COMPOSE_FILE=docker-compose.protected.yml" not in text
