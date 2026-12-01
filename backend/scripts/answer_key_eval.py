#!/usr/bin/env python3
"""Score report drafts against an expert answer key (keyword check, no LLM call).

Run (from backend/, venv active):

  # The AI draft of a case in the database (model text, not the radiologist's edits)
  python scripts/answer_key_eval.py --key ../ml/datasets/vet-mr-2026-11/raw/mia_answer_key.json \
      --case case-9520da3db6a5

  # Several cases at once, or the final (edited) text instead of the AI text
  python scripts/answer_key_eval.py --key KEY.json --case case-a --case case-b --final

  # A report saved as JSON (DraftReport or {"findings": "...", ...}) or plain text
  python scripts/answer_key_eval.py --key KEY.json --report draft.json

Answer keys of real cases stay under ml/datasets/*/raw/ (git-ignored). Add --json for a
machine-readable result.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.evaluation.answer_key_eval import format_score, report_sections, score_report  # noqa: E402


def _sections_from_file(path: Path) -> dict[str, str]:
    text = path.read_text(encoding="utf-8")
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        return {"findings": text}
    return report_sections(data.get("draft_report", data))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--key", required=True, type=Path)
    parser.add_argument("--case", action="append", default=[], help="case id in the database (repeatable)")
    parser.add_argument("--report", action="append", default=[], type=Path, help="report JSON/text file")
    parser.add_argument("--final", action="store_true", help="score the edited/approved text, not the AI text")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    if not args.case and not args.report:
        parser.error("give --case or --report")

    key = json.loads(args.key.read_text(encoding="utf-8"))
    targets: list[tuple[str, dict[str, str]]] = []
    if args.case:
        from app.container import AppContainer

        repo = AppContainer().repo
        for case_id in args.case:
            case = repo.get_case(case_id)
            if case is None or case.draft_report is None:
                print(f"{case_id}: no report", file=sys.stderr)
                continue
            targets.append((case_id, report_sections(case.draft_report, prefer_ai=not args.final)))
    for path in args.report:
        targets.append((path.name, _sections_from_file(path)))

    results = []
    for name, sections in targets:
        result = score_report(sections, key)
        results.append({"target": name, **result.as_dict()})
        if not args.json:
            print(f"[{name}] {format_score(result)}")
    if args.json:
        print(json.dumps(results, ensure_ascii=False, indent=2))
    return 0 if results else 1


if __name__ == "__main__":
    raise SystemExit(main())
