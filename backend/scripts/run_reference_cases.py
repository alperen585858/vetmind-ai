#!/usr/bin/env python3
"""Run reference cases through the running app; save the drafts as a set for --mode given.

  python scripts/run_reference_cases.py --set eval/vrm/vrm_dev_v1.json --data-root /data/vrm_anon_1
  python scripts/reference_eval.py --set eval/vrm/vrm_dev_v1.app.json --mode given \\
      --provider ollama --judge-model qwen3.5:9b --out eval/vrm/runs

  # Run-to-run spread: 3 app runs → vrm_dev_v1.app.1.json … app.3.json, graded together
  python scripts/run_reference_cases.py --set eval/vrm/vrm_dev_v1.json --data-root … --repeat 3
  python scripts/reference_eval.py --set 'eval/vrm/vrm_dev_v1.app.*.json' --mode given …

The app must run in demo mode (auth off) with the models under test, e.g. the Docker stack with
VETMIND_LLM_* / VETMIND_VLM_* in the root .env. Each case's ``study_dir`` holds de-identified
DICOM (scripts/deid_scrub.py). Writes ``<set>.app.json`` next to the set (cases whose analysis
failed are left out and listed) and a run log ``<set>.app-runs.json``; with --repeat N the sets
are ``<set>.app.1.json`` … ``<set>.app.N.json``. See docs/VRM_TEST_SETI.md.
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import asdict
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.evaluation.pipeline_cases import (  # noqa: E402
    DEMO_ROLE_HEADER,
    PipelineCaseError,
    PipelineRun,
    run_case,
    study_files,
    with_candidates,
)
from app.evaluation.reference_eval import load_reference_set  # noqa: E402


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--set", type=Path, required=True)
    parser.add_argument("--data-root", type=Path, help="base folder for relative study_dir values")
    parser.add_argument("--base-url", default="http://localhost:8080", help="app (web/nginx) URL")
    parser.add_argument("--cases", default="", help="comma-separated case ids (default: all with study_dir)")
    parser.add_argument("--label", default="app pipeline", help="added to the output set name")
    parser.add_argument("--repeat", type=int, default=1, help="run every case N times (one candidate set per run)")
    args = parser.parse_args()
    if args.repeat < 1:
        print("--repeat must be at least 1", file=sys.stderr)
        return 2

    ref_set = load_reference_set(args.set)
    wanted = {c.strip() for c in args.cases.split(",") if c.strip()}
    cases = [c for c in ref_set.cases if c.study_dir and (not wanted or c.id in wanted)]
    if not cases:
        print("No case with a study_dir matches.", file=sys.stderr)
        return 2

    log: list[dict] = []
    set_paths: list[Path] = []
    failed = 0
    timeout = httpx.Timeout(900.0)
    with httpx.Client(base_url=args.base_url, headers=DEMO_ROLE_HEADER, timeout=timeout) as client:
        for k in range(1, args.repeat + 1):
            runs: list[PipelineRun] = []
            for case in cases:
                print(f"▶ {case.id}" + (f" (run {k}/{args.repeat})" if args.repeat > 1 else ""), flush=True)
                try:
                    files = study_files(case, args.data_root)
                    run = run_case(client, case, files, on_status=lambda s: print(f"   {s}", flush=True))
                except (PipelineCaseError, httpx.HTTPError) as exc:
                    run = PipelineRun(case_id=case.id, status="error", error=str(exc))
                runs.append(run)
                mark = "✓" if run.draft else "✗"
                print(f" {mark} {case.id}: {run.status} in {run.seconds:.0f}s ({run.files} files) {run.error or ''}")
            label = f"{args.label} #{k}" if args.repeat > 1 else args.label
            out_set = with_candidates(ref_set, runs, label=label)
            suffix = f".app.{k}.json" if args.repeat > 1 else ".app.json"
            set_path = args.set.with_suffix(suffix)
            set_path.write_text(out_set.model_dump_json(indent=2, exclude_none=True), encoding="utf-8")
            set_paths.append(set_path)
            failed += len(runs) - len(out_set.cases)
            log += [
                {"repeat": k, **{key: v for key, v in asdict(r).items() if key != "draft"}} for r in runs
            ]

    log_path = args.set.with_suffix(".app-runs.json")
    log_path.write_text(json.dumps(log, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n{len(log) - failed}/{len(log)} draft(s) → " + ", ".join(str(p) for p in set_paths))
    print(f"Run log → {log_path}")
    if len(log) > failed:
        sets = " ".join(str(p) for p in set_paths)
        print(f"Next: python scripts/reference_eval.py --set {sets} --mode given --judge-model <local model>")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
