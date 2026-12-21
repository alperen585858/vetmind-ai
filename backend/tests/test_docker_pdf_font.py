"""The Docker image ships the font the report PDF looks for (Turkish letters)."""

from __future__ import annotations

from pathlib import Path

from app.services import pdf_report

DOCKERFILE = Path(__file__).resolve().parents[1] / "Dockerfile"
# fonts-dejavu-core installs its faces under this folder (Debian, python:3.12-slim).
DEJAVU_DIR = "/usr/share/fonts/truetype/dejavu/"


def test_dockerfile_installs_dejavu() -> None:
    assert "fonts-dejavu-core" in DOCKERFILE.read_text(encoding="utf-8")


def test_pdf_font_lookup_includes_the_installed_dejavu_faces() -> None:
    regular, bold = next(pair for pair in pdf_report._FONT_PAIRS if pair[0].startswith(DEJAVU_DIR))
    assert regular == DEJAVU_DIR + "DejaVuSans.ttf"
    assert bold == DEJAVU_DIR + "DejaVuSans-Bold.ttf"
