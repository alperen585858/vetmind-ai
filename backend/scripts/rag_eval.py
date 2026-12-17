#!/usr/bin/env python3
"""Measure RAG relevance on eval/rag_relevance_set.json, one change at a time.

Run (from backend/):
  python scripts/rag_eval.py            # ablation ladder: baseline -> production config
  python scripts/rag_eval.py --details  # also print per-case retrieved docs
  python scripts/rag_eval.py --store chroma  # same ladder searched through ChromaDB
  python scripts/rag_eval.py --free-search --extra-sources data/atlas_ctmri_preview.json
                                             # knowledge-base page search, before/after #187
  VETMIND_RAG_EVAL_DATABASE_URL=postgresql://... python scripts/rag_eval.py --store pgvector

Writes eval/results/rag-<timestamp>.md and .json. Synthetic set — not clinical validation.
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import asdict
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.evaluation.rag_eval import (  # noqa: E402
    RetrievalConfig,
    load_free_search_set,
    load_rag_eval_set,
    render_free_search_markdown,
    render_markdown,
    run_config,
    run_free_search,
)
from app.rag.embedding_retriever import EmbeddingRagRetriever  # noqa: E402

PRODUCTION = dict(
    case_filter=True,
    dim=2048,
    stem_prefix=5,
    stopwords=True,
    clean_query=True,
    min_cosine=EmbeddingRagRetriever.CASE_MIN_COSINE,
    relative_floor=EmbeddingRagRetriever.CASE_RELATIVE_FLOOR,
)

CONFIGS = [
    RetrievalConfig("0 baseline (64-dim, raw query, no filter, top-4)"),
    # Each change alone vs baseline.
    RetrievalConfig("1a only region/species filter", case_filter=True),
    RetrievalConfig("1b only 2048-dim hash", dim=2048),
    RetrievalConfig("1c only cleaned query", clean_query=True),
    # Cumulative ladder.
    RetrievalConfig("2 filter + 2048-dim", case_filter=True, dim=2048),
    RetrievalConfig("3 + cleaned query", case_filter=True, dim=2048, clean_query=True),
    RetrievalConfig("4 + Turkish stem feature", case_filter=True, dim=2048, clean_query=True, stem_prefix=5),
    RetrievalConfig(
        "4b + stopwords", case_filter=True, dim=2048, clean_query=True, stem_prefix=5, stopwords=True
    ),
    RetrievalConfig("5 + score floor (production hash)", **PRODUCTION),
    # Semantic embeddings (needs Ollama + `ollama pull bge-m3`; skipped with --no-ollama).
    RetrievalConfig("6 bge-m3, filter, no floor", embedding="ollama:bge-m3", case_filter=True, clean_query=True,
                    min_cosine=0.0, relative_floor=0.0, broad_min_cosine=0.0),
    RetrievalConfig("7 bge-m3 + floors (VETMIND_RAG_EMBEDDING=ollama)", embedding="ollama:bge-m3",
                    case_filter=True, clean_query=True, min_cosine=0.50, relative_floor=0.90, broad_min_cosine=0.60),
    # Same as 7 but without book passages: shows what --extra-sources (atlas) adds on top.
    RetrievalConfig("7b bge-m3 + floors, no book passages", embedding="ollama:bge-m3",
                    case_filter=True, clean_query=True, min_cosine=0.50, relative_floor=0.90, broad_min_cosine=0.60,
                    supplementary_top_k=0),
]

# Knowledge-base page search (no case filter): the old behaviour vs #187.
FREE_SEARCH_CONFIGS = [
    RetrievalConfig("F0 hash, legacy floor 0.05, no relative floor (before #187)", **{**PRODUCTION, "case_filter": False,
                    "min_cosine": EmbeddingRagRetriever.LEGACY_MIN_COSINE, "relative_floor": 0.0}, top_k=5),
    RetrievalConfig("F1 hash, case floors + English terms", **{**PRODUCTION, "case_filter": False},
                    free_search_expand=True, top_k=5),
    RetrievalConfig("F2 bge-m3, legacy floor 0.05, no relative floor (before #187)", embedding="ollama:bge-m3",
                    min_cosine=EmbeddingRagRetriever.LEGACY_MIN_COSINE, relative_floor=0.0, top_k=5),
    RetrievalConfig("F3 bge-m3, case floors, no English terms", embedding="ollama:bge-m3",
                    min_cosine=0.50, relative_floor=0.90, top_k=5),
    RetrievalConfig("F4 bge-m3, case floors + English terms (#187)", embedding="ollama:bge-m3",
                    min_cosine=0.50, relative_floor=0.90, free_search_expand=True, top_k=5),
]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--set", type=Path, default=ROOT / "eval" / "rag_relevance_set.json")
    parser.add_argument("--out", type=Path, default=ROOT / "eval" / "results")
    parser.add_argument("--details", action="store_true", help="print per-case tables too")
    parser.add_argument("--no-write", action="store_true")
    parser.add_argument("--no-ollama", action="store_true", help="skip the bge-m3 rows")
    parser.add_argument("--store", choices=["memory", "chroma", "pgvector"], default="memory",
                        help="vector store to search (results must match; only storage differs)")
    parser.add_argument("--extra-sources", type=Path,
                        help="JSON list of extra sources to index too (e.g. import_atlas_pdf.py --out); "
                        "cases' relevant_extra gold then counts")
    parser.add_argument("--embed-cache", type=Path,
                        help="JSON file of bge-m3 vectors kept between runs (created if missing); "
                        "skips re-embedding the atlas, ~10 min on a laptop")
    parser.add_argument("--free-search", action="store_true",
                        help="measure the knowledge-base page search (eval/rag_free_search_set.json) instead")
    parser.add_argument("--free-set", type=Path, default=ROOT / "eval" / "rag_free_search_set.json")
    args = parser.parse_args()

    if args.embed_cache and rag_eval_options():
        # The cache holds Ollama's vectors: loading it would score those, not the server's.
        parser.error("--embed-cache holds Ollama vectors; leave it out with VETMIND_RAG_EMBEDDING=openai")
    if args.embed_cache:
        _load_embed_cache(args.embed_cache)
    try:
        if args.free_search:
            return _free_search(args)
        return _case_search(args)
    finally:
        if args.embed_cache:
            _save_embed_cache(args.embed_cache)


def rag_eval_options() -> dict[str, str]:
    from app.evaluation import rag_eval

    return rag_eval.dense_backend_options()


def _ollama_backend():  # noqa: ANN202
    from app.evaluation import rag_eval
    from app.rag.ollama_embeddings import OllamaEmbeddingBackend

    # Same instance rag_eval would create, with a cache large enough for the whole atlas.
    return rag_eval._OLLAMA_BACKENDS.setdefault(  # noqa: SLF001
        "bge-m3", OllamaEmbeddingBackend("bge-m3", cache_size=100_000, **rag_eval.dense_backend_options())
    )


def _load_embed_cache(path: Path) -> None:
    if path.exists():
        data = json.loads(path.read_text(encoding="utf-8"))
        _ollama_backend()._cache.update({t: v for t, v in data.items()})  # noqa: SLF001
        print(f"Embedding cache: {len(data)} vectors from {path}")


def _save_embed_cache(path: Path) -> None:
    cache = _ollama_backend()._cache  # noqa: SLF001
    if cache:
        path.write_text(json.dumps(dict(cache)), encoding="utf-8")


def _case_search(args: argparse.Namespace) -> int:
    cases = load_rag_eval_set(args.set)
    configs = [c for c in CONFIGS if not (args.no_ollama and c.embedding.startswith("ollama"))]
    extra = json.loads(args.extra_sources.read_text(encoding="utf-8")) if args.extra_sources else None
    results = [run_config(cases, c, args.store, extra) for c in configs]
    md = render_markdown(results, cases, with_extra=bool(extra))
    if extra:
        md = f"Extra sources: {args.extra_sources.name} ({len(extra)} sources, relevant_extra gold on)\n\n" + md
    print(md if args.details else md.split("\n## ")[0])

    if not args.no_write:
        args.out.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S") + ("-extra" if extra else "")
        (args.out / f"rag-{stamp}.md").write_text(md, encoding="utf-8")
        payload = [
            {
                "config": asdict(r.config),
                "precision": round(r.precision, 4),
                "hit_rate": round(r.hit_rate, 4),
                "gold_recall": round(r.gold_recall, 4),
                "abstain_rate": round(r.abstain_rate, 4),
                "irrelevant_per_case": round(r.irrelevant_per_case, 4),
                "cases": [asdict(o) for o in r.outcomes],
            }
            for r in results
        ]
        (args.out / f"rag-{stamp}.json").write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"\nWrote {args.out / f'rag-{stamp}.md'}")
    return 0


def _free_search(args: argparse.Namespace) -> int:
    queries = load_free_search_set(args.free_set)
    configs = [c for c in FREE_SEARCH_CONFIGS if not (args.no_ollama and c.embedding.startswith("ollama"))]
    extra = json.loads(args.extra_sources.read_text(encoding="utf-8")) if args.extra_sources else None
    results = [run_free_search(queries, c, args.store, extra) for c in configs]
    md = render_free_search_markdown(results, queries, with_extra=bool(extra))
    if extra:
        md = f"Extra sources: {args.extra_sources.name} ({len(extra)} sources, relevant_extra gold on)\n\n" + md
    print(md if args.details else md.split("\n## ")[0])
    if not args.no_write:
        args.out.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S") + ("-extra" if extra else "")
        (args.out / f"rag-free-{stamp}.md").write_text(md, encoding="utf-8")
        print(f"\nWrote {args.out / f'rag-free-{stamp}.md'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
