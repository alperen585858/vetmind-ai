"""Fail on new mypy errors only (ratchet against mypy-baseline.txt).

    python scripts/mypy_gate.py            # check (CI)
    python scripts/mypy_gate.py --update   # rewrite the baseline after fixing errors

Errors are compared without line numbers, so moving code does not break the gate. They are the
errors for Linux, where the app runs, with "/" in paths, so every computer gives the same answer.
When errors are fixed the script says so: run --update to lock the improvement in.
"""

from __future__ import annotations

import re
import subprocess
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BASELINE = ROOT / "mypy-baseline.txt"
_LINE = re.compile(r"^(?P<path>[^:]+):\d+(?::\d+)?: error: (?P<msg>.*)$")


def current_errors() -> list[str]:
    proc = subprocess.run(
        [sys.executable, "-m", "mypy", "--config-file", "mypy.ini", "--no-error-summary", "--platform", "linux", "--cache-dir", ".mypy_cache"],
        cwd=ROOT,
        capture_output=True,
        text=True,
    )
    if proc.returncode not in (0, 1):  # 2 = mypy itself failed (bad config, crash)
        sys.stderr.write(proc.stdout + proc.stderr)
        raise SystemExit(2)
    errors = []
    for line in proc.stdout.splitlines():
        m = _LINE.match(line)
        if m:
            errors.append(f"{m['path'].replace(chr(92), '/')}: {m['msg']}")
    return sorted(errors)


def main() -> int:
    errors = current_errors()
    if "--update" in sys.argv:
        BASELINE.write_text("\n".join(errors) + "\n", encoding="utf-8")
        print(f"Baseline updated: {len(errors)} known errors.")
        return 0
    known = Counter(BASELINE.read_text(encoding="utf-8").splitlines()) if BASELINE.exists() else Counter()
    found = Counter(errors)
    new = found - known
    fixed = known - found
    if new:
        print(f"{sum(new.values())} new mypy error(s):")
        for err in sorted(new.elements()):
            print(f"  {err}")
        print("Fix them (or, if a baseline entry only moved, run: python scripts/mypy_gate.py --update).")
        return 1
    print(f"mypy: no new errors ({len(errors)} known in baseline).")
    if fixed:
        print(f"{sum(fixed.values())} baseline error(s) are fixed: run `python scripts/mypy_gate.py --update` to lock that in.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
