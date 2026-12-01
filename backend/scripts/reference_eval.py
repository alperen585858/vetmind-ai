#!/usr/bin/env python3
"""Score report drafts against expert reference reports (GREEN-style, #130).

Run (from backend/, venv active):

  # Writer drafts each case, a (stronger) judge compares with the expert report
  python scripts/reference_eval.py --set eval/vrm/vrm_neuro_v1.json \
      --provider ollama --models llama3.2:3b,qwen2.5:7b --judge-model qwen2.5:14b

  # Judge accuracy: grade the candidate reports in the file and compare with the expert's grades
  python scripts/reference_eval.py --set eval/vrm/vrm_neuro_v1.json --mode given \
      --provider ollama --judge-model qwen2.5:14b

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
import sys
from dataclasses import replace
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.evaluation.reference_eval import (  # noqa: E402
    RefCaseResult,
    load_reference_set,
    render_markdown,
    results_payload,
    run_reference_eval,
)
from app.llm.factory import ANTHROPIC_KINDS, GEMINI_KINDS, build_llm_provider  # noqa: E402
from app.llm.interfaces import LLMConfigError  # noqa: E402
from app.rag.retriever import LexicalRagRetriever  # noqa: E402
from app.settings import load_settings  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--set", type=Path, required=True)
    parser.add_argument("--mode", choices=["generate", "given"], default="generate")
    parser.add_argument("--provider", help="openai | ollama | anthropic … (default: VETMIND_LLM_PROVIDER)")
    parser.add_argument("--models", default="", help="writer model ids, comma-separated (generate mode)")
    parser.add_argument("--judge-model", default="", help="judge model id (default: first writer model)")
    parser.add_argument("--cases", default="", help="comma-separated case ids (default: all)")
    parser.add_argument("--rag", choices=["lexical", "none"], default="lexical")
    parser.add_argument(
        "--allow-external",
        action="store_true",
        help="allow a cloud API (Gemini, Anthropic) on a non-synthetic set — only if the data owner permits",
    )
    parser.add_argument("--out", type=Path, default=ROOT / "eval" / "results")
    args = parser.parse_args()

    ref_set = load_reference_set(args.set)
    if args.cases:
        wanted = {c.strip() for c in args.cases.split(",") if c.strip()}
        ref_set.cases = [c for c in ref_set.cases if c.id in wanted]
        if not ref_set.cases:
            print(f"No cases match --cases={args.cases}", file=sys.stderr)
            return 2

    base = load_settings()
    if args.provider:
        base = replace(base, llm_provider=args.provider)
    if base.llm_provider in {"mock", "stub", "http"}:
        print("Choose a real provider: --provider ollama|openai|anthropic", file=sys.stderr)
        return 2
    if not ref_set.synthetic and (base.llm_provider or "").lower() in GEMINI_KINDS | ANTHROPIC_KINDS and not args.allow_external:
        print(
            f"Refusing to send real cases to {base.llm_provider}: use a local model, or pass --allow-external "
            "if the data owner allows cloud processing (docs/VRM_TEST_SETI.md).",
            file=sys.stderr,
        )
        return 2
    models = [m.strip() for m in args.models.split(",") if m.strip()] or [base.llm_model_id]
    judge_id = args.judge_model.strip() or models[0]
    try:
        judge = build_llm_provider(replace(base, llm_model_id=judge_id, llm_verify=False))
    except LLMConfigError as exc:
        print(f"Config error for judge {judge_id}: {exc}", file=sys.stderr)
        return 2
    if not hasattr(judge, "complete_json"):
        print(f"Provider {base.llm_provider} cannot act as judge (no JSON completion).", file=sys.stderr)
        return 2
    if ref_set.synthetic:
        print("⚠ Synthetic set: this checks the pipeline, it is not a clinical accuracy result.")

    def progress(res: RefCaseResult) -> None:
        if res.ok:
            sig = sum(res.significant.values())
            print(f"  ✓ {res.case_id:<24} GREEN={res.green:.2f}  significant={sig}  {res.latency_s:5.1f}s")
        else:
            print(f"  ✗ {res.case_id:<24} {res.error}")

    runs = []
    if args.mode == "given":
        print(f"\n▶ given candidates — judge {judge_id}")
        runs.append(run_reference_eval(ref_set, judge, mode="given", on_case=progress))
    else:
        rag = LexicalRagRetriever() if args.rag == "lexical" else None
        for model in models:
            try:
                writer = build_llm_provider(replace(base, llm_model_id=model))
            except LLMConfigError as exc:
                print(f"Config error for {model}: {exc}", file=sys.stderr)
                return 2
            print(f"\n▶ {writer.provider_id} / {writer.model_id} — {len(ref_set.cases)} case(s), judge {judge_id}")
            runs.append(run_reference_eval(ref_set, judge, writer=writer, rag=rag, on_case=progress))

    args.out.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    md_path = args.out / f"ref-{stamp}.md"
    json_path = args.out / f"ref-{stamp}.json"
    md = render_markdown(runs, ref_set)
    md_path.write_text(md, encoding="utf-8")
    json_path.write_text(json.dumps(results_payload(runs, ref_set), ensure_ascii=False, indent=2), encoding="utf-8")
    print("\n" + md.split("## Vaka bazında GREEN")[0].strip())
    print(f"\nRapor: {md_path}\nHam veri: {json_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
