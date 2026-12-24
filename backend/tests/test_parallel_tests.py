"""``npm run verify`` runs the backend tests in parts: no part may be lost or fail unseen."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

from scripts.parallel_tests import parts_for_machine, run
from scripts.test_shard import TESTS, shards


def test_chosen_files_are_split_without_loss() -> None:
    chosen = sorted(TESTS.glob("test_*.py"))[:7]
    parts = shards(3, files=chosen)
    assert sorted(name for part in parts for name in part) == [p.name for p in chosen]


@pytest.mark.parametrize(("cores", "parts"), [(24, 4), (4, 2), (2, 1), (1, 1), (None, 1)])
def test_a_small_machine_gets_fewer_parts(cores: int | None, parts: int) -> None:
    assert parts_for_machine(4, cores) == parts


def _files(tmp_path: Path, **sources: str) -> list[list[str]]:
    for name, source in sources.items():
        (tmp_path / f"test_{name}.py").write_text(source, encoding="utf-8")
    return [[f"test_{name}.py"] for name in sources]


PYTEST = [sys.executable, "-m", "pytest", "--tb=short", "-p", "no:cacheprovider"]
GOOD = "def test_a():\n    pass\n"
SKIPS_ITSELF = "import pytest\npytest.importorskip('no_such_module')\n"


def test_every_failed_part_is_within_the_lines_verify_shows(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    bad = "import pytest\n@pytest.mark.parametrize('n', range(6))\ndef test_b(n):\n    assert 'ölçüm' == n\n"
    parts = _files(tmp_path, one=bad, two=bad, good=GOOD, three=bad)
    assert run(parts, PYTEST, cwd=tmp_path, logs_root=tmp_path) == 1
    shown = capsys.readouterr().out.strip().splitlines()[-40:]
    for n, name in ((1, "one"), (2, "two"), (4, "three")):
        assert f"--- part {n} failed (exit 1) ---" in shown
        assert any(f"test_{name}.py::test_b" in line for line in shown)
    assert any(line.startswith("part 3/4: 1 files") and "1 passed" in line for line in shown)
    kept = Path(next(line for line in shown if line.startswith("whole output: ")).removeprefix("whole output: "))
    assert (kept / "part-1.txt").read_text(encoding="utf-8", errors="replace").count("AssertionError") >= 6


def test_only_a_part_that_skips_itself_may_run_no_test(tmp_path: Path) -> None:
    good, skips, empty = _files(tmp_path, good=GOOD, skips=SKIPS_ITSELF, empty="x = 1\n")
    assert run([good], PYTEST, cwd=tmp_path, logs_root=tmp_path) == 0
    assert not list(tmp_path.glob("vetmind-tests-*"))  # nothing left behind by a good run
    assert run([good, skips], PYTEST, cwd=tmp_path, logs_root=tmp_path) == 0
    assert run([good, empty], PYTEST, cwd=tmp_path, logs_root=tmp_path) == 1
    assert run([skips], PYTEST, cwd=tmp_path, logs_root=tmp_path) == 1  # nothing ran at all


def test_loading_the_tests_asks_no_embedding_server() -> None:
    """conftest builds an app on import, before any fixture; several parts do that at once."""
    code = "import tests.conftest, app.main; print(app.main.app.state.container._rag_method)"
    env = {**os.environ, "VETMIND_RAG_EMBEDDING": "ollama", "VETMIND_RAG_EMBEDDING_URL": "http://127.0.0.1:9"}
    done = subprocess.run([sys.executable, "-c", code], cwd=TESTS.parent, env=env, capture_output=True, text=True)
    assert done.stdout.strip().endswith("hash_embedding_cosine"), done.stdout + done.stderr[-500:]
    assert "falling back" not in done.stdout + done.stderr  # it did not even try
