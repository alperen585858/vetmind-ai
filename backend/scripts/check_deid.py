#!/usr/bin/env python3
"""Check a delivered case folder for leftover identifiers before it enters the repo or a server (#130).

  python scripts/check_deid.py /path/to/vrm_delivery            # human-readable
  python scripts/check_deid.py /path/to/vrm_delivery --json out.json

Exit 0: no errors (warnings may still need a look) · 1: errors found · 2: bad arguments.
A clean result is a safety net, not proof of anonymity — see docs/VRM_TEST_SETI.md.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.evaluation.deid_check import check_tree, to_json  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("path", type=Path)
    parser.add_argument("--json", type=Path, help="also write the findings as JSON")
    args = parser.parse_args()
    if not args.path.exists():
        print(f"Not found: {args.path}", file=sys.stderr)
        return 2

    findings = check_tree(args.path)
    for f in findings:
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
