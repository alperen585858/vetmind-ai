"""CI splits the backend tests into shards: every test file must run exactly once."""

from __future__ import annotations

from pathlib import Path

from scripts.test_shard import TESTS, shards


def test_every_file_is_in_exactly_one_shard() -> None:
    every = sorted(p.name for p in TESTS.glob("test_*.py"))
    for n in (1, 2, 4, 7):
        parts = shards(n)
        flat = [f for part in parts for f in part]
        assert sorted(flat) == every, n
        assert len(flat) == len(set(flat)), n


def test_shards_are_roughly_balanced(tmp_path: Path) -> None:
    for i in range(40):
        (tmp_path / f"test_x{i:02d}.py").write_text("def test_a():\n    pass\n" * (i % 5 + 1), encoding="utf-8")
    parts = shards(4, tmp_path)
    sizes = [sum(int(name[6:8]) % 5 + 1 for name in part) for part in parts]
    assert max(sizes) - min(sizes) <= 5, sizes


def test_no_test_file_is_where_the_split_does_not_look() -> None:
    """pytest also finds ``*_test.py`` and folders below tests/; the split reads tests/test_*.py only."""
    found = {*TESTS.rglob("test_*.py"), *TESTS.rglob("*_test.py")}
    assert found == set(TESTS.glob("test_*.py"))
