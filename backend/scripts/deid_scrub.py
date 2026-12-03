#!/usr/bin/env python3
"""De-identify a delivered case folder into a new folder, then check the copy.

  python scripts/deid_scrub.py /path/to/delivery /path/to/delivery_anon

Each first-level folder of the delivery is one case; the copy names them vaka_01, vaka_02 …
and the code map is written into the ORIGINAL delivery folder. Only DICOM files are copied:
reports (PDF, text) are listed as skipped and need a manual pass. The copy is checked with
check_deid afterwards. Exit 0: copy checks clean · 1: errors remain · 2: bad arguments.
See docs/VRM_TEST_SETI.md.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.evaluation.deid_check import check_tree  # noqa: E402
from app.evaluation.deid_scrub import scrub_tree  # noqa: E402


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("src", type=Path)
    parser.add_argument("dst", type=Path)
    args = parser.parse_args()
    if not args.src.is_dir():
        print(f"Not a folder: {args.src}", file=sys.stderr)
        return 2
    try:
        summary = scrub_tree(args.src, args.dst)
    except (FileExistsError, ValueError) as exc:
        print(exc, file=sys.stderr)
        return 2
    for code, n in summary.cases.items():
        print(f"{code}: {n} DICOM")
    if summary.skipped:
        print(f"\nKopyalanmadı (DICOM değil, elle temizlenmeli): {len(summary.skipped)} dosya")
        for rel in summary.skipped:
            print(f"  {rel}")
    print(f"\nKod eşlemesi: {summary.code_map_path} (kopyaya girmez)")
    findings = check_tree(args.dst)
    errors = sum(f.level == "error" for f in findings)
    print(f"Kopyanın kontrolü: {errors} hata, {len(findings) - errors} uyarı.")
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
