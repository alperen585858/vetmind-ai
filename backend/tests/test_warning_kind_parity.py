"""The frontend's check-id table (src/shared/lib/grounding.ts) must name every backend check."""

from pathlib import Path

from app.llm.warning_feedback import CHECK_KINDS

GROUNDING_TS = Path(__file__).resolve().parents[2] / "src" / "shared" / "lib" / "grounding.ts"


def test_frontend_knows_every_check() -> None:
    text = GROUNDING_TS.read_text(encoding="utf-8")
    table = text[text.index("const CHECK_PATTERNS"):]
    missing = [k for k in CHECK_KINDS if f"['{k}'," not in table]
    assert not missing, f"add these checks to CHECK_PATTERNS in grounding.ts: {missing}"
