"""Run the backend tests in parts at the same time (``npm run verify`` uses this).

    python scripts/parallel_tests.py                   # the whole suite
    python scripts/parallel_tests.py tests/test_a.py   # these files
    python scripts/parallel_tests.py --of 2            # fewer parts, for a small machine

The parts are those of CI (scripts/test_shard.py): every file runs in exactly one part. The run
fails when any part fails or finds no test. A part whose files all skip themselves is fine when
another part ran tests.
"""

from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

from scripts.test_shard import TESTS, shards  # noqa: E402

PYTEST = [sys.executable, "-m", "pytest", "--tb=short", "--disable-warnings", "-p", "no:cacheprovider"]
CORES_PER_PART = 2
# ``npm run verify`` shows the last 40 lines of a failed step: every failed part must be in them.
SHOWN_LINES = 38
NO_TESTS_RAN = 5  # pytest exit code


def parts_for_machine(wanted: int, cores: int | None) -> int:
    return max(1, min(wanted, (cores or 1) // CORES_PER_PART))


def _only_skipped(code: int, text: str) -> bool:
    """pytest found the part's files, but each one skips itself as a whole (torch is missing, say)."""
    return code == NO_TESTS_RAN and bool(re.fullmatch(r"\d+ skipped(, \d+ warnings?)? in .*", _last(text).strip("= ")))


def _last(text: str) -> str:
    return text.splitlines()[-1] if text else "no output"


def run(parts: list[list[str]], command: list[str], cwd: Path = BACKEND, logs_root: Path | None = None) -> int:
    """Run ``command`` with each part's files. Prints one line per part, then the end of each
    failed part's output, never more than ``SHOWN_LINES`` together; the whole output of a failed
    run is kept on disk."""
    folder = Path(tempfile.mkdtemp(prefix="vetmind-tests-", dir=logs_root))
    logs = [folder / f"part-{i}.txt" for i in range(1, len(parts) + 1)]
    started = time.monotonic()
    running: dict[int, subprocess.Popen[bytes]] = {}
    codes: dict[int, int] = {}
    took: dict[int, float] = {}
    try:
        for i, files in enumerate(parts):
            with logs[i].open("wb") as out:
                running[i] = subprocess.Popen([*command, *files], cwd=cwd, stdout=out, stderr=subprocess.STDOUT)
        while len(codes) < len(parts):
            for i, process in running.items():
                if i not in codes and (code := process.poll()) is not None:
                    codes[i], took[i] = code, time.monotonic() - started
            time.sleep(0.2)
    finally:
        for process in running.values():  # stopped from outside: leave nothing running
            if process.poll() is None:
                process.kill()
                process.wait()
    texts = [log.read_text(encoding="utf-8", errors="replace").strip() for log in logs]
    # As in one process: files that skip themselves are fine as long as some test ran.
    some_ran = 0 in codes.values()
    failed = [i for i in range(len(parts)) if codes[i] != 0 and not (some_ran and _only_skipped(codes[i], texts[i]))]
    for i, text in enumerate(texts):
        print(f"part {i + 1}/{len(parts)}: {len(parts[i])} files, {took[i]:.0f}s, exit {codes[i]}: {_last(text)}")
    if not failed:
        shutil.rmtree(folder, ignore_errors=True)
        return 0
    print(f"whole output: {folder}")
    each = max(1, (SHOWN_LINES - len(parts) - 1) // len(failed) - 1)
    for i in failed:
        print(f"--- part {i + 1} failed (exit {codes[i]}) ---")
        print("\n".join(texts[i].splitlines()[-each:]))
    return 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("files", nargs="*", help="test files, relative to backend/ (default: all)")
    ap.add_argument("--of", type=int, default=4, help="most parts at once (default 4)")
    args = ap.parse_args()
    chosen = [BACKEND / f for f in args.files] or sorted(TESTS.glob("test_*.py"))
    n = min(parts_for_machine(args.of, os.cpu_count()), len(chosen))
    parts = [[f"tests/{name}" for name in part] for part in shards(n, files=chosen)]
    return run(parts, PYTEST)


if __name__ == "__main__":
    # Windows consoles are not UTF-8; a failure text with Turkish letters must not end the run.
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[union-attr]
    raise SystemExit(main())
