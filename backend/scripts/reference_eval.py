#!/usr/bin/env python3
"""Score report drafts against expert reference reports (GREEN-style, #130).

Run (from backend/, venv active):

  # Writer drafts each case, a (stronger) judge compares with the expert report
  python scripts/reference_eval.py --set eval/vrm/vrm_neuro_v1.json \
      --provider ollama --models llama3.2:3b,qwen2.5:7b --judge-model qwen2.5:14b

  # Judge accuracy: grade the candidate reports in the file and compare with the expert's grades
  python scripts/reference_eval.py --set eval/vrm/vrm_neuro_v1.json --mode given \
      --provider ollama --judge-model qwen2.5:14b

  # Run-to-run spread: 3 writer runs per model, or several app-pipeline candidate sets
  python scripts/reference_eval.py --set eval/vrm/vrm_neuro_v1.json --repeat 3 --provider ollama
  python scripts/reference_eval.py --set 'eval/vrm/vrm_dev_v1.app.*.json' \
      --mode given --provider ollama --judge-model qwen3.5:9b

  # Judge self-agreement: grade every candidate 3 times; splits run spread into judge vs writer
  python scripts/reference_eval.py --set 'eval/vrm/vrm_dev_v1.app.*.json'       --mode given --provider ollama --judge-model qwen3.5:9b --judge-repeats 3

  # A second judge grades the same drafts: do two models agree? (consistency, not correctness)
  python scripts/reference_eval.py --set 'eval/vrm/vrm_dev_v1.app.*.json' \
      --mode given --provider ollama --judge-model qwen3.5:9b --second-judge-model qwen2.5:7b

  # Pipeline check on the synthetic example set (not a clinical result)
  python scripts/reference_eval.py --set eval/reference_eval_set.example.json --provider ollama

Writes eval/results/ref-<timestamp>.md and .json (no report texts). The newest ref-*.json is
shown on the Model Performansı page. Real VRM data lives only in eval/vrm/ (git-ignored);
see docs/VRM_TEST_SETI.md. Real (non-synthetic) sets are refused for cloud
providers (Gemini, Anthropic) unless --allow-external is given.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import replace
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.evaluation.reference_eval import (  # noqa: E402
    RefCaseResult,
    add_second_judge,
    load_reference_set,
    merged_case_list,
    render_markdown,
    results_payload,
    run_reference_eval,
    scorable_cases,
)
from app.llm.factory import ANTHROPIC_KINDS, GEMINI_KINDS, build_llm_provider  # noqa: E402
from app.llm.interfaces import LLMConfigError  # noqa: E402
from app.rag.retriever import LexicalRagRetriever  # noqa: E402
from app.settings import load_settings, with_llm_provider  # noqa: E402


def expand_set_paths(given: list[Path]) -> list[Path]:
    """Expand glob patterns (Windows shells pass them through unexpanded); keep plain paths."""
    out: list[Path] = []
    for p in given:
        if any(ch in str(p) for ch in "*?["):
            out += sorted(p.parent.glob(p.name), key=_natural)
        else:
            out.append(p)
    return out


def _natural(p: Path) -> list:
    return [int(t) if t.isdigit() else t for t in re.split(r"(\d+)", p.name)]


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):  # Windows consoles/redirects default to cp1254 etc.
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--set",
        type=Path,
        nargs="+",
        required=True,
        help="reference set(s); globs allowed. In --mode given several candidate sets are graded as repeats",
    )
    parser.add_argument("--mode", choices=["generate", "given"], default="generate")
    parser.add_argument("--provider", help="openai | ollama | anthropic … (default: VETMIND_LLM_PROVIDER)")
    parser.add_argument("--models", default="", help="writer model ids, comma-separated (generate mode)")
    parser.add_argument("--judge-model", default="", help="judge model id (default: first writer model)")
    parser.add_argument(
        "--second-judge-model",
        default="",
        help="also let this model grade the same drafts and report how far the two judges agree (scores stay the first's)",
    )
    parser.add_argument(
        "--judge-temperature",
        type=float,
        default=0.0,
        help="judge sampling temperature (default 0: the same draft should get the same score)",
    )
    parser.add_argument("--cases", default="", help="comma-separated case ids (default: all)")
    parser.add_argument("--rag", choices=["lexical", "none"], default="lexical")
    parser.add_argument(
        "--no-auto-revise",
        action="store_true",
        help="score the writer's first draft, without the automatic self-check revision round",
    )
    parser.add_argument(
        "--repeat", type=int, default=1, help="run each configuration N times; reports mean ± sd per case"
    )
    parser.add_argument(
        "--judge-repeats",
        type=int,
        default=1,
        help="judge each candidate N times; reports judge self-agreement and splits run spread into judge vs writer",
    )
    parser.add_argument(
        "--allow-external",
        action="store_true",
        help="allow a cloud API (Gemini, Anthropic) on a non-synthetic set — only if the data owner permits",
    )
    parser.add_argument("--out", type=Path, default=ROOT / "eval" / "results")
    args = parser.parse_args()

    if args.judge_repeats < 1:
        print("--judge-repeats must be at least 1", file=sys.stderr)
        return 2
    if args.repeat < 1:
        print("--repeat must be at least 1", file=sys.stderr)
        return 2
    paths = expand_set_paths(args.set)
    if not paths:
        print(f"No set file matches {' '.join(map(str, args.set))}", file=sys.stderr)
        return 2
    if len(paths) > 1 and args.mode != "given":
        print("Several --set files only make sense with --mode given (candidate sets).", file=sys.stderr)
        return 2
    sets = [load_reference_set(p) for p in paths]
    if args.cases:
        wanted = {c.strip() for c in args.cases.split(",") if c.strip()}
        for one in sets:
            one.cases = [c for c in one.cases if c.id in wanted]
        if not any(one.cases for one in sets):
            print(f"No cases match --cases={args.cases}", file=sys.stderr)
            return 2
    ref_set = merged_case_list(sets)
    unscored = [c.id for c in ref_set.cases if c.reference_report is None]
    if unscored:
        print(f"No expert report, not scored (pipeline-only): {', '.join(unscored)}")
    if not any(scorable_cases(one, args.mode) for one in sets):
        # Writing a result here would put an empty or meaningless score on Model Performance.
        print("Nothing to score: no case has both a reference report and a candidate.", file=sys.stderr)
        return 2

    base = load_settings()
    if args.provider:
        base = with_llm_provider(base, args.provider)
    if base.llm_provider in {"mock", "stub", "http"}:
        print("Choose a real provider: --provider ollama|openai|anthropic", file=sys.stderr)
        return 2
    if not all(one.synthetic for one in sets) and (base.llm_provider or "").lower() in GEMINI_KINDS | ANTHROPIC_KINDS and not args.allow_external:
        print(
            f"Refusing to send real cases to {base.llm_provider}: use a local model, or pass --allow-external "
            "if the data owner allows cloud processing (docs/VRM_TEST_SETI.md).",
            file=sys.stderr,
        )
        return 2
    models = [m.strip() for m in args.models.split(",") if m.strip()] or [base.llm_model_id]
    judge_id = args.judge_model.strip() or models[0]
    second_id = args.second_judge_model.strip()
    if second_id == judge_id:
        print("--second-judge-model must differ from the judge; for self-agreement use --judge-repeats.", file=sys.stderr)
        return 2
    judges = []
    for one_id in [judge_id, *([second_id] if second_id else [])]:
        try:
            judges.append(
                build_llm_provider(
                    replace(base, llm_model_id=one_id, llm_verify=False, llm_temperature=args.judge_temperature)
                )
            )
        except LLMConfigError as exc:
            print(f"Config error for judge {one_id}: {exc}", file=sys.stderr)
            return 2
        if not hasattr(judges[-1], "complete_json"):
            print(f"Provider {base.llm_provider} cannot act as judge (no JSON completion).", file=sys.stderr)
            return 2
    judge = judges[0]
    if ref_set.synthetic:
        print("⚠ Synthetic set: this checks the pipeline, it is not a clinical accuracy result.")

    def progress(res: RefCaseResult) -> None:
        if res.ok:
            sig = sum(res.significant.values())
            print(f"  ✓ {res.case_id:<24} GREEN={res.green:.2f}  significant={sig}  {res.latency_s:5.1f}s")
        else:
            print(f"  ✗ {res.case_id:<24} {res.error}")

    def second_progress(res: RefCaseResult) -> None:
        got = res.second or {}
        mark, text = ("✗", got["error"]) if "error" in got else ("✓", f"GREEN={got['green']:.2f} (first {res.green:.2f})")
        print(f"  {mark} {res.case_id:<24} {text}")

    def numbered(label: str, k: int, total: int) -> str:
        return f"{label} #{k}" if total > 1 else label

    runs = []
    graded_sets = []  # the set each run was graded against, same order as runs
    if args.mode == "given":
        group = f"given · {judge_id}"
        total = len(sets) * args.repeat
        k = 0
        for one in sets:
            for _ in range(args.repeat):
                k += 1
                print(f"\n▶ given candidates ({one.name}) — judge {judge_id}" + (f" — {k}/{total}" if total > 1 else ""))
                run = run_reference_eval(
                    one, judge, mode="given", label=numbered(group, k, total), on_case=progress,
                    judge_repeats=args.judge_repeats,
                )
                run.group = group
                runs.append(run)
                graded_sets.append(one)
    else:
        rag = LexicalRagRetriever() if args.rag == "lexical" else None
        for model in models:
            try:
                writer = build_llm_provider(replace(base, llm_model_id=model))
            except LLMConfigError as exc:
                print(f"Config error for {model}: {exc}", file=sys.stderr)
                return 2
            for k in range(1, args.repeat + 1):
                print(
                    f"\n▶ {writer.provider_id} / {writer.model_id} — {len(ref_set.cases)} case(s), judge {judge_id}"
                    + (f" — {k}/{args.repeat}" if args.repeat > 1 else "")
                )
                run = run_reference_eval(
                    ref_set, judge, writer=writer, rag=rag, label=numbered(model, k, args.repeat), on_case=progress,
                    auto_revise=not args.no_auto_revise, judge_repeats=args.judge_repeats,
                )
                run.group = model
                runs.append(run)
                graded_sets.append(ref_set)

    for run, one in zip(runs, graded_sets) if second_id else ():
        print(f"\n▶ second judge {second_id} — {run.label}")
        add_second_judge(run, one, judges[1], judge_repeats=args.judge_repeats, on_case=second_progress)

    args.out.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    md_path = args.out / f"ref-{stamp}.md"
    json_path = args.out / f"ref-{stamp}.json"
    md = render_markdown(runs, ref_set)
    md_path.write_text(md, encoding="utf-8")
    json_path.write_text(json.dumps(results_payload(runs, ref_set), ensure_ascii=False, indent=2), encoding="utf-8")
    print("\n" + md.split("## Vaka bazında GREEN")[0].strip())
    print(f"\nRapor: {md_path}\nHam veri: {json_path}")
    failed = sorted({c.case_id for run in runs for c in run.cases if not c.ok or "error" in (c.second or {})})
    if failed:
        # The mean above leaves these out, so the run must not look complete.
        print(f"Not scored because of an error, run again with --cases {','.join(failed)}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
