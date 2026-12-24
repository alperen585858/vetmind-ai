#!/usr/bin/env python3
"""Regression set from radiologist decisions, and old-versus-new model comparison (#348).

Run from backend/, venv active, same .env as the app so it reads the same database:

  python scripts/decision_regression.py versions                       # model versions in the database
  python scripts/decision_regression.py export                         # → eval/vrm/decisions-<date>.json
  python scripts/decision_regression.py compare --set eval/vrm/decisions-<date>.json \
      --baseline "vlm-a@<old version>" --candidate "vlm-a@<new version>"
  python scripts/decision_regression.py compare ... --candidate vlm-a --run    # run the model now

Without --run both versions are read from stored analyses. With --run the candidate, as configured
now, reads each case of the set again; cases in the app do not change. Cases go only to a model on
this machine or a trusted origin, whatever the set file says about itself.

The set and the results stay in eval/vrm/, which git ignores. Read the set once by hand before use,
and fill in ``finding_code`` for missed findings you want scored.
Exit code of compare: 0 no regression, 1 nothing to compare, 2 wrong input, 3 regression.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.evaluation.decision_regression import (  # noqa: E402
    Prediction,
    RegressionSet,
    build_regression_set,
    case_key,
    compare_versions,
    prediction_of,
    render_markdown,
    stored_predictions,
)
from app.schemas.model_runs import ModelRunOutcome, outcome_of  # noqa: E402
from app.security.model_endpoint import ModelEndpointBlocked  # noqa: E402

VRM_DIR = ROOT / "eval" / "vrm"


def _repo():
    from app.services.repository import build_repository

    return build_repository()


def _container():
    from app.container import AppContainer

    return AppContainer()


def _split_name(text: str) -> tuple[str, str]:
    """A version may hold '@' itself (a VLM's digest), the model id never does."""
    model_id, _, version = text.partition("@")
    return model_id, version


def _stored_versions(reviews) -> dict[tuple[str, str], int]:
    seen: dict[tuple[str, str], set[str]] = {}
    for cid, (runs_by_job, _) in reviews.items():
        for runs in runs_by_job.values():
            for r in runs:
                if r.outcome != ModelRunOutcome.NOT_RUN:
                    seen.setdefault((r.model_id, r.model_version or ""), set()).add(cid)
    return {k: len(v) for k, v in sorted(seen.items())}


def _run_now(container, model_id: str, regression_set: RegressionSet, case_ids: dict[str, str]):
    """(version, case key → prediction). Nothing is saved to the cases."""
    if not container.orchestrator.has_model(model_id):
        return None
    out: dict[str, Prediction] = {}
    versions: set[str] = set()
    for i, entry in enumerate(regression_set.cases, 1):
        case_id = case_ids.get(entry.key)
        case = container.repo.get_case(case_id) if case_id else None
        if case is None:
            continue
        print(f"  {i}/{len(regression_set.cases)} {entry.key}", flush=True)
        try:
            output = container.orchestrator.read_with(model_id, case)
        except ModelEndpointBlocked:
            raise
        except Exception as exc:  # noqa: BLE001 — one failed case must not end the run
            if isinstance(exc.__cause__, ModelEndpointBlocked):
                raise exc.__cause__ from None  # nothing was sent: says nothing about the model
            print(f"    failed: {type(exc).__name__}", file=sys.stderr)  # messages can hold paths or names
            out[entry.key] = Prediction(answered=False)
            continue
        versions.add(output.source_model_version)
        out[entry.key] = prediction_of(output, outcome_of(output))
    return " + ".join(sorted(versions)) or "no answer", out


def _versions() -> int:
    found = _stored_versions(_repo().list_model_reviews())
    for (model_id, version), n in found.items():
        print(f"{model_id}@{version}\t{n} case(s)")
    if not found:
        print("No stored model runs.")
    return 0 if found else 1


def _export(args: argparse.Namespace) -> int:
    name = args.name or f"decisions-{datetime.now():%Y%m%d}"
    if Path(name).name != name:
        print("--name is a name, not a path.", file=sys.stderr)
        return 2
    out = VRM_DIR / f"{name}.json"
    if out.exists() and not args.force:
        print(f"{out} exists; it may hold codes filled in by hand. Use --name or --force.", file=sys.stderr)
        return 2
    repo = _repo()
    made = build_regression_set(
        repo.list_model_reviews(), repo.get_case, name=name, include_synthetic=args.include_synthetic
    )
    for reason, n in made.left_out.items():
        print(f"  left out {n}: {reason}")
    if not made.cases:
        print("No decision qualifies; nothing written.")
        return 1
    VRM_DIR.mkdir(parents=True, exist_ok=True)
    out.write_text(made.model_dump_json(indent=2), encoding="utf-8")
    labels = [x for c in made.cases for x in c.labels]
    print(f"Wrote {out}: {len(made.cases)} case(s), {len(labels)} point(s), version {made.digest()[:12]}.")
    without = sum(not x.finding_code for x in labels)
    if without:
        print(f"  {without} missed finding(s) need a finding_code by hand before they are scored.")
    if not made.synthetic:
        print("Read the file once by hand before use.")
    return 0


def _compare(args: argparse.Namespace) -> int:
    try:
        regression_set = RegressionSet.model_validate_json(args.set.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        print(f"Cannot read the set: {type(exc).__name__}", file=sys.stderr)
        return 2
    container = None
    if args.run:
        # Always: the cases come from the database, and a flag in a file cannot prove they are not real.
        os.environ["VETMIND_LOCAL_MODELS_ONLY"] = "true"
        container = _container()
    repo = container.repo if container else _repo()
    reviews = repo.list_model_reviews()
    found = _stored_versions(reviews)

    def stored(text: str) -> tuple[str, dict[str, Prediction]] | None:
        model_id, version = _split_name(text)
        if (model_id, version) not in found:
            print(f"No stored runs of {text}. See: decision_regression.py versions", file=sys.stderr)
            return None
        return text, stored_predictions(reviews, model_id, version)

    baseline = stored(args.baseline)
    if baseline is None:
        return 2
    if container:
        model_id = _split_name(args.candidate)[0]
        try:
            ran = _run_now(container, model_id, regression_set, {case_key(cid): cid for cid in reviews})
        except ModelEndpointBlocked as exc:
            print(f"Stopped, no result written. {exc}", file=sys.stderr)
            return 2
        if ran is None:
            print(f"Model {model_id} is not configured.", file=sys.stderr)
            return 2
        candidate = (f"{model_id}@{ran[0]}", ran[1])
    else:
        candidate = stored(args.candidate)
        if candidate is None:
            return 2

    result = {
        "kind": "decision_regression",
        "baseline": baseline[0],
        "candidate": candidate[0],
        **compare_versions(regression_set, baseline[1], candidate[1]),
    }
    runs = VRM_DIR / "runs"
    runs.mkdir(parents=True, exist_ok=True)
    # The Windows clock can give the same time twice; an earlier result is never overwritten.
    now = datetime.now()
    while (path := runs / f"reg-{now:%Y%m%d-%H%M%S-%f}.json").exists():
        now += timedelta(microseconds=1)
    partial = path.with_suffix(".tmp")  # the page may look while we write
    partial.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    partial.replace(path)
    text = render_markdown(result)
    path.with_suffix(".md").write_text(text, encoding="utf-8")
    print(text)
    print(f"Wrote {path}")
    if result["regression"]:
        return 3
    return 0 if result["total"]["points"] else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("versions", help="model versions with stored runs")
    export = sub.add_parser("export", help="write a regression set")
    export.add_argument("--name", help="set name (default decisions-<date>)")
    export.add_argument("--include-synthetic", action="store_true", help="also decisions on mock models")
    export.add_argument("--force", action="store_true", help="overwrite an existing set")
    compare = sub.add_parser("compare", help="compare two versions on a set")
    compare.add_argument("--set", type=Path, required=True)
    compare.add_argument("--baseline", required=True, help="model_id@version, from stored runs")
    compare.add_argument("--candidate", required=True, help="model_id@version, or model_id with --run")
    compare.add_argument("--run", action="store_true", help="run the candidate now instead of reading stored runs")
    args = parser.parse_args(argv)
    if args.command == "versions":
        return _versions()
    return _export(args) if args.command == "export" else _compare(args)


if __name__ == "__main__":
    raise SystemExit(main())
