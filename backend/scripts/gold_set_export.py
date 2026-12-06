#!/usr/bin/env python3
"""Export radiologist-approved reports as a gold reference set (app/evaluation/gold_set.py).

Run (from backend/, venv active, same .env as the app so it reads the same database):

  python scripts/gold_set_export.py                         # → eval/vrm/gold-<date>.json
  python scripts/gold_set_export.py --all-approved          # also cases not marked for training
  python scripts/gold_set_export.py --include-synthetic     # demo data too (pipeline check only)

Then score a model against it — with a LOCAL model; reference_eval.py refuses cloud providers
for real sets:

  python scripts/reference_eval.py --set eval/vrm/gold-<date>.json --provider ollama ...

The file holds real report text (names and contacts replaced). It stays in eval/vrm/, which git
ignores; read it once by hand before using it (docs/VRM_TEST_SETI.md §2).
"""

from __future__ import annotations

import argparse
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.evaluation.gold_set import build_gold_set  # noqa: E402
from app.services.repository import build_repository  # noqa: E402

VRM_DIR = ROOT / "eval" / "vrm"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=Path, help="output file (default eval/vrm/gold-<date>.json)")
    parser.add_argument("--name", help="set name (default gold-<date>)")
    parser.add_argument("--all-approved", action="store_true", help="do not require the training mark")
    parser.add_argument("--include-synthetic", action="store_true", help="include demo / synthetic cases")
    args = parser.parse_args(argv)

    stamp = datetime.now().strftime("%Y%m%d")
    name = args.name or f"gold-{stamp}"
    out = (args.out or VRM_DIR / f"{name}.json").resolve()
    outside_vrm = VRM_DIR.resolve() not in out.parents
    if outside_vrm and not args.include_synthetic:
        print(f"Refusing to write real report text outside {VRM_DIR} (git-ignored): {out}", file=sys.stderr)
        return 2

    export = build_gold_set(
        build_repository().list_cases(),
        name=name,
        require_opt_in=not args.all_approved,
        include_synthetic=args.include_synthetic,
    )
    n = len(export.reference_set.cases)
    # --include-synthetic does not make real reports safe to write anywhere (#218).
    if n and outside_vrm and not export.reference_set.synthetic:
        print(
            f"Refusing to write real report text outside {VRM_DIR} (git-ignored): {out}. "
            "The set mixes real and synthetic cases.",
            file=sys.stderr,
        )
        return 2
    if not n:
        print("No approved case qualifies; nothing written.")
    else:
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(export.reference_set.model_dump_json(indent=2, exclude_none=True), encoding="utf-8")
        print(f"Wrote {out} — {n} case(s){' (synthetic)' if export.reference_set.synthetic else ''}.")
    reasons = {
        "synthetic": "demo / synthetic findings (use --include-synthetic)",
        "no_opt_in": "not marked usable for training (use --all-approved)",
        "empty_report": "approved report has no findings text",
        "personal_data_left": "e-mail, phone or id number still in the text after redaction",
    }
    for reason, count in sorted(export.skipped.items()):
        print(f"  left out {count}: {reasons.get(reason, reason)}")
    if n and not export.reference_set.synthetic:
        print("Read the file once by hand before use; score it only with a local model.")
    return 0 if n else 1


if __name__ == "__main__":
    raise SystemExit(main())
