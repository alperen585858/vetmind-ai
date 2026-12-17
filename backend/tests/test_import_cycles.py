"""Issue #48 — every app module must import on its own (no circular-import order dependence).

The app normally loads through ``app.main``, which hides cycles: the import order happens to
work. Scripts and tests that import a single module first (``import app.services.x``) broke.
"""

from __future__ import annotations

import os
import subprocess
import sys
import textwrap
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]

# Runs in fresh interpreters so pytest's already-imported modules cannot mask a cycle.
# Before each module, every ``app`` module is dropped from sys.modules, so that module is
# the first app module loaded, exactly like ``python -c "import <module>"``. The modules are
# split over a few interpreters running side by side (``part``/``parts``); each one still
# starts clean, so the check is the same, only faster.
_CHECK_PART = textwrap.dedent(
    """
    import importlib, pkgutil, sys, traceback
    import app

    part, parts = int(sys.argv[1]), int(sys.argv[2])
    names = sorted(m.name for m in pkgutil.walk_packages(app.__path__, "app."))[part::parts]
    failures = []
    for name in names:
        for loaded in [m for m in sys.modules if m == "app" or m.startswith("app.")]:
            del sys.modules[loaded]
        try:
            importlib.import_module(name)
        except Exception as exc:  # report every broken module, not just the first
            failures.append(f"{name}: {type(exc).__name__}: {exc}")
    print(f"checked {len(names)}")
    if failures:
        print("\\n".join(failures))
        sys.exit(1)
    """
)
_PARTS = max(1, min(4, os.cpu_count() or 1))


def _run(code: str, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-c", code, *args],
        cwd=BACKEND,
        capture_output=True,
        text=True,
        timeout=300,
    )


def test_issue_48_command_works() -> None:
    res = _run("import app.services.sqlite_repository")
    assert res.returncode == 0, res.stderr


def test_every_app_module_imports_first() -> None:
    with ThreadPoolExecutor(max_workers=_PARTS) as pool:
        results = list(pool.map(lambda part: _run(_CHECK_PART, str(part), str(_PARTS)), range(_PARTS)))
    broken = [r.stdout + r.stderr for r in results if r.returncode != 0]
    assert not broken, "\n".join(broken)
    checked = sum(int(r.stdout.split("checked ")[1].split()[0]) for r in results)
    assert checked > 150  # sanity: the walk really found the package
