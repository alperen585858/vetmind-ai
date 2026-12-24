"""Split the backend test files into balanced shards for CI (one shard per runner).

    python scripts/test_shard.py --shard 1 --of 4      # prints the test files of shard 1

Whole files go to one shard, so module fixtures are built once. Every file lands in
exactly one shard (tests/test_test_shard.py checks it). Weights: measured seconds for the
known slow files, otherwise ~0.25 s per test function; good enough to balance, and a
wrong guess only makes one shard a little longer, never skips a test.
"""

from __future__ import annotations

import argparse
import re
from collections.abc import Iterable
from pathlib import Path

TESTS = Path(__file__).resolve().parents[1] / "tests"

# Seconds measured on a full run (setup + calls), slowest files only.
MEASURED = {
    "test_import_cycles.py": 50.0,
    "test_case_list_server.py": 60.0,
    "test_worklist_server.py": 50.0,
    "test_clinic_isolation.py": 55.0,
    "test_no_full_case_scans.py": 35.0,
    "test_demo_seed.py": 45.0,
    "test_sql_stores.py": 40.0,
    "test_rag_pgvector.py": 45.0,
    "test_vlm_model_identity.py": 15.0,
}
PER_TEST = 0.25
_TEST_DEF = re.compile(r"^\s*(?:async\s+)?def test_", re.MULTILINE)


def weight(path: Path) -> float:
    if path.name in MEASURED:
        return MEASURED[path.name]
    return max(1, len(_TEST_DEF.findall(path.read_text(encoding="utf-8")))) * PER_TEST


def shards(n: int, tests: Path = TESTS, files: Iterable[Path] | None = None) -> list[list[str]]:
    """``n`` lists of file names; heaviest first onto the lightest shard (LPT)."""
    files = sorted(files if files is not None else tests.glob("test_*.py"), key=lambda p: (-weight(p), p.name))
    load = [0.0] * n
    out: list[list[str]] = [[] for _ in range(n)]
    for f in files:
        i = min(range(n), key=lambda k: (load[k], k))
        out[i].append(f.name)
        load[i] += weight(f)
    return [sorted(s) for s in out]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--shard", type=int, required=True, help="1-based shard number")
    ap.add_argument("--of", type=int, required=True, help="number of shards")
    args = ap.parse_args()
    if not 1 <= args.shard <= args.of:
        raise SystemExit("--shard must be between 1 and --of")
    print(" ".join(f"tests/{name}" for name in shards(args.of)[args.shard - 1]))


if __name__ == "__main__":
    main()
