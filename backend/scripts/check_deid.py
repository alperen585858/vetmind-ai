#!/usr/bin/env python3
"""Check a delivered case folder for leftover identifiers before it enters the repo or a server (#130).

  python scripts/check_deid.py /path/to/vrm_delivery            # human-readable
  python scripts/check_deid.py /path/to/vrm_delivery --json out.json
  python scripts/check_deid.py /path/to/vrm_delivery --summary      # one line per case folder

Exit 0: no errors (warnings may still need a look) · 1: errors found · 2: bad arguments.
A clean result is a safety net, not proof of anonymity — see docs/VRM_TEST_SETI.md.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.evaluation.deid_check import DeidFinding, check_tree, to_json  # noqa: E402


def _summary_lines(findings: list[DeidFinding]) -> list[str]:
    """Per first-level folder: files with findings and which kinds / tags."""
    files: dict[str, set[str]] = {}
    kinds: dict[str, set[str]] = {}
    for f in findings:
        top = f.path.replace("\\", "/").split("/")[0]
        files.setdefault(top, set()).add(f.path)
        label = f.detail.split(" =")[0] if f.kind == "identity_tag" else f.kind
        kinds.setdefault(top, set()).add(f"{label}{'' if f.level == 'error' else ' (uyarı)'}")
    return [f"{top}: {len(files[top])} dosya — {', '.join(sorted(kinds[top]))}" for top in sorted(files)]


def main() -> int:
    # Windows consoles default to a legacy code page that cannot print the marks below.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("path", type=Path)
    parser.add_argument("--json", type=Path, help="also write the findings as JSON")
    parser.add_argument("--summary", action="store_true", help="one line per case folder")
    args = parser.parse_args()
    if not args.path.exists():
        print(f"Not found: {args.path}", file=sys.stderr)
        return 2

    findings = check_tree(args.path)
    for line in _summary_lines(findings) if args.summary else ():
        print(line)
    for f in () if args.summary else findings:
        mark = "✗" if f.level == "error" else "!"
        print(f"{mark} {f.path}: {f.kind} — {f.detail}")
    errors = sum(f.level == "error" for f in findings)
    warnings = len(findings) - errors
    print(f"\n{errors} hata, {warnings} uyarı.")
    if args.json:
        args.json.write_text(to_json(findings), encoding="utf-8")
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
