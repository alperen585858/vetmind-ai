"""``npm run verify`` runs the backend tests in parts: no part may be lost or fail unseen."""

from __future__ import annotations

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


def test_one_failing_part_fails_the_run_and_is_shown(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    command = [sys.executable, "-m", "pytest", "--tb=short", "-p", "no:cacheprovider"]
    good, bad = "def test_a():\n    pass\n", "def test_b():\n    assert 'ölçüm' == ''\n"
    parts = _files(tmp_path, good=good, bad=bad, none="x = 1\n")
    assert run(parts[:1], command, cwd=tmp_path) == 0
    capsys.readouterr()
    assert run(parts[:2], command, cwd=tmp_path) == 1
    shown = capsys.readouterr().out
    assert "part 2 failed" in shown and "test_bad.py::test_b" in shown and "part 1/2: 1 files" in shown
    assert run(parts[2:], command, cwd=tmp_path) == 1  # a part without any test is not a pass
