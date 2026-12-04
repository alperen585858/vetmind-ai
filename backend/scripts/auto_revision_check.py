#!/usr/bin/env python3
"""Measure the automatic revision round: first draft vs final draft of the same generation.

Heavy: every case is one or two full report generations. Run it on a machine with a GPU
(or against a hosted API on synthetic sets), not on a small laptop.

Run (from backend/):
  # Synthetic sets, local Ollama model on a GPU machine
  python scripts/auto_revision_check.py --provider ollama --model qwen3.5:9b --repeat 3

  # Synthetic sets only, hosted API (key from VETMIND_LLM_* env)
  python scripts/auto_revision_check.py --provider gemini --model gemini-3.5-flash-lite

  # Another llm_eval-format set
  python scripts/auto_revision_check.py --set eval/llm_eval_traps.json --provider ollama --model qwen3.5:9b

Writes eval/results/autorev-<timestamp>.md and .json.
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import replace
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.evaluation.auto_revision import PairResult, render_pairs_markdown, run_pairs, to_json  # noqa: E402
from app.evaluation.llm_eval import EvalSet, load_eval_set  # noqa: E402
from app.llm.factory import build_llm_provider  # noqa: E402
from app.llm.interfaces import LLMConfigError  # noqa: E402
from app.rag.retriever import LexicalRagRetriever  # noqa: E402
from app.settings import load_settings, with_llm_provider  # noqa: E402

DEFAULT_SETS = [ROOT / "eval" / "llm_eval_set.json", ROOT / "eval" / "llm_eval_traps.json"]


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--set", type=Path, nargs="+", default=DEFAULT_SETS, help="llm_eval-format set(s)")
    parser.add_argument("--provider", help="ollama | openai | anthropic | gemini (default: VETMIND_LLM_PROVIDER)")
    parser.add_argument("--model", default="", help="writer model id (default: VETMIND_LLM_MODEL_ID)")
    parser.add_argument("--endpoint", default="", help="provider URL (default: provider default / VETMIND_LLM_ENDPOINT)")
    parser.add_argument("--context-tokens", type=int, default=0, help="model context window (Ollama: match OLLAMA_CONTEXT_LENGTH)")
    parser.add_argument("--timeout", type=float, default=0.0, help="seconds per call (default: VETMIND_LLM_TIMEOUT_S)")
    parser.add_argument("--cases", default="", help="comma-separated case ids (default: all)")
    parser.add_argument("--repeat", type=int, default=1, help="run every case N times")
    parser.add_argument("--rag", choices=["lexical", "none"], default="lexical")
    parser.add_argument("--out", type=Path, default=ROOT / "eval" / "results")
    parser.add_argument(
        "--baseline",
        default="auto",
        help="earlier autorev-*.json to compare with; 'auto' = newest one on the same set, 'none' = no comparison",
    )
    args = parser.parse_args()

    cases = []
    for path in args.set:
        cases += load_eval_set(path).cases
    wanted = {c.strip() for c in args.cases.split(",") if c.strip()}
    if wanted:
        cases = [c for c in cases if c.id in wanted]
    if not cases:
        print("No cases selected.", file=sys.stderr)
        return 2
    eval_set = EvalSet(version=1, name=" + ".join(p.stem for p in args.set), cases=cases)

    settings = load_settings()
    if args.provider:
        settings = with_llm_provider(settings, args.provider)
    updates: dict = {}
    if args.model:
        updates["llm_model_id"] = args.model
    if args.endpoint or args.provider:  # a provider picked here must not inherit another provider's URL
        updates["llm_endpoint"] = args.endpoint or None
    if args.context_tokens:
        updates["llm_context_tokens"] = args.context_tokens
    if args.timeout:
        updates["llm_timeout_s"] = args.timeout
    settings = replace(settings, **updates)
    if settings.llm_provider in {"mock", "stub", "http"}:
        print("Choose a real provider: --provider ollama|openai|anthropic|gemini", file=sys.stderr)
        return 2
    try:
        provider = build_llm_provider(settings)
    except LLMConfigError as exc:
        print(f"Config error: {exc}", file=sys.stderr)
        return 2

    print(f"▶ {provider.provider_id} / {provider.model_id} — {len(cases)} case(s) × {max(1, args.repeat)}")

    def progress(r: PairResult) -> None:
        if not r.ok:
            print(f"  ✗ #{r.attempt} {r.case_id:<30} {r.error}")
            return
        kept = r.kept or "-"
        print(
            f"  ✓ #{r.attempt} {r.case_id:<30} issues {r.first_weight}→{r.final_weight}  {kept:<8}  "
            f"score {r.first_score}→{r.final_score}  {r.total_s}s"
        )

    results = run_pairs(
        eval_set, provider, rag=LexicalRagRetriever() if args.rag == "lexical" else None,
        repeats=args.repeat, on_result=progress,
    )
    args.out.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    previous, previous_path = _baseline(args.baseline, args.out, eval_set.name)
    md = render_pairs_markdown(
        results,
        model=provider.model_id,
        set_name=eval_set.name,
        previous=previous,
        previous_name=previous_path.name if previous_path else "",
    )
    (args.out / f"autorev-{stamp}.md").write_text(md, encoding="utf-8")
    (args.out / f"autorev-{stamp}.json").write_text(
        json.dumps(to_json(results, model=provider.model_id, set_name=eval_set.name), ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print("\n" + md)
    print(f"Wrote {args.out / f'autorev-{stamp}.md'}")
    return 0


def _baseline(choice: str, out: Path, set_name: str) -> tuple[dict | None, Path | None]:
    """The run to compare with: a given file, or the newest earlier run on the same set."""
    if choice == "none":
        return None, None
    if choice != "auto":
        path = Path(choice)
        return json.loads(path.read_text(encoding="utf-8")), path
    for path in sorted(out.glob("autorev-*.json"), reverse=True):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        if data.get("set") == set_name:
            return data, path
    return None, None


if __name__ == "__main__":
    raise SystemExit(main())
